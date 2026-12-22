// The identity a save checks the file against (disk-identity.js), what the
// user is offered when it no longer matches (changed-on-disk.js), and the
// dialog that asks (ChangedOnDiskDialog.jsx: source guard rails and the
// footer order it gets on each platform).

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as I from './disk-identity.js';
import { unsavedChangeCount, copyPathFor, resolveChangedOnDisk, restoreView } from './changed-on-disk.js';
import { rememberDocumentName } from '../core/document-name.js';
import { orderFooter } from '../solid/components/dialog-footer.js';
import { DEFAULT_CHOICE, focusDefaultChoice } from '../solid/components/dialogs/changed-on-disk-default.js';

const bytes = (n, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) % 251);

const sha = (...parts) => createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest('hex');
/** Bytes that differ from place to place, standing in for a drawing. */
function drawing(n, seed = 5) {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}

test('the SHA-256 used is the standard one, for one input and for parts taken as one', () => {
  assert.equal(I.sha256Hex(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(I.sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // Around the padding boundaries, and longer than one block.
  for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 4096, 70_001]) {
    assert.equal(I.sha256Hex(drawing(n, n)), sha(drawing(n, n)), `${n} bytes`);
  }
  assert.equal(I.sha256Hex(drawing(100), drawing(77, 2), new Uint8Array(0), drawing(4096, 3)), sha(drawing(100), drawing(77, 2), drawing(4096, 3)));
});

test('the blocks between the two ends: none, the whole middle, or 16 spread evenly', () => {
  assert.deepEqual(I.probeBlocks(0), []);
  assert.deepEqual(I.probeBlocks(66_560), [], 'the two ends cover the file');
  assert.deepEqual(I.probeBlocks(66_561), [[1024, 1]]);
  assert.deepEqual(I.probeBlocks(66_560 + 65_536), [[1024, 65_536]], 'a middle of 16 blocks is read whole');
  const next = I.probeBlocks(66_560 + 65_537);
  assert.equal(next.length, 16);
  assert.deepEqual([next[0], next[15]], [[1024, 4096], [1024 + 65_537 - 4096, 4096]]);
  // A 1 GB set: the same values as atomic_file.rs and SourceIdentity.kt, and 132,096 bytes read in all.
  const set = I.probeBlocks(1_000_000_000);
  assert.deepEqual([set[0], set[1], set[15]], [[1024, 4096], [66_662_980, 4096], [999_930_368, 4096]]);
  assert.equal(set.reduce((n, [, size]) => n + size, 0) + I.HEAD_BYTES + I.TAIL_BYTES, 132_096);
  for (let i = 1; i < 16; i++) assert.ok(set[i][0] >= set[i - 1][0] + 4096, 'the blocks do not overlap');
});

test('the identity is the length and three digests: nothing of the file is kept', () => {
  const file = drawing(300_000);
  const id = I.identityOf(file);
  assert.deepEqual(Object.keys(id), ['length', 'head', 'tail', 'probe']);
  assert.equal(id.length, 300_000);
  assert.equal(id.head, sha(file.subarray(0, 1024)));
  assert.equal(id.tail, sha(file.subarray(300_000 - 65536)));
  assert.equal(id.probe, sha(...I.probeBlocks(300_000).map(([at, n]) => file.subarray(at, at + n))));
  // It goes into the crash-recovery file and comes back the same.
  assert.deepEqual(JSON.parse(JSON.stringify(id)), id);
  assert.equal(I.isIdentity(JSON.parse(JSON.stringify(id))), true);
  // Shorter than a sample: the whole file twice, nothing between. Empty: the digest of nothing.
  const small = I.identityOf(drawing(300));
  assert.deepEqual([small.head, small.tail, small.probe], [sha(drawing(300)), sha(drawing(300)), sha(new Uint8Array(0))]);
  assert.equal(I.identityOf(new Uint8Array(0)).head, sha(new Uint8Array(0)));
  assert.equal(I.identityOf(null), null);
  for (const bad of [null, {}, { ...id, length: -1 }, { ...id, head: 'x' }, { ...id, probe: id.probe.toUpperCase() }, { ...id, tail: undefined }]) {
    assert.equal(I.isIdentity(bad), false);
  }
});

test('a changed file does not match; a same-length change outside the ends and the blocks is the stated limit', () => {
  const opened = drawing(300_000);
  const id = I.identityOf(opened);
  const flip = (at) => { const b = opened.slice(); b[at] ^= 0xff; return b; };
  const blocks = I.probeBlocks(300_000);
  assert.equal(I.matchesIdentity(id, opened.slice()), true);
  assert.equal(I.matchesIdentity(id, drawing(300_001)), false, 'larger');
  assert.equal(I.matchesIdentity(id, opened.slice(0, 299_000)), false, 'smaller');
  assert.equal(I.matchesIdentity(id, flip(5)), false, 'other start');
  assert.equal(I.matchesIdentity(id, flip(299_999)), false, 'other end');
  assert.equal(I.matchesIdentity(id, flip(300_000 - 65536)), false, 'first byte of the last sample');
  // A rewrite in place that kept the length: seen in every block …
  for (const [at, size] of blocks) {
    assert.equal(I.matchesIdentity(id, flip(at)), false, `first byte of the block at ${at}`);
    assert.equal(I.matchesIdentity(id, flip(at + size - 1)), false, `last byte of the block at ${at}`);
  }
  // … and not between two of them: the limit, kept visible.
  const between = blocks[5][0] + blocks[5][1] + 10;
  assert.ok(between < blocks[6][0]);
  assert.equal(I.matchesIdentity(id, flip(between)), true, 'not seen: between two blocks');
  // What is read of a 300 KB file, and what is not.
  const read = I.HEAD_BYTES + I.TAIL_BYTES + blocks.reduce((n, [, size]) => n + size, 0);
  assert.equal(read, 132_096);
  assert.equal(I.matchesIdentity(id, undefined), false);
  assert.equal(I.matchesIdentity(null, opened), false);
});

test('identities are kept per path, follow a rename, and are not kept for a document that has no file', () => {
  I.rememberDiskIdentity('/set/a.pdf', bytes(50));
  assert.equal(I.diskIdentityOf('/set/a.pdf').length, 50);
  I.moveDiskIdentity('/set/a.pdf', '/set/b.pdf');
  assert.equal(I.diskIdentityOf('/set/a.pdf'), null);
  assert.equal(I.diskIdentityOf('/set/b.pdf').length, 50);
  I.forgetDiskIdentity('/set/b.pdf');
  assert.equal(I.diskIdentityOf('/set/b.pdf'), null);
  I.rememberDiskIdentity('__memory__doc-1', bytes(50));
  assert.equal(I.diskIdentityOf('__memory__doc-1'), null);
  I.rememberDiskIdentity('/set/c.pdf', 'not bytes');
  assert.equal(I.diskIdentityOf('/set/c.pdf'), null);
});

test('the refusal is known in the native side\'s words, as an error and as a string', () => {
  for (const [said, how] of [
    ['changed-on-disk: content', 'content'],
    ['changed-on-disk: missing', 'missing'],
    ['changed-on-disk: not-a-file', 'not-a-file'],
    ['changed-on-disk: content; the document was changed by another app since it was opened and was left as it was', 'content'],
    ['changed-on-disk: something-new', 'content'],
  ]) {
    for (const raw of [new Error(said), said]) {
      assert.equal(I.isChangedOnDisk(raw), true, said);
      const e = I.asChangedOnDisk(raw, '/set/a.pdf');
      assert.equal(e.code, 'changed-on-disk');
      assert.equal(e.how, how);
      assert.equal(e.path, '/set/a.pdf');
      assert.equal(I.asChangedOnDisk(e, '/other'), e);
    }
  }
  // The tablet's plugin bridge may put its own words first.
  assert.equal(I.isChangedOnDisk(new Error('Plugin error: changed-on-disk: missing')), true);
  assert.equal(I.asChangedOnDisk(new Error('Plugin error: changed-on-disk: missing'), 'content://x').how, 'missing');
  // A range source whose file was written by another program fails with its
  // own code, "file-changed-on-disk: <path>": that is not the refusal of a
  // write, whatever the path in it reads like.
  const source = Object.assign(new Error('file-changed-on-disk: /set/changed-on-disk: content.pdf'), { code: 'file-changed-on-disk' });
  for (const other of [source, source.message, 'file-changed-on-disk: /set/a.pdf', new Error('file-changed-on-disk: /set/a.pdf'),
    Object.assign(new Error('changed-on-disk: content'), { code: 'EACCES' }),
    new Error('disk full'), new Error('append-mismatch: the file changed on disk'), 'Permission denied', null, undefined]) {
    assert.equal(I.isChangedOnDisk(other), false, String(other));
  }
});

test('unsaved changes are counted in undo steps since the last save, or said to be unknown', () => {
  assert.equal(unsavedChangeCount({ modified: false, savedUndoStackLength: 2 }, 5), 0);
  assert.equal(unsavedChangeCount({ modified: true, savedUndoStackLength: 2 }, 5), 3);
  assert.equal(unsavedChangeCount({ modified: true, savedUndoStackLength: 0 }, 1), 1);
  // The saved point was undone past, or a change left no undo step: not counted, never "0".
  assert.equal(unsavedChangeCount({ modified: true, savedUndoStackLength: -1 }, 5), null);
  assert.equal(unsavedChangeCount({ modified: true, savedUndoStackLength: 5 }, 5), null);
  assert.equal(unsavedChangeCount({ modified: true, savedUndoStackLength: 6 }, 5), null);
  assert.equal(unsavedChangeCount({ modified: true }, 5), null);
});

test('a copy starts from the original\'s folder and name', () => {
  assert.equal(copyPathFor('C:\\Sets\\Level 2\\E-101.pdf'), 'C:\\Sets\\Level 2\\E-101 (copy).pdf');
  assert.equal(copyPathFor('/sets/level.2/E-101 power.plan.PDF'), '/sets/level.2/E-101 power.plan (copy).PDF');
  assert.equal(copyPathFor('/sets/no-extension'), '/sets/no-extension (copy).pdf');
  assert.equal(copyPathFor('/sets/E-101.pdf', 'kopie'), '/sets/E-101 (kopie).pdf');
  // A tablet document has a name, no folder.
  rememberDocumentName('content://provider/document/msf%3A1000', 'E-101 power plan.pdf');
  assert.equal(copyPathFor('content://provider/document/msf%3A1000'), 'E-101 power plan (copy).pdf');
});

function flow(choice, { modified = true, refusal = new I.ChangedOnDiskError('/sets/E-101.pdf', 'content') } = {}) {
  const calls = [];
  const doc = { filePath: '/work/opds-edit-7.pdf', saveTargetPath: '/sets/E-101.pdf', fileName: 'E-101.pdf', modified, savedUndoStackLength: 1 };
  const deps = {
    copyWord: () => 'copy',
    undoLength: () => 4,
    ask: async (data) => { calls.push(['ask', data]); return choice; },
    saveAs: async (d, suggested) => { calls.push(['saveAs', d === doc, suggested]); return true; },
    save: async (d, path, opties) => { calls.push(['save', d === doc, path, opties]); return true; },
    reload: async (d, path) => { calls.push(['reload', d === doc, path]); return true; },
  };
  return { calls, run: () => resolveChangedOnDisk(doc, refusal, { saveAsPath: null, opties: { nativeOcgDefault: 'x' } }, deps) };
}

test('the question names the real file and the number of unsaved changes', async () => {
  const f = flow(null);
  assert.equal(await f.run(), false);
  assert.deepEqual(f.calls, [['ask', { fileName: 'E-101.pdf', how: 'content', unsaved: 3 }]]);
});

test('Save a copy: Save As from a copy name beside the real file, not beside the working copy', async () => {
  const f = flow('copy');
  assert.equal(await f.run(), true);
  assert.deepEqual(f.calls[1], ['saveAs', true, '/sets/E-101 (copy).pdf']);
  assert.equal(f.calls.length, 2);
});

test('Overwrite anyway: the same save again, marked as the user\'s choice', async () => {
  const f = flow('overwrite');
  assert.equal(await f.run(), true);
  assert.deepEqual(f.calls[1], ['save', true, null, { nativeOcgDefault: 'x', changedOnDisk: 'overwrite', zonderHandtekeningVraag: true }]);
});

test('Reload from disk: the real file is opened again; the save did not happen', async () => {
  const f = flow('reload');
  assert.equal(await f.run(), false);
  assert.deepEqual(f.calls[1], ['reload', true, '/sets/E-101.pdf']);
});

test('the opened version can no longer be read: asked as that, and no saving choice is acted on', async () => {
  const refusal = new I.ChangedOnDiskError('/sets/E-101.pdf', 'unreadable');
  assert.equal(refusal.how, 'unreadable');
  for (const [choice, expected] of [['copy', []], ['overwrite', []], [null, []], ['reload', [['reload', true, '/sets/E-101.pdf']]]]) {
    const f = flow(choice, { refusal });
    assert.equal(await f.run(), false, String(choice));
    assert.deepEqual(f.calls[0], ['ask', { fileName: 'E-101.pdf', how: 'unreadable', unsaved: 3 }]);
    assert.deepEqual(f.calls.slice(1), expected, String(choice));
  }
});

test('after a reload the window is back on its sheet and zoom, as far as the file on disk allows', async () => {
  const run = async (doc, view) => {
    const calls = [];
    const ok = await restoreView(doc, view, async () => ({
      goToPage: async (page, options) => { calls.push(['page', page, options]); },
      setZoom: async (scale) => { calls.push(['zoom', scale]); },
    }));
    return [ok, calls];
  };
  const doc = () => ({ pdfDoc: { numPages: 12 }, currentPage: 1, scale: 1 });
  assert.deepEqual(await run(doc(), { page: 7, scale: 2.5 }), [true, [['zoom', 2.5], ['page', 7, { skipHistory: true }]]]);
  // The file on disk has fewer sheets now: its last one.
  assert.deepEqual(await run(doc(), { page: 40, scale: 1 }), [true, [['page', 12, { skipHistory: true }]]]);
  // Already there, or nothing known: left as the file opened.
  assert.deepEqual(await run(doc(), { page: 1, scale: 1 }), [true, []]);
  assert.deepEqual(await run(doc(), { page: undefined, scale: NaN }), [true, []]);
  // The file did not open, or the view cannot be set: the reload itself is not failed by it.
  assert.deepEqual(await run({ pdfDoc: null }, { page: 3, scale: 2 }), [false, []]);
  const quiet = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await restoreView(doc(), { page: 3, scale: 2 }, async () => { throw new Error('no renderer'); }), false);
  } finally { console.warn = quiet; }
});

test('a second save of the same document while the question is open does not ask again', async () => {
  const doc = { filePath: '/sets/E-102.pdf', fileName: 'E-102.pdf', modified: true, savedUndoStackLength: 0 };
  let answer;
  let asked = 0;
  const deps = { copyWord: () => 'copy', undoLength: () => 1, ask: () => { asked++; return new Promise((r) => { answer = r; }); } };
  const refusal = new I.ChangedOnDiskError('/sets/E-102.pdf');
  const first = resolveChangedOnDisk(doc, refusal, {}, deps);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await resolveChangedOnDisk(doc, refusal, {}, deps), false);
  assert.equal(asked, 1);
  answer(null);
  assert.equal(await first, false);
  // Answered: a later save asks again.
  const later = resolveChangedOnDisk(doc, refusal, {}, deps);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(asked, 2);
  answer(null);
  await later;
});

// ── The dialog ──────────────────────────────────────────────────────────────
const dialog = readFileSync(new URL('../solid/components/dialogs/ChangedOnDiskDialog.jsx', import.meta.url), 'utf8');
const english = JSON.parse(readFileSync(new URL('../i18n/locales/en/dialogs.json', import.meta.url), 'utf8')).changedOnDisk;

test('every string of the dialog is an i18n key with English source', () => {
  const keys = [...dialog.matchAll(/'changedOnDisk\.([A-Za-z]+)'/gu)].map((m) => m[1]);
  assert.ok(keys.length >= 15);
  for (const key of keys) {
    assert.ok(english[key] || english[`${key}_other`], `changedOnDisk.${key} has English source`);
  }
  assert.ok(english.unsavedCount_one && english.unsavedCount_other);
  // No literal sentence in the markup.
  assert.doesNotMatch(dialog, />\s*[A-Z][a-z]+ [a-z]+[^<{]*</u);
  assert.equal(english.saveCopy, 'Save a copy…');
  assert.equal(english.reload, 'Reload from disk');
  assert.equal(english.overwrite, 'Overwrite anyway');
});

test('the dialog in Dutch: every English string translated, with the same placeholders', () => {
  const dutch = JSON.parse(readFileSync(new URL('../i18n/locales/nl/dialogs.json', import.meta.url), 'utf8')).changedOnDisk;
  assert.ok(dutch, 'nl has the changed-on-disk dialog');
  assert.deepEqual(Object.keys(dutch).sort(), Object.keys(english).sort());
  const holes = (text) => [...String(text).matchAll(/\{\{\s*(\w+)\s*\}\}/gu)].map((m) => m[1]).sort();
  for (const [key, text] of Object.entries(english)) {
    assert.ok(dutch[key] && dutch[key] !== text, `changedOnDisk.${key} is translated`);
    assert.deepEqual(holes(dutch[key]), holes(text), `changedOnDisk.${key} keeps its placeholders`);
  }
  // Both steps' buttons, in the words the Dutch bundle uses elsewhere.
  assert.equal(dutch.saveCopy, 'Kopie opslaan…');
  assert.equal(dutch.overwrite, 'Toch overschrijven');
  // Short enough for the four buttons to share one row in a 600 px window.
  assert.equal(dutch.reload, 'Opnieuw laden');
  assert.match(dutch.discardAndReload, /opnieuw laden/);
  assert.equal(dutch.back, 'Terug');
  // The copy's file name: "Plan (kopie).pdf".
  assert.equal(copyPathFor('C:\\plans\\Plan.pdf', dutch.copyWord), 'C:\\plans\\Plan (kopie).pdf');
});

test('the dialog uses the shared scaffold, marks the danger action, and draws only Cancel as the default', () => {
  assert.match(dialog, /import Dialog from '\.\.\/Dialog\.jsx'/u);
  const overwrite = /<button class="([^"]+)" data-choice="overwrite"/u.exec(dialog)[1];
  assert.match(overwrite, /changed-on-disk-danger/u);
  assert.doesNotMatch(overwrite, /primary/u);
  // The accent marks the default, Cancel, and only Cancel: no choice that
  // writes or reloads is drawn as the default (the button the focus is on
  // and the button drawn as the default are the same one).
  const classOf = (choice) => new RegExp(`<button (?:ref=\\{\\w+\\} )?class="([^"]+)"[^>]* data-choice="${choice}"`, 'u').exec(dialog)[1];
  assert.match(classOf('cancel'), /(^| )pref-btn-primary( |$)/u);
  for (const choice of ['copy', 'reload', 'overwrite', 'reload-confirmed', 'back']) {
    assert.doesNotMatch(classOf(choice), /primary/u, choice);
  }
  assert.equal([...dialog.matchAll(/pref-btn-primary/gu)].length, 1);
  // Save a copy keeps its place in the footer (the suggested action's slot).
  assert.match(dialog, /<button class="pref-btn" data-dialog-action="primary" data-choice="copy"/u);
  // Reload asks once more unless nothing is unsaved.
  assert.match(dialog, /if \(data\.unsaved === 0\) \{ answer\('reload'\); return; \}\s+setConfirmReload\(true\);/u);
  assert.match(dialog, /data-choice="reload-confirmed"/u);
  // House rules: default cursor, radii and colours from the tokens.
  assert.doesNotMatch(dialog, /cursor\s*:|border-radius|#[0-9a-f]{3,6}\b/iu);
  const css = readFileSync(new URL('../../styles/dialogs.css', import.meta.url), 'utf8');
  const own = css.slice(css.indexOf('ChangedOnDiskDialog.jsx'));
  assert.doesNotMatch(own, /cursor\s*:|border-radius|#[0-9a-f]{3,6}\b|transition|animation/iu);
  assert.match(own, /--ox-danger/u);
  assert.match(own, /tablet-ui \.changed-on-disk-dialog \.modal-footer \.pref-btn \{ min-height: var\(--touch-target, 48px\)/u);
});

test('Cancel is the default: it has the focus when the dialog opens, so Enter cancels; every choice is still there', () => {
  // The first footer (not the reload confirmation), in source order: the order Tab follows.
  const footer = dialog.slice(dialog.indexOf('In the order Tab reaches them'), dialog.indexOf('</Show>\n      }'));
  const order = [...footer.matchAll(/data-choice="([a-z-]+)"/gu)].map((m) => m[1]);
  assert.deepEqual(order, ['copy', 'reload', 'overwrite', 'cancel']);
  // The focus goes to the default choice when the dialog opens, and once
  // more after the shared dialog has placed its own; no other button is
  // focused by the dialog's main view.
  assert.equal(DEFAULT_CHOICE, 'cancel');
  assert.match(dialog, /onMount\(\(\) => \{\s+const focus = \(\) => \{ if \(!answered\) focusDefaultChoice\(cancelButton\?\.closest\('\.modal-footer'\), document\.activeElement\); \};\s+focus\(\);[\s\S]*?setTimeout\(focus, 0\);/u);
  assert.match(dialog, /<button ref=\{cancelButton\} class="pref-btn pref-btn-primary" data-dialog-action="cancel" data-choice="cancel" onClick=\{\(\) => answer\(null\)\}>/u);
  assert.deepEqual([...dialog.matchAll(/(\w+)\??\.focus\(\)/gu)].map((m) => m[1]), ['backButton']);
  // Enter is the focused button's own click: the dialog has no key handler
  // that could send it to another choice, and the shared scaffold handles
  // Escape and Tab only.
  assert.doesNotMatch(dialog, /onKeyDown|onKeyUp|onKeyPress|keydown|'Enter'|"Enter"/u);
  const scaffold = readFileSync(new URL('../solid/components/Dialog.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(scaffold, /'Enter'|"Enter"/u);
  // The button that has the focus answers null, the answer of Esc and of the close button.
  assert.match(dialog, /onClose=\{\(\) => answer\(null\)\}/u);
  // In the confirmation the safe button has it.
  assert.match(dialog, /setConfirmReload\(true\);\s+queueMicrotask\(\(\) => backButton\?\.focus\(\)\);/u);
  assert.match(dialog, /<button ref=\{backButton\}[^>]*data-dialog-action="cancel" data-choice="back"/u);
});

// A footer as the dialog renders it, as far as the focus rule looks at it.
function focusFooter(choices) {
  const focused = [];
  const buttons = choices.map((choice) => ({ choice, isConnected: true, focus() { focused.push(choice); } }));
  const footer = {
    buttons,
    focused,
    querySelector: (selector) => buttons.find((b) => selector === `[data-choice="${b.choice}"]`) || null,
    contains: (node) => buttons.includes(node),
  };
  return footer;
}

test('the focus rule: Cancel in every case of the dialog, never a choice that writes or reloads', () => {
  const cases = {
    content: ['copy', 'reload', 'overwrite', 'cancel'],
    missing: ['copy', 'overwrite', 'cancel'],
    'not-a-file': ['copy', 'cancel'],
    unreadable: ['reload', 'cancel'],
  };
  for (const [how, choices] of Object.entries(cases)) {
    const footer = focusFooter(choices);
    // As the dialog opens the focus is outside the footer (on the dialog, or on what opened it).
    assert.equal(focusDefaultChoice(footer, { outside: true })?.choice, 'cancel', how);
    assert.equal(focusDefaultChoice(footer, null)?.choice, 'cancel', how);
    assert.deepEqual(footer.focused, ['cancel', 'cancel'], how);
  }
  // The user already moved along the footer with Tab: the focus is left there.
  const footer = focusFooter(cases.content);
  assert.equal(focusDefaultChoice(footer, footer.buttons[0]), null);
  assert.deepEqual(footer.focused, []);
  // No footer yet, or one without the button: nothing is focused, nothing throws.
  assert.equal(focusDefaultChoice(null, null), null);
  assert.equal(focusDefaultChoice(undefined, null), null);
  assert.equal(focusDefaultChoice(focusFooter(['reload-confirmed', 'back']), null), null);
});

test('Enter on the opened dialog is Cancel: no save, no copy, no reload, on a desktop path and on a tablet document', async () => {
  for (const path of ['C:/set/E-101.pdf', 'content://provider/document/E-101.pdf']) {
    const calls = [];
    const doc = { filePath: path, fileName: 'E-101.pdf', modified: true, savedUndoStackLength: 0 };
    // The default button's answer (its onClick, which Enter triggers).
    const saved = await resolveChangedOnDisk(doc, { how: 'content', path }, { saveAsPath: null, opties: {} }, {
      copyWord: () => 'copy',
      undoLength: () => 2,
      ask: async (data) => { calls.push(['ask', data.how]); return null; },
      saveAs: async () => { calls.push(['saveAs']); return true; },
      save: async () => { calls.push(['save']); return true; },
      reload: async () => { calls.push(['reload']); return true; },
    });
    assert.equal(saved, false, path);
    assert.deepEqual(calls, [['ask', 'content']], path);
    assert.equal(doc.modified, true, path);
  }
});

test('the dialog answers as cancelled when it is taken away, and once only', () => {
  assert.match(dialog, /onCleanup\(\(\) => \{ settle\(null\); \}\);/u);
  assert.match(dialog, /const settle = \(choice\) => \{\s+if \(answered\) return false;\s+answered = true;\s+data\.resolve\?\.\(choice\);/u);
});

test('no line about unsaved changes when there are none; the copy hint says where the window continues', () => {
  assert.match(dialog, /if \(data\.unsaved === 0\) return '';/u);
  assert.match(english.saveCopyHint, /this window then continues on the copy/u);
});

test('the unreadable case offers Reload and Cancel only, and says how to keep the markups', () => {
  assert.match(dialog, /const canSave = how !== 'unreadable';/u);
  assert.match(dialog, /<Show when=\{canSave\}>\s+<button class="pref-btn" data-dialog-action="primary" data-choice="copy"/u);
  assert.match(dialog, /<Show when=\{how === 'content' \|\| how === 'missing'\}>\s+<button class="pref-btn changed-on-disk-danger" data-choice="overwrite"/u);
  assert.match(dialog, /<Show when=\{how === 'content' \|\| how === 'unreadable'\}>\s+<button class="pref-btn" data-choice="reload"/u);
  assert.match(dialog, /<Show when=\{how === 'unreadable'\}>\s+<p>\{t\('changedOnDisk\.unreadableKeep'\)\}<\/p>/u);
  assert.match(english.unreadable, /cannot be saved, to this file or to a copy/u);
  assert.match(english.unreadableKeep, /export them first/u);
});

// The footer as the dialog renders it (its buttons are the footer's own
// children), through the shared ordering (dialog-footer.js).
function footerOf(buttons) {
  const kids = buttons.map(([text, className, action]) => {
    const n = { tagName: 'BUTTON', textContent: text, className, dataset: action ? { dialogAction: action } : {}, style: {},
      children: [], contains: (o) => o === n, matches: () => false, querySelectorAll: () => [] };
    return n;
  });
  const footer = { children: kids,
    querySelectorAll: (sel) => (sel === 'button' ? kids : kids.filter((k) => k.dataset.dialogOrdered)),
    querySelector: () => null };
  return { footer, kids };
}
const shown = (kids) => kids.map((k, i) => [Number(k.style.order || 0), i, k]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2].textContent);

test('footer order: Reload and Overwrite at the left, apart from Save a copy and Cancel in the platform order', () => {
  // In the dialog's source order (the order Tab follows).
  const buttons = [
    ['Save a copy…', 'pref-btn', 'primary'], ['Reload from disk', 'pref-btn'],
    ['Overwrite anyway', 'pref-btn changed-on-disk-danger'], ['Cancel', 'pref-btn pref-btn-primary', 'cancel'],
  ];
  const desktop = footerOf(buttons);
  orderFooter(desktop.footer, ['Cancel', 'Close'], { mac: false });
  assert.deepEqual(shown(desktop.kids), ['Reload from disk', 'Overwrite anyway', 'Save a copy…', 'Cancel']);
  assert.equal(desktop.kids[2].style.marginInlineEnd, 'auto', 'a gap after the left group');
  // macOS and the tablet: the suggested action last.
  const tablet = footerOf(buttons);
  orderFooter(tablet.footer, ['Cancel', 'Close'], { mac: true });
  assert.deepEqual(shown(tablet.kids), ['Reload from disk', 'Overwrite anyway', 'Cancel', 'Save a copy…']);
  assert.equal(tablet.kids[2].style.marginInlineEnd, 'auto');
  // The unreadable case: Reload alone at the left, Cancel at the right.
  const two = footerOf([['Reload from disk', 'pref-btn'], ['Cancel', 'pref-btn', 'cancel']]);
  orderFooter(two.footer, ['Cancel', 'Close'], { mac: false });
  assert.deepEqual(shown(two.kids), ['Reload from disk', 'Cancel']);
});
