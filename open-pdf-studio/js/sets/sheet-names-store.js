// What this device remembers about the sheet names of a drawing, outside
// the PDF: the names themselves when they are not kept in the file (it may
// not be changed, or the operator chose not to), and the answer "Not now"
// to the offer to name the sheets.
//
// A record is kept under the key of the file's bytes
// (sheet-names-identity.js fileIdentityKey), with the page count and, with
// names, the signature of the page sizes they were applied to. The reader
// (sheet-names-app.js) drops a record whose page count or page sizes do not
// fit the drawing instead of using it, and gives the names back only while
// the names the file has of its own are the ones they were applied over
// (`base`, sheet-names.js namesSignature). A record is never found by a
// file's name or path.
//
// Kept in localStorage like the remembered layer views (layer-view-memory.js).

export const SHEET_NAMES_STORAGE_KEY = 'oculith.sheetNames.v2';
/** Drawings remembered at most; the least recently used go first. */
export const SHEET_NAMES_LIMIT = 200;
/** Stored text at most (characters); the least recently used names go first. */
export const SHEET_NAMES_MAX_CHARS = 1_500_000;

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

let storage = defaultStorage();
let clock = () => Date.now();

/** Tests replace the storage (any object with getItem/setItem) and the clock. */
export function setSheetNamesStorage(next, now = null) {
  storage = next;
  if (now) clock = now;
}

function readAll() {
  try {
    const raw = storage?.getItem(SHEET_NAMES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(all) {
  const entries = Object.entries(all).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, SHEET_NAMES_LIMIT);
  let text = JSON.stringify(Object.fromEntries(entries));
  // Too much: the oldest names go (their "Not now" stays).
  for (let i = entries.length - 1; i >= 0 && text.length > SHEET_NAMES_MAX_CHARS; i--) {
    if (!entries[i][1]?.names) continue;
    const { names: _names, check: _check, ...rest } = entries[i][1];
    entries[i] = [entries[i][0], rest];
    text = JSON.stringify(Object.fromEntries(entries));
  }
  if (!storage) return false;
  try {
    storage.setItem(SHEET_NAMES_STORAGE_KEY, text);
    return true;
  } catch {
    return false; // full or blocked storage
  }
}

const validNames = (names, pages) => !!names && Array.isArray(names.numbers) && Array.isArray(names.titles)
  && names.numbers.length === pages && names.titles.length === pages
  && [...names.numbers, ...names.titles].every((v) => typeof v === 'string');

/**
 * The record kept under `key`, as stored:
 * `{ pages, check, dismissed, names }` (`names`: `{ numbers, titles, base }`
 * or null; `check`: the page sizes signature the names were applied to), or
 * null. Names that are not one text per page of `pages` are no names.
 */
export function readSheetNamesRecord(key) {
  if (!key) return null;
  const record = readAll()[key];
  if (!record || typeof record !== 'object') return null;
  const pages = Number(record.pages) || 0;
  const names = validNames(record.names, pages)
    ? { numbers: [...record.names.numbers], titles: [...record.names.titles], base: String(record.names.base || '') } : null;
  return { pages, check: names && typeof record.check === 'string' ? record.check : null, dismissed: record.dismissed === true, names };
}

/**
 * Keep a record under `key`: `{ pages, check, names, dismissed }`. A record
 * with neither names nor "Not now" is removed. Returns whether the storage
 * took it; names that do not fit `pages`, or come without `check`, are refused.
 */
export function writeSheetNamesRecord(key, { pages, check = null, names = null, dismissed = false } = {}) {
  if (!key || !(Number(pages) > 0)) return false;
  if (names && (!validNames(names, pages) || typeof check !== 'string' || !check)) return false;
  const all = readAll();
  if (!names && !dismissed) {
    if (!(key in all)) return !!storage;
    delete all[key];
    return writeAll(all);
  }
  all[key] = { pages, at: clock(), ...(dismissed ? { dismissed: true } : {}),
    ...(names ? { check, names: { numbers: [...names.numbers], titles: [...names.titles], base: String(names.base || '') } } : {}) };
  return writeAll(all);
}

/** Forget the record under `key`. */
export function removeSheetNamesRecord(key) {
  if (!key) return false;
  const all = readAll();
  if (!(key in all)) return false;
  delete all[key];
  return writeAll(all);
}
