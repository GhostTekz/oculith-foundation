// Set folders on a tablet: a folder of drawings chosen once through the
// system folder picker (a persisted tree URI, FieldPlugin folder*). Its PDFs
// open by their document URIs; Go to Sheet and links between drawings
// (/GoToR) find files in it by name. The listing is cached for the session
// and refreshed on demand. Desktop folders keep their paths (places.js).

import { isContentUri, rememberDocumentName } from '../core/document-name.js';

const STORE_KEY = 'oculithDraw.setFolders.v1';
const listings = new Map(); // tree -> { at, files }
const LISTING_MAX_AGE_MS = 5 * 60_000;

const field = () => import('../mobile/field-bridge.js');

/** Saved set folders: [{ tree, name }]. */
export function setFolders() {
  try {
    const list = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) || '[]');
    return Array.isArray(list) ? list.filter((f) => f && isContentUri(f.tree)) : [];
  } catch {
    return [];
  }
}

function saveFolders(list) {
  try { globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* no storage */ }
}

/**
 * The saved set folders with every folder Android still grants this app
 * (its persisted tree grants) added back: the list in the page's storage can
 * be lost (the app stopped before it was written), the system's grant is
 * not. Pure, for tests. Returns { folders, added }.
 */
export function mergeKnownFolders(saved, known) {
  const folders = (saved || []).filter((f) => f && isContentUri(f.tree));
  const have = new Set(folders.map((f) => f.tree));
  const added = [];
  for (const k of known || []) {
    if (!k || !isContentUri(k.tree) || have.has(k.tree)) continue;
    const entry = { tree: k.tree, name: k.name || 'Folder' };
    folders.push(entry);
    added.push(entry);
    have.add(k.tree);
  }
  return { folders, added };
}

/**
 * Start of a tablet session: the set folders and the Open panel's places
 * again include every folder Android still grants. Returns the folders added.
 */
export async function restoreSetFolders() {
  const { fieldOp, fieldAvailable } = await field();
  if (!fieldAvailable()) return [];
  const res = await fieldOp('folderKnown', {}).catch(() => null);
  const { folders, added } = mergeKnownFolders(setFolders(), res?.trees || []);
  if (added.length) saveFolders(folders);
  const { getSavedPlaces, addPlace } = await import('../stores/places.js');
  const places = new Set(getSavedPlaces().map((p) => p.path));
  for (const f of folders) {
    if (f.name) rememberDocumentName(f.tree, f.name);
    if (!places.has(f.tree)) addPlace(f.tree, f.name);
  }
  return added;
}

/** The system folder picker; the chosen folder is kept. Returns its tree URI or null. */
export async function pickSetFolder() {
  const { fieldOp, fieldAvailable } = await field();
  if (!fieldAvailable()) return null;
  const res = await fieldOp('folderPick', {});
  if (!res?.tree) return null;
  const list = setFolders().filter((f) => f.tree !== res.tree);
  saveFolders([...list, { tree: res.tree, name: res.name || 'Folder' }]);
  if (res.name) rememberDocumentName(res.tree, res.name);
  return res.tree;
}

/** Forget a set folder and give its grant back. */
export async function removeSetFolder(tree) {
  saveFolders(setFolders().filter((f) => f.tree !== tree));
  listings.delete(tree);
  const { fieldOp, fieldAvailable } = await field();
  if (fieldAvailable()) await fieldOp('folderRelease', { tree }).catch(() => {});
}

/** The PDFs of a set folder: [{ uri, name, path, size, modified }] (cached a few minutes). */
export async function listSetFolder(tree, { refresh = false } = {}) {
  const cached = listings.get(tree);
  if (!refresh && cached && Date.now() - cached.at < LISTING_MAX_AGE_MS) return cached.files;
  const { fieldOp } = await field();
  const res = await fieldOp('folderList', { tree, depth: 3 });
  const files = Array.isArray(res?.files) ? res.files.filter((f) => f && isContentUri(f.uri)) : [];
  for (const f of files) if (f.name) rememberDocumentName(f.uri, f.name);
  if (res?.name) rememberDocumentName(tree, res.name);
  listings.set(tree, { at: Date.now(), files });
  return files;
}

const norm = (s) => String(s || '').replaceAll('\\', '/').toLocaleLowerCase();
const base = (s) => norm(s).split('/').pop();

/**
 * A file in the set folders for a name a link or a sheet search gives
 * ("E-201.pdf", "../Electrical/E-201.pdf"): the same relative path first,
 * then the same file name. Pure on listings (tested).
 */
export function findInListings(listingsList, name) {
  const want = norm(name).replace(/^(\.\.?\/)+/u, '');
  const wantBase = base(want);
  if (!wantBase) return null;
  let byName = null;
  for (const files of listingsList) {
    for (const f of files) {
      if (norm(f.path) === want || norm(f.path).endsWith(`/${want}`)) return f;
      if (!byName && base(f.name) === wantBase) byName = f;
    }
  }
  return byName;
}

/** Look a file up in every saved set folder (listing them if needed). */
export async function findInSetFolders(name) {
  const lists = [];
  for (const f of setFolders()) {
    try { lists.push(await listSetFolder(f.tree)); } catch { /* grant gone: skip */ }
  }
  return findInListings(lists, name);
}

/** Every PDF of every set folder (for Go to Sheet). */
export async function allSetFolderFiles() {
  const out = [];
  for (const f of setFolders()) {
    try { out.push(...(await listSetFolder(f.tree)).map((x) => ({ ...x, folder: f.name }))); } catch { /* skip */ }
  }
  return out;
}

/** A new empty file in a set folder (exports next to the drawings): its URI. */
export async function createInSetFolder(tree, name, mime) {
  const { fieldOp } = await field();
  const res = await fieldOp('folderCreate', { tree, name, mime });
  if (res?.uri) rememberDocumentName(res.uri, name);
  listings.delete(tree);
  return res?.uri || null;
}
