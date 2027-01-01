// A native command that takes a file or folder from the page must check it
// against what the user opened or picked (fs_authority.rs). This finds a new
// command that forgets to.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const SOURCE = new URL('../src-tauri/src/', import.meta.url);
const CHECK = /\b(native_path_allowed|require_readable|require_listable|may_check_exists|admit|resolve_allowed|require_in_scope|authorize_args|allowed_search_paths|spool_job)\b/;
const NAMES_A_PATH = /(path|dir|folder|file|pad|uri|source|picked|output)/i;

// Commands that take a path without that check, and why that is right.
const OWN_CHECK = {
  authorize_paths: 'is the check itself: asks the user',
  dev_allow_fs_scope: 'exists in development builds only',
  edition_allow_drawing: 'accepts only a PDF in the drawings folder of the app',
  unlock_file: 'only drops a lock this app holds',
  invalidate_pdf_cache: 'only forgets what is in memory',
  release_pdf_worker_files: 'only forgets what is in memory',
  release_pdf_document: 'only forgets what is in memory',
  discard_cad_preview: 'removes only a preview the app itself made',
  virtual_printer_delete_job: 'takes a plain name inside the print folder',
  read_plugin_file: 'stays inside the folder of the named add-on',
  mobile_document_info: 'the tablet system holds the grant',
  mobile_document_read: 'the tablet system holds the grant',
  mobile_document_write: 'the tablet system holds the grant',
};

/** The text between the bracket at `open` and its partner. */
function between(text, open, [left, right]) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === left) depth += 1;
    else if (text[i] === right && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error('unbalanced');
}

export function commandsOf(text) {
  const found = [];
  const start = /#\[(?:tauri::)?command[^\]]*\]\s*(?:(?:#\[[^\]]*\]|\/\/[^\n]*)\s*)*(?:pub(?:\([a-z]+\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*(?:<[^>]*>)?\(/g;
  for (const match of text.matchAll(start)) {
    const open = match.index + match[0].length - 1;
    const args = between(text, open, '()');
    const names = [...args.matchAll(/(\w+)\s*:\s*([^,]+)/g)]
      .filter(([, , type]) => /\b(String|str|PathBuf|\w*Args)\b/.test(type)).map(([, name, type]) => `${name} ${type}`);
    found.push({ name: match[1], paths: names.some((n) => NAMES_A_PATH.test(n) || /Args\b/.test(n)),
      body: between(text, text.indexOf('{', open + args.length + 1), '{}') });
  }
  return found;
}

const commands = readdirSync(SOURCE, { recursive: true }).filter((name) => String(name).endsWith('.rs'))
  .flatMap((name) => commandsOf(readFileSync(new URL(String(name).replaceAll('\\', '/'), SOURCE), 'utf8')));

test('every native command checks the paths the page gives it', () => {
  assert.ok(commands.length > 100, `${commands.length} commands found`);
  const unchecked = commands.filter((c) => c.paths && !CHECK.test(c.body) && !(c.name in OWN_CHECK)).map((c) => c.name);
  assert.deepEqual(unchecked, []);
});

test('the list of exceptions holds only commands that are there', () => {
  const names = new Set(commands.map((c) => c.name));
  assert.deepEqual(Object.keys(OWN_CHECK).filter((name) => !names.has(name)), []);
});

test('a command without the check is found', () => {
  const [bad, good] = commandsOf(`#[tauri::command]\nfn a(app: AppHandle, path: String) -> bool { read(path) }
#[tauri::command]\npub async fn b(path: String) -> bool { if true { require_readable(&path) } }`);
  assert.deepEqual([bad.paths, CHECK.test(bad.body), CHECK.test(good.body)], [true, false, true]);
});
