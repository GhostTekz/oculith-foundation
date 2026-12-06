// State of the tablet sheet index (components/tablet/TabletSheetIndex.jsx)
// that the bottom bar's sheet chip, the Markups pane and the Android Back
// order share with it:
//
// - whether the index is open, and pinned (kept open beside the drawing on a
//   window 840 dp and wider);
// - the sheet names of a drawing, from the one lookup every name shown comes
//   from (sets/sheet-name.js sheetNamerForDocument: the names a tablet
//   shows, sets/sheet-names-app.js), read once per PDF and again when the
//   drawing set or the drawing's sheet names change (sheetNamesRevision).
//   These are names for the screen: nothing that is written or exported
//   reads them from here. Nothing here reads a page's content;
// - the recents of each drawing: the sheets jumped to or from
//   (core/jump-history.js), kept for the session and, for a PDF that has a
//   fingerprint, in this tablet's storage. Nothing is written to the PDF.

import { createSignal, untrack } from 'solid-js';
import { state } from '../../core/state.js';
import { sheetRegister } from './sheetRegisterStore.js';
import { sheetNamerForDocument } from '../../sets/sheet-name.js';
import { sheetNamesRevision } from '../../sets/sheet-names-state.js';
import { onJump } from '../../core/jump-history.js';
import { addRecent, indexRows, parseRecents, recentName } from '../../sets/sheet-index.js';

const PIN_KEY = 'ocudraw.sheetIndex.pinned';
const RECENTS_KEY = 'ocudraw.sheetRecents.v1';
/** Drawings whose recents are kept in storage (the oldest go first). */
const RECENT_DRAWINGS = 40;

const readStored = (key, fallback) => {
  try { const v = JSON.parse(globalThis.localStorage?.getItem(key) ?? 'null'); return v ?? fallback; } catch { return fallback; }
};
const writeStored = (key, value) => {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* no storage */ }
};

// ── Open and pinned ─────────────────────────────────────────────────────────

const [open, setOpen] = createSignal(false);
const [pinned, setPinnedSignal] = createSignal(readStored(PIN_KEY, false) === true);

/** Whether the sheet index is open (the sheet chip's pressed state). */
export const sheetIndexOpen = open;
/** Whether it stays open beside the drawing after a sheet is chosen. */
export const sheetIndexPinned = pinned;

export function toggleSheetIndex(force) {
  setOpen(typeof force === 'boolean' ? force : !open());
}

export function setSheetIndexPinned(on) {
  setPinnedSignal(!!on);
  writeStored(PIN_KEY, !!on);
}

// ── Sheet names ─────────────────────────────────────────────────────────────

const names = new WeakMap();
const [namesRev, setNamesRev] = createSignal(0);
let epoch = 0;

/**
 * The sheet namer of `doc` (sets/sheet-name.js; `namer.parts(page)` gives
 * { number, title }), or null until its page labels are read. Reactive: it
 * follows the drawing set, a reload of the PDF (new page labels) and the
 * drawing's sheet names (named from the title block, applied, undone).
 */
export function sheetNamerOf(doc) {
  namesRev();
  const shown = sheetNamesRevision();
  const pdfDoc = doc?.pdfDoc;
  if (!pdfDoc) return null;
  const register = sheetRegister();
  const filePath = doc.filePath || '';
  let entry = names.get(pdfDoc);
  if (!entry || entry.register !== register || entry.filePath !== filePath || entry.epoch !== epoch || entry.shown !== shown) {
    entry = { register, filePath, epoch, shown, namer: entry?.namer || null };
    names.set(pdfDoc, entry);
    const mine = entry;
    sheetNamerForDocument(doc).then((namer) => {
      if (names.get(pdfDoc) !== mine) return;
      mine.namer = namer;
      setNamesRev((v) => v + 1);
    }).catch(() => { /* the pages keep "Page N" */ });
  }
  return entry.namer;
}

/** Read every drawing's sheet names again (the names changed without a reload of the PDF). */
export function refreshSheetNames() {
  epoch++;
  setNamesRev((v) => v + 1);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('ocudraw:sheet-names-changed', refreshSheetNames);
}

// ── Recents ─────────────────────────────────────────────────────────────────

const session = new Map();
const [recentsRev, setRecentsRev] = createSignal(0);

/** What a drawing's recents are kept under: its PDF fingerprint and page count, else this session's document. */
function recentsKey(doc) {
  const pdfDoc = doc?.pdfDoc;
  if (!pdfDoc) return null;
  const print = Array.isArray(pdfDoc.fingerprints) ? pdfDoc.fingerprints[0] : null;
  return print ? `pdf:${print}:${pdfDoc.numPages || 0}` : `doc:${doc.id}`;
}

/** The recents of `doc`, newest first: [{ page, name }] (reactive). */
export function recentsOf(doc) {
  recentsRev();
  const key = recentsKey(doc);
  if (!key) return [];
  if (!session.has(key)) session.set(key, key.startsWith('pdf:') ? parseRecents(readStored(RECENTS_KEY, {})?.[key]) : []);
  return session.get(key);
}

function keepRecents(key, list) {
  session.set(key, list);
  setRecentsRev((v) => v + 1);
  if (!key.startsWith('pdf:')) return;
  const all = readStored(RECENTS_KEY, {});
  const stored = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  delete stored[key];
  stored[key] = list;
  const keys = Object.keys(stored);
  for (const old of keys.slice(0, Math.max(0, keys.length - RECENT_DRAWINGS))) delete stored[old];
  writeStored(RECENTS_KEY, stored);
}

async function noteRecent(docId, pages) {
  const doc = (state.documents || []).find((d) => d && d.id === docId);
  const key = recentsKey(doc);
  if (!key) return;
  let namer = untrack(() => sheetNamerOf(doc));
  if (!namer) { try { namer = await sheetNamerForDocument(doc); } catch { namer = null; } }
  const rows = indexRows(doc.pdfDoc?.numPages || 0, namer?.parts);
  let list = untrack(() => recentsOf(doc));
  for (const page of pages) {
    if (rows[page - 1]) list = addRecent(list, page, recentName(rows[page - 1]));
  }
  keepRecents(key, list);
}

// Every jump puts the sheet it left and the sheet it reached among the
// recents of their drawings (the reached one first).
onJump((from, to) => {
  if (from.doc === to.doc) noteRecent(to.doc, [from.page, to.page]);
  else { noteRecent(from.doc, [from.page]); noteRecent(to.doc, [to.page]); }
});
