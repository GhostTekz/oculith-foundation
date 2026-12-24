// Unsaved markups kept on disk for after a crash.
//
// While a drawing has unsaved changes, its markups are written to the
// crash-recovery file in the app data directory (crash-recovery-runtime.js,
// every few seconds when something changed). When the page comes back after
// its web process ended, or the app starts after it stopped without closing
// its drawings, the drawings in that file are opened again and the user is
// offered their markups. A clean close or a save removes the entry.
//
// Kept per drawing: the markups of every page whose markups were read (the
// app reads them page by page), with the page count to check against when
// they come back, and the drawing's scales (each page's scale and
// calibration, doc.pageScales, and the document-wide one, doc.measureScale). Pages never read are left to the file.
//
// An entry can be written while the drawing is still being read: its named
// scale regions arrive after the first sheet's markups, and a markup can be
// drawn on a sheet whose own markups are not in the model yet. The entry
// therefore says what it had read (`regionsRead`, `readPages`). Putting it
// back replaces only that; for the rest the file's stays and the entry's is
// added to it. An entry without these fields (written by a version before
// them) keeps the file's regions. Page structure
// edits live in the drawing's working copy (page-manager.js), which is the
// path kept here; text edits, watermarks and other unsaved document changes
// are not recovered.
//
// Pure: documents and clocks are passed in (crash-recovery.test.mjs).

import { diskIdentityOf, isIdentity, seedDiskIdentity } from '../pdf/disk-identity.js';

export const RECOVERY_VERSION = 1;

// Markups are plain JSON data (annotations/factory.js cloneAnnotation).
const jsonCopy = (value) => JSON.parse(JSON.stringify(value));

const pageOf = (annotation) => Number(annotation?.page);
const isPage = (page) => Number.isInteger(page) && page > 0;

function readPages(doc) {
  const pages = new Set();
  const ready = doc?._annotationPagesReady;
  if (ready && typeof ready[Symbol.iterator] === 'function') {
    for (const page of ready) if (isPage(page)) pages.add(page);
  }
  for (const annotation of doc?.annotations || []) {
    const page = pageOf(annotation);
    if (isPage(page)) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

// The pages whose markups were in the model for certain (the loader's own
// mark), among `pages`.
function pagesReadWhole(doc, pages) {
  const ready = doc?._annotationPagesReady;
  if (!ready || typeof ready.has !== 'function') return [...pages];
  return pages.filter((page) => ready.has(page));
}

// Whether the file's named scale regions were in the model (loader.js
// expectFileReads; a document never loaded from a file holds its own).
const regionsWereRead = (doc) => doc?._eigenViewportsGelezen !== false;

const isRegion = (annotation) => annotation?.type === 'scaleRegion';

/** The recovery entry of one document, or null when it has nothing unsaved. */
export function recoveryEntry(doc, { clone = jsonCopy } = {}) {
  if (!doc?.modified || typeof doc.filePath !== 'string' || !doc.filePath) return null;
  const pages = readPages(doc);
  const kept = new Set(pages);
  const annotations = [];
  for (const annotation of doc.annotations || []) {
    if (!kept.has(pageOf(annotation))) continue;
    try { annotations.push(clone(annotation)); } catch { /* a markup that cannot be copied stays out */ }
  }
  return {
    filePath: doc.filePath,
    fileName: typeof doc.fileName === 'string' ? doc.fileName : '',
    saveTargetPath: typeof doc.saveTargetPath === 'string' ? doc.saveTargetPath : null,
    isUntitled: !!doc.isUntitled,
    numPages: Number(doc.pdfDoc?.numPages) || 0,
    currentPage: Number(doc.currentPage) || 1,
    pages,
    annotations,
    pageScales: plainOrNull(doc.pageScales, clone),
    measureScale: plainOrNull(doc.measureScale, clone),
    // What of the file was in the model when this was written.
    readPages: pagesReadWhole(doc, pages),
    regionsRead: regionsWereRead(doc),
    // What the file a save goes to held when it was last read or written
    // (pdf/disk-identity.js). After a crash the drawing is opened again as
    // the file is then; with this, a save still tells whether another
    // program changed the file while these markups were being made.
    diskIdentity: diskIdentityOf((typeof doc.saveTargetPath === 'string' && doc.saveTargetPath) || doc.filePath),
  };
}

function plainOrNull(value, clone) {
  if (value == null || typeof value !== 'object') return null;
  try { return clone(value); } catch { return null; }
}

/** What goes into the crash-recovery file for these documents. */
export function recoverySnapshot(documents, now = Date.now()) {
  const entries = [];
  for (const doc of documents || []) {
    const entry = recoveryEntry(doc);
    if (entry) entries.push(entry);
  }
  return { version: RECOVERY_VERSION, savedAt: now, documents: entries };
}

/**
 * Entries carried over from the file the app started with (kept for later,
 * or not to be offered or put back then): they stay in every snapshot until
 * they are answered. A drawing that is open and has new unsaved markups has
 * two entries, the new one first; a restore puts both back.
 */
export function withCarried(snapshot, carried = []) {
  if (!carried?.length) return snapshot;
  const kept = carried.filter(Boolean);
  return kept.length ? { ...snapshot, documents: [...snapshot.documents, ...kept] } : snapshot;
}

/** How long the markups of a drawing that cannot be found are kept. */
export const MISSING_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The entry of a drawing that is not where it was, or null once it has been
 * missing for MISSING_KEPT_MS. The check cannot tell a removed drawing from
 * one on a network drive or a stick that is not connected yet, so its
 * markups stay in the file and are offered when the drawing is back.
 */
export function missingEntry(entry, now = Date.now()) {
  const since = Number(entry?.missingSince) || now;
  return now - since < MISSING_KEPT_MS ? { ...entry, missingSince: since } : null;
}

/**
 * A cheap fingerprint of what the snapshot depends on: when it is unchanged,
 * the file on disk is still right. `historyLength(doc)` is the length of the
 * document's undo history.
 */
export function recoverySignature(documents, historyLength = () => 0) {
  return (documents || []).map((doc) => [
    doc?.filePath || '',
    doc?.modified ? 1 : 0,
    historyLength(doc),
    doc?.annotations?.length || 0,
    doc?._annotationPagesReady?.size || 0,
    regionsWereRead(doc) ? 1 : 0,
    scalesKey(doc),
  ].join('|')).join('\n');
}

function scalesKey(doc) {
  try { return JSON.stringify([doc?.pageScales ?? null, doc?.measureScale ?? null]); } catch { return ''; }
}

/** The snapshot in the crash-recovery file's text, checked; null when it holds nothing usable. */
export function parseRecovery(text) {
  if (typeof text !== 'string' || !text) return null;
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || data.version !== RECOVERY_VERSION || !Array.isArray(data.documents)) return null;
  const documents = data.documents.filter((entry) => entry
    && typeof entry.filePath === 'string' && entry.filePath
    && Array.isArray(entry.pages) && entry.pages.every(isPage)
    && Array.isArray(entry.annotations)
    && entry.annotations.every((annotation) => annotation && typeof annotation === 'object' && entry.pages.includes(pageOf(annotation))));
  if (documents.length === 0) return null;
  return { version: RECOVERY_VERSION, savedAt: Number(data.savedAt) || 0, documents };
}

/**
 * Put a recovered entry's markups back into its (re)opened document. Each
 * kept page is read from the file first (`ensurePage(page, doc)`), and the
 * rest of the file is waited for (`wholeFile(doc)`: its named regions come
 * after the first sheets). Then, per kept page:
 * - the entry had the page's markups read: they become the recovered ones;
 *   otherwise the recovered ones are added to the file's (same id: the
 *   recovered one);
 * - the entry had the file's regions read: the page's regions become the
 *   recovered ones; otherwise the file's stay and the recovered ones are
 *   added.
 * When the file was saved again after the entry was written (its identity is
 * another one), or `newerInDocument` says the document already holds later
 * markups, nothing is replaced: both are kept (addToNewer).
 * The document is marked as changed.
 * @returns {Promise<{restored: number, skipped?: string, rescaled?: boolean}>}
 *   `rescaled`: a page keeps another scale than the recovered markups were
 *   measured with, so their values have to be calculated again
 */
export async function applyRecoveredMarkups(doc, entry, { ensurePage, wholeFile = null, identityNow = null, newerInDocument = false }) {
  if (!doc || !entry) return { restored: 0, skipped: 'missing' };
  const numPages = Number(doc.pdfDoc?.numPages) || 0;
  if (entry.numPages && numPages && entry.numPages !== numPages) {
    return { restored: 0, skipped: 'page-count' };
  }
  const pages = new Set(entry.pages.filter((page) => !numPages || page <= numPages));
  for (const page of pages) await ensurePage(page, doc);
  if (wholeFile) { try { await wholeFile(doc); } catch { /* the reads failed: the file's stay in the file */ } }
  const recovered = entry.annotations.filter((annotation) => pages.has(pageOf(annotation)));
  // The drawing's own later entry is in place already, with what it says of the file.
  if (newerInDocument) {
    const rescaled = addToNewer(doc, entry, recovered, { tieToDocument: true });
    doc.modified = true;
    doc.savedUndoStackLength = -1;
    return { restored: recovered.length, ...(rescaled ? { rescaled } : {}) };
  }
  let rescaled = false;
  if (await savedSince(doc, entry, identityNow)) rescaled = addToNewer(doc, entry, recovered, { tieToDocument: false });
  else putInPlace(doc, entry, recovered, pages);
  if (entry.saveTargetPath && entry.saveTargetPath !== doc.filePath) {
    doc.saveTargetPath = entry.saveTargetPath;
    doc._renderTemp = true;
  }
  if (entry.isUntitled && !entry.saveTargetPath) doc.isUntitled = true;
  // The markups were made on the file as the entry knew it, not on the file
  // as it was opened again just now: a save is checked against the former,
  // so a file another program changed in between is not written over.
  // (An entry without it, from an earlier version or of a file the editor
  // had not read whole, leaves the reopened file's own identity in place.)
  const seeded = seedDiskIdentity(doc.saveTargetPath || doc.filePath, entry.diskIdentity);
  // Without it, a drawing on a working copy has none at all: the copy was
  // opened again, the file a save writes never read. That file is known from
  // now (`identityNow(path)`, read as it is at the restore), so a save is
  // still checked against it and does not write over a change another
  // program makes from here on. Unreadable: as before, nothing is known.
  const target = doc.saveTargetPath;
  if (!seeded && target && target !== doc.filePath && !diskIdentityOf(target) && identityNow) {
    try { seedDiskIdentity(target, await identityNow(target)); } catch { /* not readable now */ }
  }
  doc.modified = true;
  doc.savedUndoStackLength = -1;
  return { restored: recovered.length, ...(rescaled ? { rescaled } : {}) };
}

// The entry's markups and scales take the place of what its pages held.
function putInPlace(doc, entry, recovered, pages) {
  // An entry from before these fields: its pages count as read, as they
  // always did; its regions do not (the fault this guards against cannot be
  // told from a region the user removed).
  const hadPage = Array.isArray(entry.readPages) ? new Set(entry.readPages) : null;
  const hadRegions = entry.regionsRead === true;
  const recoveredIds = new Set(recovered.map((annotation) => annotation?.id).filter((id) => id != null));
  const stays = (annotation) => {
    const page = pageOf(annotation);
    if (!pages.has(page)) return true;
    const replaced = isRegion(annotation) ? hadRegions : (!hadPage || hadPage.has(page));
    return !replaced && !recoveredIds.has(annotation?.id);
  };
  doc.annotations = [...(doc.annotations || []).filter(stays), ...recovered];
  // The scales as they were (a snapshot from before scales were kept has
  // none). Written before the file was read whole: the scales the read put
  // on other pages since stay.
  if (entry.pageScales && typeof entry.pageScales === 'object') {
    doc.pageScales = hadRegions ? entry.pageScales : { ...(doc.pageScales || {}), ...entry.pageScales };
  }
  if (entry.measureScale && typeof entry.measureScale === 'object') doc.measureScale = entry.measureScale;
}

// Whether the drawing's file holds something else than when the entry was
// written: it was saved since, here or by another program. A working copy
// (page edits) is not that file, and an entry without an identity tells nothing.
async function savedSince(doc, entry, identityNow) {
  if (!isIdentity(entry.diskIdentity)) return false;
  if (entry.saveTargetPath && entry.saveTargetPath !== doc.filePath) return false;
  let now = diskIdentityOf(doc.filePath);
  if (!now && identityNow) { try { now = await identityNow(doc.filePath); } catch { /* not readable now */ } }
  if (!isIdentity(now)) return false;
  return ['length', 'head', 'tail', 'probe'].some((part) => now[part] !== entry.diskIdentity[part]);
}

const timeOf = (value) => Date.parse(value ?? '') || 0;
const PLACE = ['type', 'x', 'y', 'width', 'height', 'startX', 'startY', 'endX', 'endY', 'points', 'path', 'text'];
// What a markup is and where, for one the file gives no lasting id.
const placeOf = (annotation) => JSON.stringify([pageOf(annotation), ...PLACE.map((key) => annotation?.[key] ?? null)],
  (_, value) => (typeof value === 'number' ? Math.round(value * 100) / 100 : value));

/**
 * Add an entry's markups to a document that holds later ones: none of the
 * document's is taken out. Of a markup both have, the one changed last stays
 * (the recovered one when that cannot be told, or the document's with
 * `tieToDocument`). A page's scale stays the document's, unless the entry's
 * was calibrated later.
 * @returns {boolean} whether a page's scale is not the recovered markups' own
 */
function addToNewer(doc, entry, recovered, { tieToDocument }) {
  const mine = (doc.annotations || []);
  const byId = new Map(mine.filter((a) => a?.id != null).map((a) => [a.id, a]));
  const byPlace = new Map(mine.map((a) => [placeOf(a), a]));
  const out = new Set();
  const added = [];
  for (const annotation of recovered) {
    const same = byId.get(annotation?.id) || byPlace.get(placeOf(annotation));
    if (!same) { added.push(annotation); continue; }
    const later = timeOf(same.modifiedAt) - timeOf(annotation.modifiedAt);
    if (later > 0 || (later === 0 && tieToDocument)) continue;
    out.add(same);
    added.push(annotation);
  }
  doc.annotations = [...mine.filter((a) => !out.has(a)), ...added];

  let rescaled = false;
  const same = (a, b) => a?.pixelsPerUnit === b?.pixelsPerUnit && a?.unit === b?.unit;
  const scales = { ...(doc.pageScales || {}) };
  for (const [page, scale] of Object.entries(entry.pageScales || {})) {
    if (!(page in scales)) { scales[page] = scale; rescaled = true; continue; }
    if (same(scales[page], scale)) continue;
    rescaled = true;
    if (timeOf(scale?.calibration?.at) > timeOf(scales[page]?.calibration?.at)) scales[page] = scale;
  }
  if (entry.pageScales) doc.pageScales = scales;
  if (entry.measureScale && !same(doc.measureScale, entry.measureScale)) {
    rescaled = true;
    if (!doc.measureScale) doc.measureScale = entry.measureScale;
  }
  return rescaled;
}
