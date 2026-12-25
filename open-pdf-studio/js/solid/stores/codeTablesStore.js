// The company's own code tables (annotations/code-tables.js) kept on this
// computer: in the preferences, read at start, and loaded, saved as a blank
// file or removed from the Code tables dialog. Nothing is sent anywhere.
import { createSignal } from 'solid-js';
import { state } from '../../core/state.js';
import { savePreferences } from '../../core/preferences.js';
import { documentName, isContentUri, isTauri, openFileDialog, readBinaryFile, saveFileDialog, writeBinaryFile } from '../../core/platform.js';
import { MAX_PACK_BYTES, blankPack, parsePack, readStored, setCodeTables } from '../../annotations/code-tables.js';

const [revision, setRevision] = createSignal(0);
/** Changes whenever other code tables are in use: read it where a figure depends on them. */
export const codeTablesRevision = revision;

const use = (entry) => { setCodeTables(entry); setRevision((n) => n + 1); };

/** Use the tables kept in the preferences (once, after they are loaded). Damaged ones are not used. */
export function restoreCodeTables() {
  const kept = state.preferences.codeTables;
  const entry = readStored(kept);
  if (kept && !entry) console.warn('[code tables] the stored tables could not be read and are not used');
  use(entry);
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
  return r.ok ? { name, pack: r.pack } : { name, errors: r.errors };
}

/** Use `pack` (checked) and keep it; the person has confirmed the company holds the code edition. */
export function loadCodeTables(pack) {
  const now = new Date().toISOString();
  state.preferences.codeTables = { pack, loadedAt: now, confirmedAt: now };
  savePreferences();
  use({ pack, loadedAt: now });
}

export function removeCodeTables() {
  state.preferences.codeTables = null;
  savePreferences();
  use(null);
}

/** Save the blank file to fill in; false when cancelled. */
export async function saveBlankCodeTables() {
  const path = await saveFileDialog('code-tables.json', [{ name: 'Code tables', extensions: ['json'] }]);
  if (!path) return false;
  await writeBinaryFile(path, new TextEncoder().encode(`${JSON.stringify(blankPack(), null, 1)}\n`));
  return true;
}
