// The punch report in the app: renders a crop of the sheet round each pin
// (with the markups, so the pin shows), builds the chosen formats
// (punch-report.js) and hands the files over: the share sheet on a tablet,
// save dialogs on the desktop (mobile/share-actions.js deliverFiles).

import i18next from '../i18n/config.js';
import { getActiveDocument } from '../core/state.js';
import { exportBaseName } from '../core/document-name.js';
import { reportRows, reportCsv, summaryRows, reportXlsx, buildPunchReportPdf } from './punch-report.js';

const tr = (key, options = {}) => i18next.t(`issues.${key}`, { ns: 'common', ...options });

const CROP_SCALE = 2;
const CROP_W = 600; // px at CROP_SCALE: 300 x 200 pt of sheet round the pin
const CROP_H = 400;

/** Translated labels for the report builders. */
export function reportLabels() {
  const labels = { yes: i18next.t('common:yes', { defaultValue: 'Yes' }), total: 'Total',
    summary: tr('reportSummary'), overdue: tr('overdue'), sheetIssues: tr('listTitle'), sheetSummary: tr('reportSummary') };
  for (const c of ['number', 'kind', 'title', 'status', 'assignee', 'due', 'sheet', 'location', 'notes', 'question', 'answer', 'photos', 'created', 'closed']) {
    labels[`col_${c}`] = tr(`fields.${c}`);
  }
  labels.col_overdue = tr('overdue');
  for (const s of ['open', 'inProgress', 'ready', 'closed']) labels[`status_${s}`] = tr(`status.${s}`);
  for (const k of ['punch', 'rfi', 'observation', 'safety']) labels[`kind_${k}`] = tr(`kind.${k}`);
  return labels;
}

/**
 * The sheet name of a page in the report: set number and title, the PDF's
 * page label, else "Page n" (sets/sheet-name.js). A report leaves the app,
 * so it never carries a name that is only shown on a tablet.
 */
export async function sheetNamer(doc) {
  const { sheetNamerForDocument } = await import('../sets/sheet-name.js');
  return sheetNamerForDocument(doc, (page) => tr('pageN', { page }), { written: true });
}

async function canvasJpeg(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** A crop of the sheet round each pin (Map id -> JPEG bytes); a failed crop is left out. */
async function pinCrops(doc, pins) {
  const crops = new Map();
  const [{ renderPageOffscreen }, { paginaNaarWeergave }] = await Promise.all([
    import('../pdf/exporter.js'), import('../pdf/weergave-ruimte.js'),
  ]);
  for (const ann of pins) {
    try {
      const page = await doc.pdfDoc.getPage(ann.page);
      const extra = doc.pageRotations?.[ann.page] || 0;
      const vp = page.getViewport(extra ? { scale: CROP_SCALE, rotation: (page.rotate + extra) % 360 } : { scale: CROP_SCALE });
      const tip = paginaNaarWeergave(ann.page, ann.x + (ann.width || 30) / 2, ann.y + (ann.height || 39), doc);
      const w = Math.min(CROP_W, Math.floor(vp.width));
      const h = Math.min(CROP_H, Math.floor(vp.height));
      const x = Math.max(0, Math.min(Math.floor(vp.width) - w, Math.round(tip.x * CROP_SCALE - w / 2)));
      const y = Math.max(0, Math.min(Math.floor(vp.height) - h, Math.round(tip.y * CROP_SCALE - h * 0.6)));
      const canvas = await renderPageOffscreen(ann.page, CROP_SCALE, { deel: { x, y, breedte: w, hoogte: h }, doc });
      const bytes = await canvasJpeg(canvas);
      canvas.width = 0; canvas.height = 0; // release the bitmap now
      if (bytes) crops.set(ann.id, bytes);
    } catch (e) {
      console.warn('[punch report] no sheet crop for', ann.id, e);
    }
    if (getActiveDocument() !== doc) throw new Error(i18next.t('documentChangedDuringSave', { defaultValue: 'The document changed. Try again.' }));
  }
  return crops;
}

async function reportFonts() {
  try {
    const [fontkit, regular, bold] = await Promise.all([
      import('@pdf-lib/fontkit').then((m) => m.default),
      fetch('/pdfjs/web/standard_fonts/LiberationSans-Regular.ttf').then((r) => (r.ok ? r.arrayBuffer() : null)),
      fetch('/pdfjs/web/standard_fonts/LiberationSans-Bold.ttf').then((r) => (r.ok ? r.arrayBuffer() : null)),
    ]);
    if (!regular) return {};
    return { fontkit, fontBytes: new Uint8Array(regular), boldFontBytes: bold ? new Uint8Array(bold) : null };
  } catch {
    return {}; // the standard fonts then (accents outside WinAnsi show as '?')
  }
}

/**
 * Builds the report files for `pins` of the active drawing:
 * formats ⊆ ['pdf', 'csv', 'xlsx']. Resolves to [{ name, bytes, mime }].
 */
export async function buildPunchReportFiles(pins, { formats = ['pdf', 'csv', 'xlsx'], filterText = '' } = {}) {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return [];
  const labels = reportLabels();
  const today = new Date().toISOString().slice(0, 10);
  const sheetOf = await sheetNamer(doc);
  const base = `${exportBaseName(doc)}-${tr('reportTitle').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}`;
  const files = [];
  const rows = reportRows(pins, { labels, sheetOf, today });
  if (formats.includes('pdf')) {
    const crops = await pinCrops(doc, pins);
    const generatedAt = new Date();
    labels.generated = tr('reportGenerated', { date: generatedAt.toLocaleString() });
    const bytes = await buildPunchReportPdf({ title: tr('reportTitle'), documentName: exportBaseName(doc), generatedAt,
      filterText, pins, sheetOf, crops, labels, today, ...(await reportFonts()) });
    files.push({ name: `${base}.pdf`, bytes, mime: 'application/pdf' });
  }
  if (formats.includes('csv')) files.push({ name: `${base}.csv`, bytes: reportCsv(rows), mime: 'text/csv' });
  if (formats.includes('xlsx')) {
    files.push({ name: `${base}.xlsx`, bytes: await reportXlsx(rows, summaryRows(pins, labels), { title: tr('reportTitle'), labels }),
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  return files;
}

/** Builds and hands over the report. Resolves to the number of files handed over. */
export async function sharePunchReport(pins, options = {}) {
  const status = (m, ms) => import('../ui/chrome/status-bar.js').then((s) => s.updateStatusMessage(m, ms)).catch(() => {});
  status(tr('reportBusy'), 60000);
  try {
    const files = await buildPunchReportFiles(pins, options);
    const { deliverFiles } = await import('../mobile/share-actions.js');
    const n = await deliverFiles(files, { title: tr('reportTitle'), subject: tr('reportTitle') });
    status(n ? tr('reportDone', { files: files.map((f) => f.name).join(', ') }) : '', 5000);
    return n;
  } catch (e) {
    status('', 1);
    const { showMessage } = await import('../bridge.js');
    showMessage(tr('reportFailed', { error: e?.message || String(e) }), tr('reportTitle'));
    return 0;
  }
}
