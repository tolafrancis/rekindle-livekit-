/**
 * Builds a small attendance-report PDF with no library: one table, Helvetica,
 * A4 portrait, paginated. Kept dependency-free on purpose (it is only text).
 *
 * The built-in PDF fonts only cover Latin-1, so names are folded to it:
 * accents are kept where Latin-1 has them, other marks are stripped (ọ → o),
 * and anything left (e.g. non-Latin scripts) becomes "?".
 */

export interface AttendancePdfRow {
  name: string;
  guest: boolean;
  joined: string;
  left: string;
  minutes: number;
}

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 40;
const ROW_H = 18;

const COLS: { label: string; width: number; align?: 'right' }[] = [
  { label: 'Name', width: 175 },
  { label: 'Guest', width: 45 },
  { label: 'Joined', width: 120 },
  { label: 'Left', width: 120 },
  { label: 'Time spent', width: 55, align: 'right' },
];

function toLatin1(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= 32 && code <= 255) { out += ch; continue; }
    // Locale dates can contain narrow no-break spaces and dashes.
    if (/\s/.test(ch)) { out += ' '; continue; }
    if (/[\u2010-\u2015]/.test(ch)) { out += '-'; continue; }
    const folded = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const fc = folded.codePointAt(0) ?? 0;
    out += folded.length && fc >= 32 && fc <= 255 ? folded : '?';
  }
  return out;
}

// Rough Helvetica width (avg glyph ≈ 0.52em) to truncate long cells.
const fit = (s: string, width: number, size: number) => {
  const max = Math.floor(width / (size * 0.52));
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '...' : s;
};

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

const textOp = (x: number, y: number, s: string, size: number, bold = false) =>
  `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${esc(s)}) Tj ET`;

const approxWidth = (s: string, size: number) => s.length * size * 0.52;

const formatMinutes = (mins: number) =>
  mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;

export function buildAttendancePdf(title: string, rows: AttendancePdfRow[]): Blob {
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = PAGE_H - MARGIN;

  const header = () => {
    let x = MARGIN;
    for (const c of COLS) {
      const tx = c.align === 'right' ? x + c.width - approxWidth(c.label, 9) : x;
      ops.push(textOp(tx, y, c.label, 9, true));
      x += c.width;
    }
    ops.push(`0.6 G 0.5 w ${MARGIN} ${y - 5} m ${PAGE_W - MARGIN} ${y - 5} l S 0 G`);
    y -= ROW_H;
  };

  const newPage = () => {
    if (ops.length) pages.push(ops);
    ops = [];
    y = PAGE_H - MARGIN;
  };

  // Title block on page 1.
  ops.push(textOp(MARGIN, y, fit(toLatin1(title), PAGE_W - 2 * MARGIN, 16), 16, true));
  y -= 20;
  const totalMins = rows.reduce((n, r) => n + r.minutes, 0);
  const guests = rows.filter((r) => r.guest).length;
  const summary = `${rows.length} attendance record${rows.length === 1 ? '' : 's'}`
    + (guests ? ` (${guests} guest${guests === 1 ? '' : 's'})` : '')
    + ` - total time ${formatMinutes(totalMins)}`;
  ops.push(textOp(MARGIN, y, summary, 10));
  y -= 14;
  ops.push(textOp(MARGIN, y, `Generated ${new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`, 9));
  y -= 26;
  header();

  for (const r of rows) {
    if (y < MARGIN + ROW_H) { newPage(); header(); }
    const cells = [toLatin1(r.name), r.guest ? 'Yes' : 'No', r.joined, r.left, formatMinutes(r.minutes)];
    let x = MARGIN;
    cells.forEach((raw, i) => {
      const c = COLS[i];
      const s = fit(toLatin1(raw), c.width - 6, 9);
      const tx = c.align === 'right' ? x + c.width - approxWidth(s, 9) : x;
      ops.push(textOp(tx, y, s, 9));
      x += c.width;
    });
    ops.push(`0.88 G 0.3 w ${MARGIN} ${y - 5} m ${PAGE_W - MARGIN} ${y - 5} l S 0 G`);
    y -= ROW_H;
  }
  pages.push(ops);

  // Page numbers.
  pages.forEach((p, i) => {
    const label = `Page ${i + 1} of ${pages.length}`;
    p.push(textOp(PAGE_W - MARGIN - approxWidth(label, 8), MARGIN / 2, label, 8));
  });

  // Assemble objects: 1 catalog, 2 pages, 3 F1, 4 F2, then (page, content) pairs.
  const objs: string[] = [];
  const pageIds: number[] = [];
  pages.forEach((_, i) => pageIds.push(5 + i * 2));
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((p, i) => {
    const pageId = 5 + i * 2;
    const content = p.join('\n');
    objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] `
      + `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objs[pageId + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  // Every char is Latin-1, so string length == byte length.
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;

  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return new Blob([bytes], { type: 'application/pdf' });
}
