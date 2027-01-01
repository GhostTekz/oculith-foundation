// The company's own code tables (annotations/code-tables.js) kept on this
// computer: in the preferences, read at start, and loaded, saved as a blank
// file or removed from the Code tables dialog. Nothing is sent anywhere.
// Each set of tables has its own file and edition. An add-on can supply the
// company's (supplyCodeTables): the sets it has are used before the person's
// own, which stay underneath. Made-up test tables go before both, until they
// are taken away or the program closes; they are never kept.
import { createSignal } from 'solid-js';
import { state } from '../../core/state.js';
import { savePreferences } from '../../core/preferences.js';
import { documentName, isContentUri, isTauri, openFileDialog, readBinaryFile, saveFileDialog, writeBinaryFile } from '../../core/platform.js';
import { MAX_PACK_BYTES, blankPack, parsePack, readStored, registerTableSet, setCodeTables, setsIn, splitPack } from '../../annotations/code-tables.js';

const [revision, setRevision] = createSignal(0);
/** Changes whenever other code tables are in use: read it where a figure depends on them. */
export const codeTablesRevision = revision;

let own = {};
let supplied = null;
let trial = {};
let restored;
let isRestored = false;
/** Settles once the preferences are read: before that, nothing kept can be read or changed. */
const ready = new Promise((resolve) => { restored = resolve; });
const refresh = () => {
  setCodeTables([...Object.values(own), supplied, ...Object.values(trial)]);
  setRevision((n) => n + 1);
};

/** Where the tables of a set in use come from: 'test', 'company', 'own' or ''. */
export function tablesSource(set = 'code') {
  revision();
  if (trial[set]) return 'test';
  if (supplied && setsIn(supplied.pack).includes(set)) return 'company';
  return own[set] ? 'own' : '';
}
/** Whether the code tables in use are the ones an add-on supplied. */
export const codeTablesSupplied = () => tablesSource() === 'company';
/** Whether made-up tables are in use. */
export const testTablesInUse = () => (revision(), Object.keys(trial).length > 0);

/** The files kept in the preferences by set: the code's in `codeTables`, the others' in `tableSets`. */
const keptFiles = () => ({ ...state.preferences.tableSets, code: state.preferences.codeTables });

/** Use the tables kept in the preferences (once, after they are loaded). Damaged ones are not used. */
export function restoreCodeTables() {
  own = {};
  for (const [set, kept] of Object.entries(keptFiles())) {
    const entry = readStored(kept);
    if (kept && !entry) console.warn('[code tables] the stored tables could not be read and are not used:', set);
    if (entry && setsIn(entry.pack).includes(set)) own[set] = entry;
  }
  isRestored = true;
  refresh();
  restored();
}

/** Add a set of tables an add-on uses (registerTableSet), and use a file kept for it. */
export function addTableSet(...spec) {
  registerTableSet(...spec);
  if (isRestored) restoreCodeTables();
}

/** The tables kept from an earlier start that were supplied for `holder`: { pack, loadedAt, id }, or null. */
export async function keptSuppliedTables(holder) {
  await ready;
  const kept = state.preferences.suppliedCodeTables;
  const entry = holder && kept?.holder === holder ? readStored(kept) : null;
  return entry && { ...entry, id: kept.id };
}

/**
 * Use tables an add-on supplies, { holder, id, loadedAt, pack } with a checked
 * pack, and keep them for `holder`; null takes them away and brings back the
 * person's own.
 */
export async function supplyCodeTables(entry) {
  await ready;
  const kept = state.preferences.suppliedCodeTables ?? null;
  if (kept?.holder !== entry?.holder || kept?.id !== entry?.id) {
    state.preferences.suppliedCodeTables = entry;
    savePreferences();
  } else if (!!supplied === !!entry) return;
  supplied = entry && { pack: entry.pack, loadedAt: entry.loadedAt, ...(entry.by ? { by: entry.by } : {}), ...(entry.sets ? { sets: entry.sets } : {}) };
  refresh();
}

/** Ask for a file and check it: { name, pack }, { name, errors }, or null when cancelled. */
export async function pickCodeTables() {
  const picked = await openFileDialog(['json'], { maxBytes: MAX_PACK_BYTES });
  const path = Array.isArray(picked) ? picked[0] : picked;
  return path ? readCodeTables(path) : null;
}

/** Check the file at `path`. A file picked on a tablet has no size to ask for first: it is checked once read. */
export async function readCodeTables(path) {
  const name = documentName(path);
  const large = { name, errors: [`The file is larger than ${MAX_PACK_BYTES / 1024 / 1024} MB.`] };
  if (isTauri() && !isContentUri(path) && window.__TAURI__?.fs?.stat && Number((await window.__TAURI__.fs.stat(path)).size) > MAX_PACK_BYTES) return large;
  const bytes = await readBinaryFile(path);
  if (!bytes) return { name, errors: ['The file could not be read.'] };
  if (bytes.length > MAX_PACK_BYTES) return large;
  const r = parsePack(new TextDecoder().decode(bytes));
  return r.ok ? { name, pack: r.pack, skipped: r.skipped } : { name, errors: r.errors };
}

function keep(set, entry) {
  if (set === 'code') state.preferences.codeTables = entry;
  else {
    const { [set]: _old, ...rest } = state.preferences.tableSets || {};
    state.preferences.tableSets = entry ? { ...rest, [set]: entry } : rest;
  }
  if (entry) own[set] = entry; else delete own[set];
}

/**
 * Use `pack` (checked) and keep it: it takes the place of the person's file for
 * each set it has. The person has confirmed the company may use the values.
 * Made-up tables are only used until they are taken away or the program closes.
 */
export function loadCodeTables(pack) {
  const now = new Date().toISOString();
  const by = state.preferences.authorName || '';
  for (const [set, part] of Object.entries(splitPack(pack))) {
    const entry = { pack: part, loadedAt: now, ...(by ? { by } : {}) };
    if (pack.test_data) trial[set] = entry;
    else {
      delete trial[set];
      keep(set, { ...entry, confirmedAt: now });
    }
  }
  if (!pack.test_data) savePreferences();
  refresh();
}

/** Take the made-up tables away; the ones from before are used again. */
export function removeTestTables() {
  trial = {};
  refresh();
}

export function removeCodeTables(set = 'code') {
  keep(set, null);
  savePreferences();
  refresh();
}

/** Save the blank file to fill in; false when cancelled. */
export async function saveBlankCodeTables() {
  const path = await saveFileDialog('code-tables.json', [{ name: 'Code tables', extensions: ['json'] }]);
  if (!path) return false;
  await writeBinaryFile(path, new TextEncoder().encode(`${JSON.stringify(blankPack(), null, 1)}\n`));
  return true;
}
