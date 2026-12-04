// Sharing from the tablet (the share sheet, field-bridge.js) and handing an
// export to the user: share it where there is a share sheet, otherwise save
// it through the save dialog. Used by File ▸ Share, the punch report and
// the Markups List exports.

import i18next from '../i18n/config.js';
import { hasCapability } from '../core/capabilities.js';
import { exportBaseName, mimeTypeFor } from '../core/document-name.js';

const tr = (key, options = {}) => i18next.t(`share.${key}`, { ns: 'common', ...options });

function status(message, ms = 5000) {
  import('../ui/chrome/status-bar.js').then((m) => m.updateStatusMessage(message, ms)).catch(() => {});
}

function warn(message) {
  import('../bridge.js').then((m) => m.showMessage(message, tr('title'))).catch(() => status(message));
}

/** Whether exports go to the share sheet here. */
export const canShare = () => hasCapability('share');

/**
 * Hands export files to the user: [{ name, bytes, mime? }]. On a tablet
 * the share sheet (one sheet for all files), elsewhere a save dialog per
 * file. Resolves to the number of files handed over.
 */
export async function deliverFiles(files, { title = '', subject = '' } = {}) {
  const list = (files || []).filter((f) => f && f.bytes && f.name)
    .map((f) => ({ ...f, mime: f.mime || mimeTypeFor(f.name) }));
  if (!list.length) return 0;
  if (canShare()) {
    try {
      const { shareFiles } = await import('./field-bridge.js');
      status(tr('preparing', { name: list.map((f) => f.name).join(', ') }), 3000);
      if (await shareFiles(list, { title: title || tr('sheetTitle', { name: list[0].name }), subject })) return list.length;
    } catch (e) {
      warn(tr('failed', { error: e?.message || String(e) }));
      return 0;
    }
  }
  const { saveFileDialog, writeBinaryFile } = await import('../core/platform.js');
  let saved = 0;
  for (const file of list) {
    const ext = file.name.split('.').pop() || '*';
    const path = await saveFileDialog(file.name, [{ name: ext.toUpperCase(), extensions: [ext] }]);
    if (!path) continue;
    await writeBinaryFile(path, file.bytes);
    saved += 1;
  }
  return saved;
}

/**
 * Where an export goes: a sink with write(bytes), or null when the user
 * cancelled. On a tablet the user picks Share (the share sheet) or Save
 * (the system's create-document picker); elsewhere the save dialog.
 * `suggested`: the suggested path or name; `filters`: the save dialog's.
 */
export async function exportSink(suggested, filters) {
  const { saveFileDialog, writeBinaryFile, extractFileName } = await import('../core/platform.js');
  const name = extractFileName(suggested) || 'export';
  if (canShare()) {
    const { askChoice } = await import('./ask-choice.js');
    const how = await askChoice({
      title: tr('title'), message: tr('howMessage', { name }),
      choices: [{ id: 'save', label: tr('saveChoice') }, { id: 'share', label: tr('shareChoice'), primary: true }],
    });
    if (!how) return null;
    if (how === 'share') {
      return { name, shared: true, write: async (bytes) => (await deliverFiles([{ name, bytes }], { subject: name })) > 0 };
    }
  }
  const path = await saveFileDialog(suggested, filters);
  if (!path) return null;
  return { name, path, shared: false, write: async (bytes) => { await writeBinaryFile(path, bytes); return true; } };
}

/**
 * File ▸ Share: the active drawing with its markups as they would be saved
 * (the file on the tablet is not written), through the share sheet.
 */
export async function shareActiveDocument() {
  const [{ getActiveDocument }, { savedPdfBytes }] = await Promise.all([
    import('../core/state.js'), import('../pdf/saver.js'),
  ]);
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) { warn(tr('noDocument')); return false; }
  const bytes = await savedPdfBytes(doc);
  if (!bytes) return false;
  const name = `${exportBaseName(doc)}.pdf`;
  return (await deliverFiles([{ name, bytes, mime: 'application/pdf' }], { subject: name })) > 0;
}

/**
 * File > Print on a tablet: the drawing with its markups as they would be
 * saved, through Android's print dialog (printer, Save as PDF, pages).
 */
export async function printActiveDocument() {
  const [{ getActiveDocument }, { savedPdfBytes }, { printPdf }] = await Promise.all([
    import('../core/state.js'), import('../pdf/saver.js'), import('./field-bridge.js'),
  ]);
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) { warn(tr('noDocument')); return false; }
  const bytes = await savedPdfBytes(doc);
  if (!bytes) return false;
  try {
    return await printPdf(`${exportBaseName(doc)}.pdf`, bytes);
  } catch (e) {
    warn(tr('printFailed', { error: e?.message || String(e) }));
    return false;
  }
}
