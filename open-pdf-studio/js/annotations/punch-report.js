// The punch report: the issue pins of a drawing as a PDF (a summary, then
// one block per pin with a crop of the sheet round the pin, its fields and
// its photos), a CSV and an XLSX. Pure: the app passes the rendered sheet
// crops (punch-report-app.js), so node tests build real files.

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { issueLabel, issueStatusColor, isOverdue, ISSUE_STATUSES, ISSUE_KINDS } from './issue-pin.js';
import { dataUrlToBytes } from './capture.js';

/** Labels: the caller's translations; English fallbacks. */
const L = (labels, key, fallback) => labels?.[key] || fallback;

const COLUMNS = ['number', 'kind', 'title', 'status', 'assignee', 'due', 'overdue', 'sheet', 'location', 'notes',
  'question', 'answer', 'photos', 'created', 'closed'];
const COLUMN_FALLBACK = { number: 'No.', kind: 'Type', title: 'Title', status: 'Status', assignee: 'Assigned to',
  due: 'Due', overdue: 'Overdue', sheet: 'Sheet', location: 'Location', notes: 'Notes', question: 'Question',
  answer: 'Proposed answer', photos: 'Photos', created: 'Created', closed: 'Closed on' };

/**
 * Table rows, header first. pins: issue markups (listIssues order);
 * sheetOf(page) names the sheet; today: 'YYYY-MM-DD' for the overdue column.
 */
export function reportRows(pins, { labels = {}, sheetOf = (p) => String(p), today = '' } = {}) {
  const header = COLUMNS.map((c) => L(labels, `col_${c}`, COLUMN_FALLBACK[c]));
  const yes = L(labels, 'yes', 'Yes');
  const rows = pins.map((ann) => {
    const i = ann.issue;
    return [
      issueLabel(i), L(labels, `kind_${i.kind}`, i.kind), i.title || '', L(labels, `status_${i.status}`, i.status),
      i.assignee || '', i.due || '', isOverdue(i, today) ? yes : '', sheetOf(ann.page), i.location || '',
      i.notes || '', i.question || '', i.answer || '', String((ann.capturePhotos || []).length),
      (i.createdAt || '').slice(0, 10), (i.closedAt || '').slice(0, 10),
    ];
  });
  return [header, ...rows];
}

/** A cell for CSV: quoted, and a leading = + - @ made literal (no formulas). */
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/u.test(text)) text = `'${text}`;
  return /[",\r\n]/u.test(text) || text !== text.trim() ? `"${text.replace(/"/gu, '""')}"` : text;
}

/** CSV bytes (UTF-8 with a BOM so spreadsheet programs read accents). */
export function reportCsv(rows) {
  const text = rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(body, 3);
  return out;
}

/** Counts per kind × status: rows for the summary (header first). */
export function summaryRows(pins, labels = {}) {
  const header = [L(labels, 'col_kind', 'Type'), ...ISSUE_STATUSES.map((s) => L(labels, `status_${s}`, s)), L(labels, 'total', 'Total')];
  const rows = [];
  for (const kind of ISSUE_KINDS) {
    const of = pins.filter((a) => a.issue.kind === kind);
    if (!of.length) continue;
    rows.push([L(labels, `kind_${kind}`, kind), ...ISSUE_STATUSES.map((s) => String(of.filter((a) => a.issue.status === s).length)), String(of.length)]);
  }
  rows.push([L(labels, 'total', 'Total'), ...ISSUE_STATUSES.map((s) => String(pins.filter((a) => a.issue.status === s).length)), String(pins.length)]);
  return [header, ...rows];
}

/** XLSX bytes: an Issues sheet and a Summary sheet. */
export async function reportXlsx(rows, summary, { title = 'Punch report', labels = {} } = {}) {
  const { buildXlsxSheets } = await import('../pdf/office-files.js');
  return buildXlsxSheets([
    { name: L(labels, 'sheetIssues', 'Issues'), rows },
    { name: L(labels, 'sheetSummary', 'Summary'), rows: summary },
  ], { title });
}

// ── PDF ─────────────────────────────────────────────────────────────────────
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 40;
const BODY_W = PAGE_W - MARGIN * 2;
const ink = rgb(0.1, 0.12, 0.15);
const muted = rgb(0.38, 0.42, 0.47);
const rule = rgb(0.82, 0.84, 0.87);

function hex(c) {
  const v = parseInt(String(c).replace('#', ''), 16) || 0;
  return rgb(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
}

/** Text the font can draw: unknown characters become '?' (standard fonts are WinAnsi). */
function drawable(font, text) {
  return Array.from(String(text ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/gu, ' '), (ch) => {
    try { font.encodeText(ch); return ch; } catch { return '?'; }
  }).join('');
}

function wrap(font, text, size, width) {
  const out = [];
  for (const para of drawable(font, text).split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/u)) {
      if (!word) continue;
      const next = line + word;
      if (font.widthOfTextAtSize(next, size) <= width || !line.trim()) { line = next; continue; }
      out.push(line.trimEnd());
      line = word.trimStart();
    }
    // A single word longer than the width: cut it.
    while (font.widthOfTextAtSize(line, size) > width && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut--;
      out.push(line.slice(0, cut));
      line = line.slice(cut);
    }
    out.push(line.trimEnd());
  }
  return out;
}

async function embedImage(pdf, bytes) {
  if (!bytes?.length) return null;
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return await pdf.embedJpg(bytes);
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return await pdf.embedPng(bytes);
  } catch { /* a broken image is left out */ }
  return null;
}

/**
 * The report PDF. input: { title, documentName, generatedAt (Date), filterText,
 * pins, sheetOf(page), crops: Map(annotationId -> image bytes), labels, today,
 * fontBytes? (a TTF for full Unicode; needs fontkit) , fontkit? }
 */
export async function buildPunchReportPdf(input) {
  const { title = 'Punch report', documentName = '', generatedAt = new Date(), filterText = '', pins = [],
    sheetOf = (p) => String(p), crops = new Map(), labels = {}, today = '' } = input;
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreationDate(generatedAt);
  let font;
  let bold;
  if (input.fontBytes && input.fontkit) {
    pdf.registerFontkit(input.fontkit);
    font = await pdf.embedFont(input.fontBytes, { subset: true });
    bold = input.boldFontBytes ? await pdf.embedFont(input.boldFontBytes, { subset: true }) : font;
  } else {
    font = await pdf.embedFont(StandardFonts.Helvetica);
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  }

  let page = pdf.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  const pages = [page];
  const newPage = () => { page = pdf.addPage([PAGE_W, PAGE_H]); pages.push(page); y = PAGE_H - MARGIN; };
  const need = (h) => { if (y - h < MARGIN + 20) newPage(); };
  const text = (t, x, size, f = font, color = ink) => page.drawText(drawable(f, t), { x, y, size, font: f, color });

  // Cover: title, drawing, date, filter, summary table.
  text(title, MARGIN, 20, bold); y -= 26;
  if (documentName) { text(documentName, MARGIN, 11, font, muted); y -= 16; }
  text(L(labels, 'generated', `Generated ${generatedAt.toISOString().slice(0, 10)}`), MARGIN, 10, font, muted); y -= 14;
  if (filterText) { text(filterText, MARGIN, 10, font, muted); y -= 14; }
  y -= 10;
  text(L(labels, 'summary', 'Summary'), MARGIN, 12, bold); y -= 18;
  const sum = summaryRows(pins, labels);
  const colW = BODY_W / sum[0].length;
  sum.forEach((row, r) => {
    row.forEach((cell, c) => {
      const f = r === 0 || r === sum.length - 1 ? bold : font;
      page.drawText(drawable(f, cell), { x: MARGIN + c * colW + 2, y, size: 9, font: f, color: ink });
    });
    y -= 6;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + BODY_W, y }, thickness: 0.5, color: rule });
    y -= 10;
  });
  y -= 10;

  // One block per pin.
  const CROP_W = 230;
  const CROP_H = 150;
  const fieldsX = MARGIN + CROP_W + 14;
  const fieldsW = BODY_W - CROP_W - 14;
  const PH = 110;
  const PW = (BODY_W - 3 * 8) / 4;
  for (const ann of pins) {
    const i = ann.issue;
    // The whole block on one page when it fits: header, crop, photo rows.
    const photoRows = Math.ceil((ann.capturePhotos || []).length / 4);
    need(Math.min(PAGE_H - 2 * MARGIN - 40, 28 + CROP_H + 12 + photoRows * (PH + 10) + 12));
    // Header: the pin label in its status colour, then the title.
    const color = hex(issueStatusColor(i.status));
    page.drawRectangle({ x: MARGIN, y: y - 4, width: BODY_W, height: 20, color: rgb(0.95, 0.96, 0.97) });
    page.drawRectangle({ x: MARGIN, y: y - 4, width: 4, height: 20, color });
    const label = issueLabel(i);
    page.drawText(drawable(bold, label), { x: MARGIN + 10, y: y + 2, size: 11, font: bold, color });
    const lw = bold.widthOfTextAtSize(drawable(bold, label), 11);
    const titleLine = wrap(bold, i.title || '', 11, BODY_W - lw - 30)[0] || '';
    page.drawText(titleLine, { x: MARGIN + 18 + lw, y: y + 2, size: 11, font: bold, color: ink });
    y -= 28;
    const top = y;
    // Sheet crop round the pin.
    const crop = await embedImage(pdf, crops.get(ann.id));
    if (crop) {
      const s = Math.min(CROP_W / crop.width, CROP_H / crop.height);
      const w = crop.width * s;
      const h = crop.height * s;
      page.drawImage(crop, { x: MARGIN, y: top - h, width: w, height: h });
      page.drawRectangle({ x: MARGIN, y: top - h, width: w, height: h, borderColor: rule, borderWidth: 0.75 });
    }
    // Fields.
    const fields = [
      ['status', `${L(labels, `status_${i.status}`, i.status)}${isOverdue(i, today) ? ` (${L(labels, 'overdue', 'Overdue')})` : ''}`],
      ['kind', L(labels, `kind_${i.kind}`, i.kind)],
      ['assignee', i.assignee], ['due', i.due], ['sheet', sheetOf(ann.page)], ['location', i.location],
      ['question', i.question], ['answer', i.answer], ['notes', i.notes],
      ['created', (i.createdAt || '').slice(0, 10)], ['closed', (i.closedAt || '').slice(0, 10)],
    ].filter(([, v]) => v);
    let fy = top - 8;
    for (const [key, value] of fields) {
      const name = `${L(labels, `col_${key}`, COLUMN_FALLBACK[key])}:`;
      const lines = wrap(font, value, 9, fieldsW - 90);
      if (fy - lines.length * 11 < MARGIN + 20) break;
      page.drawText(drawable(bold, name), { x: fieldsX, y: fy, size: 9, font: bold, color: muted });
      for (const line of lines) {
        page.drawText(line, { x: fieldsX + 90, y: fy, size: 9, font, color: ink });
        fy -= 11;
      }
      fy -= 2;
    }
    y = Math.min(top - CROP_H, fy) - 12;
    // Photos, four to a row.
    const photos = ann.capturePhotos || [];
    for (let k = 0; k < photos.length; k += 4) {
      need(PH + 16);
      let x = MARGIN;
      for (const photo of photos.slice(k, k + 4)) {
        const img = await embedImage(pdf, dataUrlToBytes(photo.dataUrl));
        if (img) {
          const s = Math.min(PW / img.width, PH / img.height);
          page.drawImage(img, { x, y: y - img.height * s, width: img.width * s, height: img.height * s });
        }
        x += PW + 8;
      }
      y -= PH + 10;
    }
    page.drawLine({ start: { x: MARGIN, y: y + 4 }, end: { x: MARGIN + BODY_W, y: y + 4 }, thickness: 0.5, color: rule });
    y -= 12;
  }

  // Page numbers.
  pages.forEach((p, n) => {
    const t = `${n + 1} / ${pages.length}`;
    p.drawText(t, { x: PAGE_W - MARGIN - font.widthOfTextAtSize(t, 8), y: MARGIN - 18, size: 8, font, color: muted });
  });
  return pdf.save();
}
