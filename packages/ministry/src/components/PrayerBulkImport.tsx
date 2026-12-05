// Bulk prayer import for Ministry Settings › Prayer Library: upload a Word doc,
// a sheet (CSV / Excel, or a Google Doc / Sheet downloaded as one), or paste
// text, check every prayer in a preview, then save them all at once to
// ministry_prayer_library.
//
// Reading the file happens in the parse-prayer-import edge function (sheet
// columns or "Title:" / "Prayer:" labels, no AI). It returns rows and writes
// nothing; saving happens here, under the leader's own RLS.
// Templates live at /templates/prayer-import-template.{docx,csv} in apps/ministry.
import React, { useMemo, useState } from 'react';
import {
  Upload, FileText, FileSpreadsheet, Download, Loader2, ChevronDown, ChevronRight,
  AlertTriangle, CheckCircle2, Lightbulb, ArrowLeft,
} from 'lucide-react';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { Textarea } from '@rekindle/ui/textarea';
import { Label } from '@rekindle/ui/label';
import { Badge } from '@rekindle/ui/badge';
import { Checkbox } from '@rekindle/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@rekindle/ui/dialog';
import { toast } from '@rekindle/ui/use-toast';
import { supabase } from '@rekindle/supabase';
import { useAuth } from '@rekindle/features/AuthContext';
import { useLanguage } from '@rekindle/features/LanguageContext';

interface ParsedPrayer {
  title: string;
  content: string;
  category: string;
  scripture_reference: string;
  scripture_text: string;
  tags: string[];
  language: string;
}

interface Row extends ParsedPrayer {
  key: number;
  include: boolean;
  open: boolean;
}

interface Props {
  ministryId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The category names the Prayer Library uses; anything else becomes the fallback. */
  categories: string[];
  campaigns?: { id: string; title: string }[];
  onImported?: (count: number) => void;
}

const ACCEPT = '.docx,.csv,.tsv,.xlsx,.xls,.ods,.txt,.md,.htm,.html';
const MAX_BYTES = 10 * 1024 * 1024;
const FALLBACK_CATEGORY = 'General';

/** The fields to put in a doc or sheet, shown in the tips. */
export const PRAYER_IMPORT_FIELDS: Array<{ label: string; needed: boolean; hint: string }> = [
  { label: 'Title', needed: true, hint: 'The prayer’s title, e.g. Prayer for Healing.' },
  { label: 'Prayer', needed: true, hint: 'The prayer itself. Leave a blank line between paragraphs.' },
  { label: 'Category', needed: false, hint: 'e.g. Morning, Healing, Family. Unknown ones become General.' },
  { label: 'Scripture', needed: false, hint: 'A verse reference, e.g. Psalm 23:1.' },
  { label: 'Scripture text', needed: false, hint: 'The words of that verse.' },
  { label: 'Tags', needed: false, hint: 'Comma separated, e.g. peace, rest.' },
  { label: 'Language', needed: false, hint: 'A code like en, fr or yo. Defaults to en.' },
];

const readAsBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

const LANGUAGE_NAMES: Record<string, string> = {
  english: 'en', spanish: 'es', french: 'fr', portuguese: 'pt', german: 'de', swahili: 'sw',
  yoruba: 'yo', igbo: 'ig', chinese: 'zh', arabic: 'ar', vietnamese: 'vi', hausa: 'ha',
};

const firstWords = (s: string) => {
  const words = s.replace(/\s+/g, ' ').trim().split(' ').slice(0, 7).join(' ');
  return words.length < s.trim().length ? `${words}…` : words;
};

export const PrayerBulkImport: React.FC<Props> = ({ ministryId, open, onOpenChange, categories, campaigns = [], onImported }) => {
  const { user } = useAuth();
  const { t } = useLanguage();
  const tr = (key: string, fallback: string) => t('prayerImport', key, fallback);

  const [step, setStep] = useState<'upload' | 'preview' | 'done'>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [showTips, setShowTips] = useState(true);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<'sheet' | 'template' | 'headings'>('template');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [existingTitles, setExistingTitles] = useState<Set<string>>(new Set());
  const [campaignId, setCampaignId] = useState('none');
  const [result, setResult] = useState<{ added: number; skipped: number; failed: string[] } | null>(null);

  const categoryFor = useMemo(() => {
    const byKey = new Map(categories.map((c) => [c.toLowerCase().replace(/[^a-z]/g, ''), c]));
    return (raw: string) => {
      // "Morning Prayers" / "morning prayer" → Morning; unknown → General.
      const k = raw.toLowerCase().replace(/[^a-z]/g, '');
      return byKey.get(k) ?? byKey.get(k.replace(/prayers?$/, '')) ?? FALLBACK_CATEGORY;
    };
  }, [categories]);

  const reset = () => {
    setStep('upload'); setFile(null); setPasted(''); setRows([]); setWarnings([]); setResult(null); setCampaignId('none');
  };
  const close = (next: boolean) => {
    if (!next && (parsing || saving)) return;
    onOpenChange(next);
    if (!next) setTimeout(reset, 200);
  };

  const titleKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

  const readFile = async () => {
    if (!file && !pasted.trim()) {
      toast({ title: tr('nothingChosen', 'Choose a file or paste your prayers first.'), variant: 'destructive' });
      return;
    }
    if (file && file.size > MAX_BYTES) {
      toast({ title: tr('tooBig', 'That file is over 10 MB. Split it into smaller files.'), variant: 'destructive' });
      return;
    }
    setParsing(true);
    try {
      const body: Record<string, unknown> = { ministry_id: ministryId };
      if (file) { body.file_name = file.name; body.file_base64 = await readAsBase64(file); }
      else body.text = pasted;
      const [{ data, error }, existingRes] = await Promise.all([
        supabase.functions.invoke('parse-prayer-import', { body }),
        supabase.from('ministry_prayer_library').select('title').eq('ministry_id', ministryId),
      ]);
      if (error || data?.error) {
        let msg = data?.error as string | undefined;
        if (!msg && error && (error as any).context?.json) {
          try { msg = (await (error as any).context.json())?.error; } catch { /* keep generic */ }
        }
        throw new Error(msg || error?.message || tr('readFailed', 'The file could not be read.'));
      }
      const titles = new Set<string>((existingRes.data ?? []).map((r: any) => titleKey(String(r.title ?? ''))));
      const parsed = (data?.prayers ?? []) as ParsedPrayer[];
      setExistingTitles(titles);
      setMode(data?.mode ?? 'template');
      setWarnings(data?.warnings ?? []);
      setRows(parsed.map((p, i) => {
        const title = p.title?.trim() || firstWords(p.content ?? '');
        return {
          ...p,
          title,
          category: categoryFor(p.category ?? ''),
          tags: p.tags ?? [],
          key: i,
          open: false,
          // Already in the library: left unticked so it isn't added twice.
          include: !titles.has(titleKey(title)),
        };
      }));
      setStep('preview');
    } catch (err: any) {
      toast({ title: tr('readFailedTitle', 'Couldn’t read that file'), description: err?.message, variant: 'destructive' });
    } finally {
      setParsing(false);
    }
  };

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const toSave = rows.filter((r) => r.include && r.title.trim() && r.content.trim());

  const languageFor = (raw: string) => {
    const v = raw.trim().toLowerCase();
    if (!v) return 'en';
    if (/^[a-z]{2,3}$/.test(v)) return v;
    return LANGUAGE_NAMES[v] ?? 'en';
  };

  const payloadFor = (r: Row) => ({
    ministry_id: ministryId,
    title: r.title.trim(),
    content: r.content.trim(),
    category: r.category || FALLBACK_CATEGORY,
    scripture_reference: r.scripture_reference.trim() || null,
    scripture_text: r.scripture_text.trim() || null,
    language: languageFor(r.language),
    tags: r.tags.map((x) => x.trim()).filter(Boolean),
    is_seasonal: false,
    campaign_id: campaignId === 'none' ? null : campaignId,
    visibility: 'public',
    is_active: true,
    created_by: user?.id,
  });

  const save = async () => {
    if (!user?.id || !toSave.length) return;
    setSaving(true);
    const failed: string[] = [];
    let added = 0;
    try {
      for (let i = 0; i < toSave.length; i += 50) {
        const chunk = toSave.slice(i, i + 50);
        const { error } = await supabase.from('ministry_prayer_library').insert(chunk.map(payloadFor));
        if (!error) { added += chunk.length; continue; }
        // One bad row fails the batch; retry one at a time so the rest still save.
        for (const r of chunk) {
          const { error: oneError } = await supabase.from('ministry_prayer_library').insert(payloadFor(r));
          if (oneError) failed.push(`${r.title}: ${oneError.message}`);
          else added++;
        }
      }
      setResult({ added, skipped: rows.length - toSave.length, failed });
      setStep('done');
      if (added > 0) onImported?.(added);
    } finally {
      setSaving(false);
    }
  };

  const tips = (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <button type="button" className="flex w-full items-center gap-2 font-medium" onClick={() => setShowTips((v) => !v)}>
        <Lightbulb className="h-4 w-4 shrink-0" />
        <span className="flex-1 text-left">{tr('tipsTitle', 'How to lay out your file')}</span>
        {showTips ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
      </button>
      {showTips && (
        <div className="mt-2 space-y-2">
          <p>{tr('tipsSheet', 'In a sheet (Excel, Google Sheets or CSV): one row per prayer, with these column headings in the first row.')}</p>
          <p>{tr('tipsDoc', 'In a document (Word or Google Docs): start each prayer with a “Title:” line, then write each part after its label and a colon, for example “Prayer: Lord, ...”.')}</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {PRAYER_IMPORT_FIELDS.map((f) => (
              <li key={f.label} className="leading-snug">
                <span className="font-semibold">{tr(`field.${f.label}`, f.label)}</span>
                {f.needed && <span className="ml-1 text-xs text-amber-700">({tr('needed', 'needed')})</span>}
                <span className="block text-xs text-amber-800">{tr(`hint.${f.label}`, f.hint)}</span>
              </li>
            ))}
          </ul>
          <p>{tr('tipsNoLabels', 'No labels? A document where each prayer has a short heading line followed by the prayer also works. You check everything before it is saved.')}</p>
          <p>{tr('tipsGoogle', 'Using Google Docs or Sheets? Choose File › Download › Microsoft Word (.docx) or Microsoft Excel (.xlsx) and upload that, or copy everything and paste it below.')}</p>
        </div>
      )}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5 text-purple-600" />
            {tr('title', 'Import prayers')}
          </DialogTitle>
          <DialogDescription>
            {tr('desc', 'Add many prayers at once from a Word or Google document, or an Excel, Google or CSV sheet.')}
          </DialogDescription>
        </DialogHeader>

        {step === 'upload' && (
          <div className="space-y-4">
            {tips}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" asChild>
                <a href="/templates/prayer-import-template.docx" download>
                  <FileText className="mr-2 h-4 w-4" />{tr('docTemplate', 'Word template')}<Download className="ml-2 h-3.5 w-3.5" />
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href="/templates/prayer-import-template.csv" download>
                  <FileSpreadsheet className="mr-2 h-4 w-4" />{tr('sheetTemplate', 'Sheet template (CSV)')}<Download className="ml-2 h-3.5 w-3.5" />
                </a>
              </Button>
            </div>

            <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-purple-200 p-6 text-center hover:bg-purple-50">
              <Upload className="h-6 w-6 text-purple-500" />
              <span className="font-medium">{file ? file.name : tr('chooseFile', 'Choose a file')}</span>
              <span className="text-xs text-gray-500">{tr('fileTypes', 'Word (.docx), Excel (.xlsx), CSV or text, up to 10 MB')}</span>
              <input
                type="file"
                accept={ACCEPT}
                className="hidden"
                onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPasted(''); e.target.value = ''; }}
              />
            </label>

            <div>
              <button type="button" className="text-sm font-medium text-purple-700" onClick={() => setShowPaste((v) => !v)}>
                {showPaste ? tr('hidePaste', 'Hide the text box') : tr('orPaste', 'Or paste the text instead')}
              </button>
              {showPaste && (
                <Textarea
                  className="mt-2 min-h-[160px]"
                  placeholder={tr('pastePlaceholder', 'Title: Prayer for Peace\nCategory: Morning\nScripture: Philippians 4:6-7\nPrayer:\nLord, ...')}
                  value={pasted}
                  onChange={(e) => { setPasted(e.target.value); if (e.target.value) setFile(null); }}
                />
              )}
            </div>
          </div>
        )}

        {step === 'preview' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="outline">{tr('found', '{n} prayers found').replace('{n}', String(rows.length))}</Badge>
              {mode === 'sheet' && <Badge variant="outline">{tr('readSheet', 'Read from sheet columns')}</Badge>}
              {mode === 'template' && <Badge variant="outline">{tr('readTemplate', 'Read from template labels')}</Badge>}
              {mode === 'headings' && <Badge variant="outline">{tr('readHeadings', 'Read from headings')}</Badge>}
            </div>

            {warnings.length > 0 && (
              <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                {warnings.map((w) => (
                  <p key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{w}</p>
                ))}
              </div>
            )}

            {campaigns.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Label className="text-sm">{tr('addToCampaign', 'Add them to a campaign')}</Label>
                <Select value={campaignId} onValueChange={setCampaignId}>
                  <SelectTrigger className="w-60"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{tr('noCampaign', 'No campaign')}</SelectItem>
                    {campaigns.map((c) => <SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="divide-y rounded-lg border">
              {rows.map((r) => {
                const already = existingTitles.has(titleKey(r.title));
                const missing = !r.title.trim() || !r.content.trim();
                return (
                  <div key={r.key} className={`p-3 ${r.include ? '' : 'bg-gray-50 opacity-70'}`}>
                    <div className="flex items-start gap-3">
                      <Checkbox
                        checked={r.include}
                        onCheckedChange={(v) => update(r.key, { include: v === true })}
                        aria-label={tr('include', 'Include')}
                        className="mt-1"
                      />
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => update(r.key, { open: !r.open })}>
                        <div className="flex flex-wrap items-center gap-2">
                          {r.open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                          <span className="font-medium">{r.title || tr('untitled', 'Untitled')}</span>
                          <Badge variant="secondary" className="text-xs">{r.category}</Badge>
                          {r.scripture_reference && <span className="text-xs text-gray-500">{r.scripture_reference}</span>}
                          {already && <Badge variant="outline" className="text-xs text-amber-700">{tr('alreadyThere', 'Already in your library')}</Badge>}
                          {missing && <Badge variant="outline" className="text-xs text-red-600">{!r.content.trim() ? tr('noPrayer', 'No prayer text') : tr('noTitle', 'No title')}</Badge>}
                        </div>
                        {!r.open && <p className="mt-1 line-clamp-2 text-sm text-gray-600">{r.content}</p>}
                      </button>
                    </div>
                    {r.open && (
                      <div className="mt-3 grid gap-3 pl-7 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                          <Label className="text-xs">{tr('field.Title', 'Title')}</Label>
                          <Input value={r.title} onChange={(e) => update(r.key, { title: e.target.value })} />
                        </div>
                        <div>
                          <Label className="text-xs">{tr('field.Category', 'Category')}</Label>
                          <Select value={r.category} onValueChange={(v) => update(r.key, { category: v })}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label className="text-xs">{tr('field.Scripture', 'Scripture')}</Label>
                          <Input value={r.scripture_reference} onChange={(e) => update(r.key, { scripture_reference: e.target.value })} />
                        </div>
                        <div className="sm:col-span-2">
                          <Label className="text-xs">{tr('field.Scripture text', 'Scripture text')}</Label>
                          <Textarea className="min-h-[60px]" value={r.scripture_text} onChange={(e) => update(r.key, { scripture_text: e.target.value })} />
                        </div>
                        <div className="sm:col-span-2">
                          <Label className="text-xs">{tr('field.Prayer', 'Prayer')}</Label>
                          <Textarea className="min-h-[140px]" value={r.content} onChange={(e) => update(r.key, { content: e.target.value })} />
                        </div>
                        <div className="sm:col-span-2">
                          <Label className="text-xs">{tr('field.Tags', 'Tags')}</Label>
                          <Input
                            value={r.tags.join(', ')}
                            onChange={(e) => update(r.key, { tags: e.target.value.split(',').map((x) => x.trim()) })}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {step === 'done' && result && (
          <div className="space-y-3 py-2">
            <p className="flex items-center gap-2 text-lg font-medium">
              <CheckCircle2 className="h-5 w-5 text-green-600" />
              {tr('doneAdded', '{n} prayers added').replace('{n}', String(result.added))}
            </p>
            {result.skipped > 0 && (
              <p className="text-sm text-gray-600">{tr('doneSkipped', '{n} left out (unticked or missing a title or prayer).').replace('{n}', String(result.skipped))}</p>
            )}
            {result.failed.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <p className="font-medium">{tr('doneFailed', 'These could not be saved:')}</p>
                <ul className="mt-1 list-disc pl-5">{result.failed.map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          {step === 'upload' && (
            <Button onClick={readFile} disabled={parsing || (!file && !pasted.trim())}>
              {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileText className="mr-2 h-4 w-4" />}
              {parsing ? tr('reading', 'Reading…') : tr('read', 'Read file')}
            </Button>
          )}
          {step === 'preview' && (
            <>
              <Button variant="outline" onClick={() => setStep('upload')} disabled={saving}>
                <ArrowLeft className="mr-2 h-4 w-4" />{tr('back', 'Back')}
              </Button>
              <Button onClick={save} disabled={saving || toSave.length === 0}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {tr('importN', 'Import {n} prayers').replace('{n}', String(toSave.length))}
              </Button>
            </>
          )}
          {step === 'done' && <Button onClick={() => close(false)}>{tr('close', 'Close')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default PrayerBulkImport;
