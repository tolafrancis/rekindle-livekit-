// supabase/functions/parse-prayer-import/index.ts
// Reads an uploaded sheet or document of prayers and returns them as rows for
// the import preview in Ministry Settings › Prayer Library. It never writes
// anything: the app shows the rows, the leader checks them, and the app saves
// them to ministry_prayer_library under the leader's own RLS.
//
// Who may call it: an admin of that ministry (ministry_id), or platform staff.
//
// POST body: { ministry_id, file_name?, file_base64?, text? }
//   -> { mode: 'sheet' | 'template' | 'headings', prayers: ParsedPrayer[], warnings: string[] }
//
// How a file is read (no AI):
//   1. Sheets (.csv .tsv .xlsx .xls .ods): columns matched by header
//      (Title, Prayer, Category, Scripture, Scripture text, Tags, Language).
//   2. Documents (.docx .txt .md .html, or pasted text) written with labels
//      ("Title: ...", "Prayer: ...").
//   3. A document without labels: each short one-line paragraph is read as a
//      prayer's title and the paragraphs under it as the prayer.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { unzipSync, strFromU8 } from 'npm:fflate@0.8.2'
import * as XLSX from 'npm:xlsx@0.18.5'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_TEXT_CHARS = 300_000
const MAX_ROWS = 500

interface ParsedPrayer {
  title: string
  content: string
  category: string
  scripture_reference: string
  scripture_text: string
  tags: string[]
  language: string
}

const emptyPrayer = (): ParsedPrayer => ({
  title: '', content: '', category: '', scripture_reference: '', scripture_text: '', tags: [], language: '',
})

type Field = keyof ParsedPrayer

const FIELD_NAMES: Record<Field, string[]> = {
  title: ['title', 'topic', 'heading', 'name', 'prayertitle'],
  content: ['prayer', 'content', 'text', 'body', 'prayertext', 'prayers', 'prayerpoints', 'prayerpoint', 'message', 'declaration'],
  category: ['category', 'type', 'theme', 'group'],
  scripture_reference: ['scripture', 'scripturereference', 'verse', 'versereference', 'bibleverse', 'reference', 'memoryverse', 'keyverse'],
  scripture_text: ['scripturetext', 'versetext', 'bibleversetext', 'memoryversetext', 'keyversetext'],
  tags: ['tags', 'tag', 'keywords'],
  language: ['language', 'lang', 'languagecode'],
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

function fieldFor(header: string): Field | null {
  const h = norm(header)
  if (!h) return null
  for (const [field, names] of Object.entries(FIELD_NAMES) as [Field, string[]][]) {
    if (names.includes(h)) return field
  }
  return null
}

const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
const splitTags = (s: string) => s.split(/[,;\n#]+/).map((t) => t.trim()).filter(Boolean)

function setField(p: ParsedPrayer, field: Field, raw: string) {
  const value = tidy(raw)
  if (!value) return
  if (field === 'tags') p.tags.push(...splitTags(value))
  else if (!p[field]) (p as any)[field] = value
  else if (field === 'content') p.content += `\n\n${value}`
}

// ---------- sheets ----------

function rowsFromSheet(bytes: Uint8Array, isText: boolean): ParsedPrayer[] | null {
  const wb = XLSX.read(bytes, isText ? { type: 'array', raw: true } : { type: 'array' })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  if (!sheet) return []
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' })
  let headerIdx = -1
  let fields: (Field | null)[] = []
  for (let i = 0; i < Math.min(grid.length, 10); i++) {
    const f = (grid[i] as unknown[]).map((c) => fieldFor(String(c ?? '')))
    if (f.includes('title') || f.includes('content')) { headerIdx = i; fields = f; break }
  }
  if (headerIdx < 0) return null
  const out: ParsedPrayer[] = []
  for (const row of grid.slice(headerIdx + 1) as unknown[][]) {
    const p = emptyPrayer()
    fields.forEach((field, col) => { if (field) setField(p, field, String(row[col] ?? '')) })
    if (p.title || p.content) out.push(p)
  }
  return out
}

// ---------- documents ----------

function textFromDocx(bytes: Uint8Array): string {
  const files = unzipSync(bytes, { filter: (f) => f.name === 'word/document.xml' })
  const xml = files['word/document.xml']
  if (!xml) throw new Error('This .docx file has no document text in it.')
  const doc = strFromU8(xml)
  const decode = (s: string) => s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&')
  return doc.split(/<\/w:p>/).map((p) => {
    const isListItem = /<w:numPr>/.test(p)
    let text = ''
    for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br[^>]*\/>/g)) {
      if (m[0].startsWith('<w:tab')) text += '\t'
      else if (m[0].startsWith('<w:br')) text += '\n'
      else text += decode(m[1])
    }
    return isListItem && text.trim() ? `- ${text}` : text
  }).join('\n\n')
}

function textFromHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

// "Label: value" lines. Longest names first so "Scripture text" wins over "Scripture".
const LABELS: [Field, RegExp][] = ([
  ['scripture_text', ['scripture text', 'verse text', 'bible verse text']],
  ['scripture_reference', ['scripture', 'verse', 'bible verse']],
  ['category', ['category']],
  ['tags', ['tags', 'tag']],
  ['language', ['language']],
  ['content', ['prayer points', 'prayer text', 'prayer', 'content']],
  ['title', ['title', 'topic']],
] as [Field, string[]][]).map(([field, names]) => [field, new RegExp(`^\\s*(?:\\*\\*|#+\\s*)?(?:${names.join('|')})\\s*(?:\\*\\*)?\\s*(?:[:：]|\\s[-–—]\\s)\\s*(?:\\*\\*)?\\s*(.*)$`, 'i')])

function parseLabelledText(text: string): ParsedPrayer[] {
  const out: ParsedPrayer[] = []
  let cur: ParsedPrayer | null = null
  let field: Field | null = null
  let buf: string[] = []
  const flush = () => {
    if (cur && field) setField(cur, field, buf.join('\n'))
    buf = []
  }
  for (const line of text.split('\n')) {
    const hit = LABELS.find(([, re]) => re.test(line))
    if (hit) {
      flush()
      const [f, re] = hit
      if (f === 'title' && cur) { out.push(cur); cur = null }
      if (!cur) cur = emptyPrayer()
      field = f
      buf = [line.match(re)![1]]
    } else if (/^\s*[-_=*]{3,}\s*$/.test(line)) {
      continue
    } else if (field) {
      buf.push(line)
    }
  }
  flush()
  if (cur) out.push(cur)
  return out.filter((p) => p.title || p.content)
}

// No labels: a short single-line paragraph is a title; what follows is the prayer.
function parseByHeadings(text: string): ParsedPrayer[] {
  const out: ParsedPrayer[] = []
  let cur: ParsedPrayer | null = null
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  for (const para of paras) {
    const clean = para.replace(/^#+\s*/, '').replace(/^\*\*(.*)\*\*$/, '$1').trim()
    const isHeading = !clean.includes('\n') && clean.length <= 80 && !/[.,;!?"”’]$/.test(clean) && !/^[-•*]\s/.test(clean)
    if (isHeading) {
      if (cur && (cur.title || cur.content)) out.push(cur)
      cur = emptyPrayer()
      cur.title = clean.replace(/^\d+\s*[.)]\s*/, '')
    } else {
      if (!cur) cur = emptyPrayer()
      cur.content = cur.content ? `${cur.content}\n\n${para}` : para
    }
  }
  if (cur && (cur.title || cur.content)) out.push(cur)
  return out.filter((p) => p.content)
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/^data:[^,]*,/, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

Deno.serve(async (req) => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Please sign in again.' }, 401)
    const url = Deno.env.get('SUPABASE_URL') ?? ''
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', { global: { headers: { Authorization: authHeader } } })
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) return json({ error: 'Please sign in again.' }, 401)

    const body = await req.json().catch(() => ({}))
    const { ministry_id, file_name, file_base64, text } = body ?? {}
    if (typeof ministry_id !== 'string' || !ministry_id) return json({ error: 'Missing ministry.' }, 400)

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '')
    let allowed = false
    {
      const { data } = await admin.rpc('is_ministry_admin', { p_ministry_id: ministry_id, p_user_id: user.id })
      allowed = data === true
    }
    if (!allowed) {
      const { data } = await admin.rpc('is_platform_staff', { p_uid: user.id })
      allowed = data === true
    }
    if (!allowed) return json({ error: 'Only this ministry’s leaders can import prayers.' }, 403)

    const warnings = new Set<string>()
    const name = String(file_name ?? '').toLowerCase()
    const ext = name.includes('.') ? name.split('.').pop()! : ''
    let docText = ''
    let prayers: ParsedPrayer[] = []
    let mode: 'sheet' | 'template' | 'headings' = 'template'

    if (typeof file_base64 === 'string' && file_base64) {
      const bytes = decodeBase64(file_base64)
      if (bytes.length > MAX_FILE_BYTES) return json({ error: 'That file is over 10 MB. Split it into smaller files.' }, 400)
      const head = strFromU8(bytes.slice(0, 600)).toLowerCase()
      if (['csv', 'tsv', 'xlsx', 'xls', 'ods'].includes(ext)) {
        const rows = rowsFromSheet(bytes, ext === 'csv' || ext === 'tsv')
        if (rows === null) return json({ error: 'The sheet needs a header row with at least a Title or Prayer column. Download the template to see the layout.' }, 400)
        prayers = rows
        mode = 'sheet'
      } else if (ext === 'docx' || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        docText = textFromDocx(bytes)
      } else if (head.includes('<html') || head.includes('<!doctype') || ext === 'htm' || ext === 'html') {
        docText = textFromHtml(strFromU8(bytes))
      } else if (ext === 'doc' || ext === 'pdf' || ext === 'pages') {
        return json({ error: ext === 'doc'
          ? 'Old Word (.doc) files can’t be read. In Word, choose File › Save As › Word Document (.docx) and upload that.'
          : 'This file type can’t be read. Upload a Word (.docx), Excel (.xlsx), CSV or text file, or paste the text.' }, 400)
      } else {
        docText = strFromU8(bytes)
      }
    } else if (typeof text === 'string' && text.trim()) {
      // Pasted cells from Excel / Google Sheets arrive as tab-separated rows.
      const firstLine = text.split('\n')[0] ?? ''
      if (firstLine.includes('\t') && firstLine.split('\t').some((c) => fieldFor(c))) {
        const rows = rowsFromSheet(new TextEncoder().encode(text), true)
        if (rows) { prayers = rows; mode = 'sheet' }
      }
      if (mode !== 'sheet') docText = text
    } else {
      return json({ error: 'Choose a file or paste some text first.' }, 400)
    }

    if (mode !== 'sheet') {
      docText = tidy(docText.replace(/ /g, ' '))
      if (!docText) return json({ error: 'No text was found in that file.' }, 400)
      if (docText.length > MAX_TEXT_CHARS) return json({ error: 'That document is too long to read in one go. Split it into a few smaller files.' }, 400)
      prayers = parseLabelledText(docText)
      if (!prayers.some((p) => p.title && p.content)) {
        prayers = parseByHeadings(docText)
        mode = 'headings'
        if (prayers.length) warnings.add('This file didn’t use the Title: / Prayer: labels, so each short line was read as a prayer’s title. Check the preview before importing.')
      }
    }

    const missingTitle = prayers.filter((p) => !p.title).length
    if (missingTitle) warnings.add(`${missingTitle} prayer(s) have no title. Add one in the preview, or they’ll be named from their first words.`)
    if (prayers.length > MAX_ROWS) {
      warnings.add(`Only the first ${MAX_ROWS} prayers are shown. Import the rest in a second file.`)
      prayers = prayers.slice(0, MAX_ROWS)
    }
    if (!prayers.length) return json({ error: 'No prayers were found. Check the file follows the template, or paste the text instead.' }, 400)

    return json({ mode, prayers, warnings: [...warnings] })
  } catch (err) {
    console.error('[parse-prayer-import]', err)
    return json({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})
