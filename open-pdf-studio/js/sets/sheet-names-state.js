// The sheet names an open drawing carries besides its file, and the signal
// that says they changed. Small and free of app imports: the undo history
// (core/undo-manager.js) restores this state, sheet-names-app.js makes it.
//
//   doc.pageLabelEdit      the page labels to write with the next save: one
//                          string per page ('' for none), or null when the
//                          file's own labels stand. The saver writes them
//                          (saver.js); until then they already are the
//                          PDF's labels for all that asks (pdf/file-page-labels.js).
//   doc.bookmarks          the bookmarks, which hold number and title of
//                          each named sheet (sheet-names.js bookmarksForNames)
//   doc._sheetNamesDevice  what this device keeps for the drawing
//                          (sheet-names-app.js): { key, pages, check,
//                          dismissed, names: { numbers, titles, base } | null }

import { createSignal } from 'solid-js';

const [revision, setRevision] = createSignal(0);
/** Changes whenever the sheet names of any open drawing change. */
export const sheetNamesRevision = revision;

const listeners = new Set();
/** Calls `fn(doc)` after the sheet names of `doc` changed. Returns the way to stop. */
export function onSheetNamesChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Say that the sheet names of `doc` changed. */
export function bumpSheetNames(doc = null) {
  setRevision((v) => v + 1);
  for (const fn of [...listeners]) { try { fn(doc); } catch (e) { console.warn('[sheet names]', e?.message ?? e); } }
}

const copy = (value) => (value == null ? null : JSON.parse(JSON.stringify(value)));

/** The state of `doc` as an undo step keeps it. */
export function sheetNamesStateOf(doc) {
  return {
    labelEdit: Array.isArray(doc?.pageLabelEdit) ? copy(doc.pageLabelEdit) : null,
    bookmarks: copy(doc?.bookmarks || []),
    device: copy(doc?._sheetNamesDevice?.names || null),
  };
}

/**
 * Put `doc` in a state of sheetNamesStateOf (Apply, undo and redo).
 * `part.device` alone changes only the names kept on this device.
 */
export function setSheetNamesState(doc, part) {
  if (!doc || !part) return;
  if ('labelEdit' in part) doc.pageLabelEdit = part.labelEdit ? copy(part.labelEdit) : null;
  if ('bookmarks' in part) doc.bookmarks = copy(part.bookmarks) || [];
  if ('device' in part) {
    const held = doc._sheetNamesDevice;
    doc._sheetNamesDevice = { key: held?.key ?? null, pages: held?.pages ?? 0, check: held?.check ?? null,
      dismissed: !!held?.dismissed, names: copy(part.device), unsaved: true };
  }
  bumpSheetNames(doc);
}
