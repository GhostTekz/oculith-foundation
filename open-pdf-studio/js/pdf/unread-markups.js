// Sheets whose markups could not be read into the model.
//
// A markup's styling, its measured value and unit, its layer and the
// editor's own fields come from the pdf-lib read of its page. When that
// read is not there (the whole-file read failed, the page's read failed, a
// set too large for a tablet to parse), the loader keeps the sheet out of
// the model instead of filling it with markups that lack their data: a save
// would write them back that way. The sheet is then not ready
// (doc._annotationPagesReady), so the file stays the truth for it, and it is
// noted here with the cause, for the notice on the sheet and for the save
// that has to refuse a markup added there.
//
// doc._unreadMarkupSheets: { [page]: cause }, written through the store so
// the notice follows it.

import { $RAW } from 'solid-js/store';
import { state } from '../core/state.js';

/** The file could not be read, or this sheet's data could not. */
export const UNREAD_FAILED = 'unreadable';
/** A set over the tablet's limit for a whole-file read (loader.js TABLET_WHOLE_PARSE_MAX_BYTES). */
export const UNREAD_TOO_LARGE = 'too-large';

const raw = (doc) => doc?.[$RAW] || doc;

// The store's view of `doc`: a page read may hold the document itself.
function held(doc) {
  const key = raw(doc);
  return (state.documents || []).find((d) => raw(d) === key) || doc;
}

/** Note that the markups of `page` were left in the file. */
export function noteUnreadSheet(doc, page, cause = UNREAD_FAILED) {
  if (!doc || !Number.isInteger(page)) return;
  const d = held(doc);
  if (d._unreadMarkupSheets?.[page] === cause) return;
  d._unreadMarkupSheets = { ...(d._unreadMarkupSheets || {}), [page]: cause };
}

/** The markups of `page` are in the model after all. */
export function forgetUnreadSheet(doc, page) {
  const d = held(doc);
  if (!d?._unreadMarkupSheets || !(page in d._unreadMarkupSheets)) return;
  const rest = { ...d._unreadMarkupSheets };
  delete rest[page];
  d._unreadMarkupSheets = rest;
}

/** A reset: another file, new pages. */
export function forgetUnreadSheets(doc) {
  const d = held(doc);
  if (d?._unreadMarkupSheets && Object.keys(d._unreadMarkupSheets).length) d._unreadMarkupSheets = {};
}

/** Why the markups of `page` are not in the model, or null when they are (or were never asked for). */
export function unreadSheetCause(doc, page) {
  return doc?._unreadMarkupSheets?.[page] || null;
}

/** The sheets left in the file: [{ page, cause }], by page. */
export function unreadMarkupSheets(doc) {
  return Object.entries(doc?._unreadMarkupSheets || {})
    .map(([page, cause]) => ({ page: Number(page), cause }))
    .sort((a, b) => a.page - b.page);
}
