// Sheet names in the open drawing: two answers to "what is this page
// called", kept apart on purpose, and how names from the review list are
// applied.
//
// 1. What the PDF holds: filePageLabels(doc) (pdf/file-page-labels.js). The
//    PDF's page labels as PDF.js reads them (getPageLabels(), which is never
//    changed), or the
//    labels the operator applied into the PDF and that wait for the next
//    save (doc.pageLabelEdit). Everything that is written into a document
//    or leaves the app uses only this: stamps and their fields, the Markups
//    List's exports, the punch report, Page Labels, bookmarks made from
//    labels, the saver. The same file gives the same stamp and the same
//    export on a tablet and on a desktop.
//
// 2. What is shown on a tablet to find a sheet: shownPageLabels(doc) and
//    documentSheetNames(doc). On top of 1, for pages the PDF does not name:
//    the names its bookmarks give, a one-sheet file's name
//    (sheet-names.js namesFromDocument), and the names kept on this device
//    for the drawing (sheet-names-store.js). Only lists on screen read this:
//    the page field, Go to Sheet, the command palette's page rows, the
//    Markups List and the Markups pane on screen, the Issues list. On the
//    desktop 2 is 1.
//
// Apply keeps names in the PDF (page labels and bookmarks, written by the
// next save, one undo step) or on this device only.

import { state, getActiveDocument } from '../core/state.js';
import { isTabletLayout } from '../core/tablet-layout.js';
import { yieldToMain } from '../core/yield-to-main.js';
import {
  namesFromDocument, namesSignature, bookmarksForNames, usableLabel, cleanSheetNumber, namingPrompt, namesFromRows,
} from './sheet-names.js';
import { readSheetNamesRecord, writeSheetNamesRecord, removeSheetNamesRecord } from './sheet-names-store.js';
import { fileIdentityKey, bytesSource, pageSizesCheck } from './sheet-names-identity.js';
import { sheetNamesStateOf, setSheetNamesState, onSheetNamesChanged } from './sheet-names-state.js';
import { ownPageLabels, pendingPageLabels, filePageLabels } from '../pdf/file-page-labels.js';

export { ownPageLabels, filePageLabels, filePageLabeler } from '../pdf/file-page-labels.js';

let onScreen = null; // tests decide; else the tablet layout

/** Whether lists on screen show the names of answer 2 (a tablet). */
export function sheetNamesOnScreen() {
  return onScreen === null ? isTabletLayout() : onScreen;
}
/** Tests: force answer 2 on or off (null: by the layout). */
export function setSheetNamesOnScreen(value) { onScreen = value; }

const fileNameOf = (doc) => doc?.fileName || String(doc?.filePath || '').split(/[\\/]/u).pop() || '';
const pendingLabels = pendingPageLabels;

// ── This device's record of the drawing ─────────────────────────────────────

// The bytes the drawing was opened from: its range source (a large set on a
// tablet) or the bytes held for it. Tests replace it.
let bytesOf = async (doc) => {
  const { getCachedPdfBytes } = await import('../pdf/loader.js');
  return getCachedPdfBytes(doc.filePath || `__memory__${doc.id}`) || null;
};
/** Tests: where a drawing's bytes come from (`async (doc) => Uint8Array|null`). */
export function setDocumentBytesSource(fn) { bytesOf = fn; }

async function identityOf(doc, bytes = null) {
  const range = doc?._rangeSource;
  let source = null;
  if (bytes) source = bytesSource(bytes);
  else if (range && typeof range.read === 'function' && range.length > 0) source = range;
  else {
    const held = await bytesOf(doc);
    if (held?.length) source = bytesSource(held);
  }
  if (!source) return null;
  try { return await fileIdentityKey(source); } catch { return null; }
}

const checkOf = (pdfDoc) => pageSizesCheck(pdfDoc, yieldToMain);

// Read once per opened drawing, from the file as it was opened: its key,
// and the record under it when the record fits the drawing. One that does
// not (another page count, other page sizes) is dropped, not used.
async function loadDevice(doc) {
  const pages = doc.pdfDoc?.numPages || 0;
  const key = await identityOf(doc);
  const device = { key, pages, names: null, dismissed: false, check: null };
  const record = key ? readSheetNamesRecord(key) : null;
  if (record) {
    let fits = record.pages === pages;
    if (fits && record.names) {
      device.check = await checkOf(doc.pdfDoc);
      fits = record.check === device.check;
    }
    if (fits) { device.names = record.names; device.dismissed = record.dismissed; } else removeSheetNamesRecord(key);
  }
  // Names applied while this was read stand.
  if (doc._sheetNamesDevice?.unsaved) { device.names = doc._sheetNamesDevice.names; device.unsaved = true; }
  doc._sheetNamesDevice = device;
  return doc._sheetNamesDevice;
}

/** The device's state for `doc`: `{ key, pages, names, dismissed, check }`. */
function deviceOf(doc) {
  if (!doc._sheetNamesLoad) doc._sheetNamesLoad = loadDevice(doc).catch(() => {
    doc._sheetNamesDevice = { key: null, pages: 0, names: null, dismissed: false, check: null };
    return doc._sheetNamesDevice;
  });
  return doc._sheetNamesLoad.then(() => doc._sheetNamesDevice);
}

// Write the drawing's record as its state says. Returns whether it is kept.
function persistDevice(doc) {
  const device = doc._sheetNamesDevice;
  if (!device?.key) return false;
  device.unsaved = false;
  // Names that do not fit the file as it was opened (pages were added or
  // removed since, not saved yet) are not written, and the record stays.
  if (device.names && !(device.names.numbers.length === device.pages && device.check)) return false;
  return writeSheetNamesRecord(device.key, { pages: device.pages, check: device.check,
    names: device.names, dismissed: device.dismissed });
}

/**
 * The editor saved `doc`: what this device remembers of it goes to the
 * saved file's key. `bytes`: the file as written (a whole-file save); a save
 * by range is read through the drawing's new range source. `saveAs`: the
 * file it was opened from still exists and keeps its record.
 */
export async function followSavedDocument(doc, { bytes = null, saveAs = false } = {}) {
  if (!doc?._sheetNamesLoad) return;
  const before = await deviceOf(doc);
  const key = await identityOf(doc, bytes);
  if (!key || key === before.key || !state.documents.includes(doc)) return;
  const pages = doc.pdfDoc?.numPages || 0;
  const names = before.names && before.names.numbers.length === pages ? before.names : null;
  const next = { key, pages, names, dismissed: before.dismissed, check: names ? await checkOf(doc.pdfDoc) : null };
  if (!saveAs && before.key) removeSheetNamesRecord(before.key);
  doc._sheetNamesDevice = next;
  doc._sheetNamesLoad = Promise.resolve(next);
  persistDevice(doc);
}

// ── What is shown ───────────────────────────────────────────────────────────

/**
 * The names of the pages of an open drawing as lists on screen show them:
 * `{ numbers, titles, kept, pending, file }`; `kept` is 'device' when they
 * are this device's, `pending` whether page labels wait for the next save,
 * `file` what the file (with what waits) gives by itself.
 */
export async function documentSheetNames(doc) {
  const pageCount = doc?.pdfDoc?.numPages || 0;
  const own = await ownPageLabels(doc?.pdfDoc);
  const pending = pendingLabels(doc);
  const file = namesFromDocument({
    pageCount, labels: pending || own, bookmarks: doc?.bookmarks || [], fileName: fileNameOf(doc),
  });
  let device = null;
  try { device = doc ? (await deviceOf(doc)).names : null; } catch { device = null; }
  if (device && device.numbers.length === pageCount && device.base === namesSignature(file)) {
    return { numbers: [...device.numbers], titles: [...device.titles], kept: 'device', pending: !!pending, file };
  }
  return { numbers: file.numbers, titles: file.titles, kept: null, pending: !!pending, file };
}

/**
 * The page labels a list on screen shows (answer 2 above), one string per
 * page, or null when no page has one. Off a tablet: the PDF's labels.
 */
export async function shownPageLabels(doc) {
  if (!doc?.pdfDoc) return null;
  if (!sheetNamesOnScreen()) return filePageLabels(doc);
  const own = await ownPageLabels(doc.pdfDoc);
  let names;
  try { names = await documentSheetNames(doc); } catch { return own; }
  // The operator's names stand as they are, an empty one too.
  if (names.kept === 'device' || names.pending) return names.numbers.some(Boolean) ? names.numbers : null;
  if (!names.numbers.some(Boolean)) return own;
  return names.numbers.map((number, i) => number || (typeof own?.[i] === 'string' ? own[i] : ''));
}

/** The sheet titles a list on screen shows, one per page ('' for none); [] off a tablet. */
export async function sheetTitlesOfDocument(doc) {
  if (!doc?.pdfDoc || !sheetNamesOnScreen()) return [];
  try { return (await documentSheetNames(doc)).titles; } catch { return []; }
}

/**
 * Keep `doc.pageLabels` (what the tablet's Markups pane groups its rows by
 * on screen) at the sheet numbers shown: one per page, or null when no page
 * has one.
 */
export async function syncDocumentPageLabels(doc) {
  if (!doc?.pdfDoc || !sheetNamesOnScreen() || !state.documents.includes(doc)) return;
  let numbers = [];
  try { numbers = (await documentSheetNames(doc)).numbers; } catch { return; }
  if (!state.documents.includes(doc)) return;
  const next = numbers.some(Boolean) ? numbers : null;
  if (JSON.stringify(doc.pageLabels ?? null) !== JSON.stringify(next)) doc.pageLabels = next;
}

/** Whether names can be kept in the PDF (not a PDF/A opened read-only). */
export function canKeepNamesInFile(doc) {
  return !!doc?.pdfDoc && !(doc.pdfaCompliance && !doc.pdfADismissed);
}

/** Whether to offer naming for `doc`: `{ offer, unnamed, pageCount }` (sheet-names.js namingPrompt). */
export async function namingOfferFor(doc) {
  const pageCount = doc?.pdfDoc?.numPages || 0;
  if (!pageCount) return { offer: false, unnamed: 0, pageCount };
  const names = await documentSheetNames(doc);
  const dismissed = !!(await deviceOf(doc)).dismissed;
  return { ...namingPrompt({ pageCount, names, dismissed }), pageCount };
}

/** "Not now" for this drawing, remembered on this device. Resolves to whether it was kept. */
export async function dismissNaming(doc) {
  try {
    const device = await deviceOf(doc);
    device.dismissed = true;
    return persistDevice(doc);
  } catch { return false; }
}

/**
 * Apply the review list to `doc`. `where`:
 *   'file'    page labels and bookmarks, written by the next save; one undo
 *             step, and the drawing counts as changed;
 *   'device'  kept on this device only; the drawing is not changed.
 * Resolves to `{ ok, where, undo }`: `undo()` takes this Apply back.
 * @param {object} doc
 * @param {Array<{page:number, number:string, title:string}>} rows
 */
export async function applySheetNames(doc, rows, { where = 'file' } = {}) {
  if (!doc?.pdfDoc || !state.documents.includes(doc)) return { ok: false };
  const pageCount = doc.pdfDoc.numPages;
  const names = namesFromRows(rows, pageCount);
  const own = await ownPageLabels(doc.pdfDoc);
  const current = await documentSheetNames(doc);
  if (!state.documents.includes(doc) || doc.pdfDoc.numPages !== pageCount) return { ok: false };
  const before = sheetNamesStateOf(doc);
  if (where === 'device') {
    const device = await deviceOf(doc);
    if (!device.key || device.pages !== pageCount) return { ok: false, where };
    if (!device.check) device.check = await checkOf(doc.pdfDoc);
    if (!state.documents.includes(doc)) return { ok: false };
    setSheetNamesState(doc, { device: { ...names, base: namesSignature(current.file) } });
    if (!persistDevice(doc)) {
      // The device's storage did not take them: nothing is claimed.
      setSheetNamesState(doc, { device: before.device });
      persistDevice(doc);
      return { ok: false, where };
    }
    return { ok: true, where, undo: async () => { if (state.documents.includes(doc)) setSheetNamesState(doc, { device: before.device }); return true; } };
  }
  if (!canKeepNamesInFile(doc)) return { ok: false, where };
  const labelsNow = pendingLabels(doc) || own || [];
  const usable = Array.from({ length: pageCount }, (_, i) => usableLabel(labelsNow[i], i + 1));
  // Undo puts back the labels the file had, said in full: a save in between
  // has written the new ones, and the next save must write these again.
  const oldState = { ...before, labelEdit: before.labelEdit || Array.from({ length: pageCount }, (_, i) => cleanSheetNumber(own?.[i])) };
  const newState = { labelEdit: names.numbers, bookmarks: bookmarksForNames(before.bookmarks, names, usable, pageCount), device: null };
  const { execute, undo, undoStackOf } = await import('../core/undo-manager.js');
  if (!state.documents.includes(doc)) return { ok: false };
  const command = { type: 'modifySheetNames', oldState, newState };
  setSheetNamesState(doc, newState);
  execute(command, doc);
  return {
    ok: true, where,
    undo: async () => {
      if (getActiveDocument() !== doc || undoStackOf(doc).at(-1)?.type !== 'modifySheetNames') return false;
      await undo();
      return true;
    },
  };
}

// After any change (Apply, undo, redo): the device's storage follows the
// drawing, and the lists on screen read the names again.
onSheetNamesChanged((doc) => {
  if (doc && state.documents.includes(doc)) {
    if (doc._sheetNamesDevice?.unsaved && doc._sheetNamesDevice.key) persistDevice(doc);
    void syncDocumentPageLabels(doc);
  }
  if (typeof document === 'undefined') return;
  import('../ui/panels/annotations-list.js').then((m) => m.forgetPageLabels?.(doc)).catch(() => {});
  import('../solid/stores/leftPanelStore.js').then(({ panelShown }) => {
    if (panelShown('bookmarks')) return import('../ui/panels/bookmarks.js').then((m) => m.updateBookmarksList());
    return null;
  }).catch(() => {});
});
