// A save never writes over a file that another program or person changed
// since it was opened here (disk-identity.js, changed-on-disk.js).
//
// The real saver on real PDF bytes, against a disk that behaves as the native
// side does (atomic_file.rs `write_checked` and `append`, whose own tests
// cover the real file system): a checked write replaces the file only if it
// still has the expected length, first and last bytes. Every way a save
// writes back to the document's own file is run: the whole file, an appended
// update, and a tablet's save by range.

import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();

const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { getDialogs, closeDialog } = await import('../solid/stores/dialogStore.js');
const I = await import('./disk-identity.js');
const H = await import('./range-save.testhulp.mjs');

console.info = () => {};
console.warn = () => {};
console.log = () => {};

const PATH = 'C:/set/E-101 power plan.pdf';
const COPY = 'C:/set/chosen copy.pdf';

/** A sheet with enough drawn content that the file is longer than both samples of its identity. */
async function sheet() {
  const lib = await PDFDocument.create({ updateMetadata: false });
  const page = lib.addPage([612, 792]);
  page.node.set(lib.context.obj('Contents').constructor.of('Contents'),
    lib.context.register(lib.context.stream(H.noise(90_000, 5))));
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

const concat = (a, b) => H.concatBytes(a, b);

/** The disk as the native side behaves towards the saver. */
function disk(initial) {
  const files = new Map(initial);
  const log = { writes: [], denied: new Set() };
  const now = (path) => files.get(path);
  const impl = {
    writeBinaryFileAtomic: (path, data, { expect = null } = {}) => {
      const held = now(path);
      if (expect) {
        if (held === undefined) throw new Error('changed-on-disk: missing');
        if (!(held instanceof Uint8Array)) throw new Error('changed-on-disk: not-a-file');
        if (!I.matchesIdentity(expect, held)) throw new Error('changed-on-disk: content');
      }
      if (log.denied.has(path)) throw new Error('Destination is not a writable file: permission denied');
      files.set(path, data.slice());
      log.writes.push({ path, how: expect ? 'whole, checked' : 'whole, unchecked' });
      return true;
    },
    appendBinaryFileAtomic: (path, original, extra) => {
      const held = now(path);
      if (!(held instanceof Uint8Array) || !I.matchesIdentity(I.identityOf(original), held)) {
        throw new Error('append-mismatch: the file changed on disk');
      }
      if (log.denied.has(path)) throw new Error('Destination is not a writable file: permission denied');
      files.set(path, concat(held, extra));
      log.writes.push({ path, how: 'appended' });
      return true;
    },
  };
  return { files, log, impl };
}

/** `bytes` open as a document on PATH, read from the disk as the loader does. */
function open(bytes, d, { route = 'whole' } = {}) {
  const cache = new Map([[PATH, bytes]]);
  I.rememberDiskIdentity(PATH, bytes);
  const doc = { id: `changed-${Math.random()}`, filePath: PATH, fileName: 'E-101 power plan.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, annotations: [], pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: true };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences.incrementalSave = route === 'appended';
  globalThis.__saverTest = { impl: {
    nativePathAccess: () => route === 'appended',
    getCachedPdfBytes: (path) => cache.get(path),
    setCachedPdfBytes: (path, data) => { cache.set(path, data); },
    saveFileDialog: async (suggested) => { d.log.suggested = suggested; return COPY; },
    bevestigOpslaanMetHandtekeningen: async () => true,
    opslaanAlsStandaardPad: (target) => target.filePath,
    undoStackOf: (target) => target.undoStack,
    markDocumentSaved: (target) => { target.modified = false; },
    ...d.impl,
  } };
  const live = state.documents[0];
  live.annotations = [createAnnotation({ type: 'box', page: 1, x: 30, y: 40, width: 50, height: 30,
    color: '#275ca1', strokeColor: '#275ca1', lineWidth: 2 })];
  return { doc: live, cache };
}

/** The failures the saver reported in its ordinary way since the last call (its message goes with each). */
const reported = [];
console.error = (...parts) => { if (String(parts[0]).startsWith('Error saving PDF')) reported.push(String(parts[1]?.message ?? parts[1])); };
function takeMessages() {
  return reported.splice(0);
}

/** Answer the changed-on-disk dialog when it opens: resolves to what it showed, or null if it never opened. */
function answerDialog(choice) {
  let stop = false;
  const shown = (async () => {
    for (let i = 0; i < 400 && !stop; i++) {
      const dialog = getDialogs().find((x) => x.name === 'changed-on-disk');
      if (dialog) {
        const { resolve, ...data } = dialog.data;
        closeDialog('changed-on-disk');
        resolve(choice);
        return data;
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    return null;
  })();
  return { shown, stop: () => { stop = true; } };
}

async function saveAnswering(doc, choice, options = {}) {
  const dialog = answerDialog(choice);
  try {
    const saved = await savePDF(null, { zonderHandtekeningVraag: true, ...options }, doc);
    dialog.stop();
    return { saved, shown: await dialog.shown };
  } finally {
    dialog.stop();
    state.preferences.incrementalSave = false;
  }
}

/** What a colleague could have done to the file while it was open here. */
function changes(opened) {
  const other = (at) => { const b = opened.slice(); b[at] ^= 0xff; return b; };
  return [
    ['larger (their save appended to it)', concat(opened, new TextEncoder().encode('\n% their markups\n')), 'content'],
    ['smaller', opened.slice(0, opened.length - 2000), 'content'],
    ['the same size with other bytes at the end', other(opened.length - 40), 'content'],
    ['the same size with other bytes at the start', other(12), 'content'],
    ['deleted', undefined, 'missing'],
    ['replaced by a folder', { folder: true }, 'not-a-file'],
  ];
}

for (const route of ['whole', 'appended']) {
  test(`${route} save of an unchanged file writes, and writes the same bytes as a save with no check`, async (t) => {
    // The moment and the ids a save draws at random, fixed: two saves of
    // the same input can then be compared byte for byte.
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-18T10:00:00Z') });
    let drawn = 0;
    t.mock.method(globalThis.crypto, 'randomUUID', () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, '0')}`);
    const opened = await sheet();
    const checked = disk([[PATH, opened]]);
    const a = open(opened, checked, { route });
    a.doc.annotations[0].id = 'fixed-markup-id-0001';
    drawn = 0;
    const first = await saveAnswering(a.doc, 'overwrite');
    assert.equal(first.saved, true);
    assert.equal(first.shown, null, 'no question for an unchanged file');
    assert.deepEqual(checked.log.writes, [{ path: PATH, how: route === 'appended' ? 'appended' : 'whole, checked' }]);
    assert.equal(a.doc.modified, false);

    // The same document saved where no identity is known: the route before this check existed.
    const plain = disk([[PATH, opened]]);
    const b = open(opened, plain, { route });
    I.forgetDiskIdentity(PATH);
    b.doc.annotations[0].id = 'fixed-markup-id-0001';
    drawn = 0;
    assert.equal((await saveAnswering(b.doc, null)).saved, true);
    assert.deepEqual(plain.log.writes, [{ path: PATH, how: route === 'appended' ? 'appended' : 'whole, unchecked' }]);
    assert.deepEqual(checked.files.get(PATH), plain.files.get(PATH), 'the check does not change what is written');
    assert.ok(checked.files.get(PATH).length > opened.length);
  });

  test(`${route} save, then a second one: the file the first save wrote is the one the second expects`, async () => {
    const opened = await sheet();
    const d = disk([[PATH, opened]]);
    const { doc } = open(opened, d, { route });
    assert.equal((await saveAnswering(doc, null)).saved, true);
    doc.annotations[0].color = '#a12727';
    doc.modified = true;
    state.preferences.incrementalSave = route === 'appended';
    const second = await saveAnswering(doc, null);
    assert.equal(second.saved, true);
    assert.equal(second.shown, null);
    assert.equal(d.log.writes.length, 2);
  });

  for (const [what, theirs, how] of changes(await sheet())) {
    test(`${route} save of a file that was ${what}: nothing is written and the user is asked`, async () => {
      const opened = await sheet();
      const d = disk([[PATH, opened]]);
      const { doc } = open(opened, d, { route });
      doc.undoStack.push({}, {}, {});
      if (theirs === undefined) d.files.delete(PATH); else d.files.set(PATH, theirs);
      const { saved, shown } = await saveAnswering(doc, null);
      assert.equal(saved, false);
      assert.deepEqual(d.log.writes, [], 'nothing was written');
      if (theirs === undefined) assert.equal(d.files.has(PATH), false, 'not written back under the old name');
      else assert.equal(d.files.get(PATH), theirs, 'their file is as they left it');
      assert.deepEqual(shown, { fileName: 'E-101 power plan.pdf', how, unsaved: 3 });
      assert.equal(doc.modified, true, 'the document is still unsaved');
      assert.deepEqual(takeMessages(), [], 'one dialog, no second message');
    });
  }

  test(`${route} save of an unchanged file that may not be written: reported as such, not as changed`, async () => {
    const opened = await sheet();
    const d = disk([[PATH, opened]]);
    const { doc } = open(opened, d, { route });
    d.log.denied.add(PATH);
    const { saved, shown } = await saveAnswering(doc, 'overwrite');
    assert.equal(saved, false);
    assert.equal(shown, null, 'not the changed-on-disk question');
    assert.equal(d.files.get(PATH), opened);
    const [said, ...more] = takeMessages();
    assert.match(said, /used by another application|permission denied/iu, 'the ordinary failure message');
    assert.deepEqual(more, []);
    assert.equal(doc.modified, true);
  });

  test(`${route} save nobody can answer for: rejects, writes nothing, asks nothing`, async () => {
    const opened = await sheet();
    const d = disk([[PATH, opened]]);
    const { doc } = open(opened, d, { route });
    const theirs = concat(opened, new Uint8Array([10, 37, 10]));
    d.files.set(PATH, theirs);
    const dialog = answerDialog('overwrite');
    await assert.rejects(savePDF(null, { zonderHandtekeningVraag: true, changedOnDisk: 'refuse' }, doc),
      (e) => e.code === 'changed-on-disk' && e.how === 'content' && e.path === PATH);
    dialog.stop();
    assert.equal(await dialog.shown, null);
    assert.equal(d.files.get(PATH), theirs);
    assert.equal(doc.modified, true);
    state.preferences.incrementalSave = false;
  });

  test(`${route} save of a changed file, Overwrite anyway: the file is replaced with this window's version`, async () => {
    const opened = await sheet();
    const d = disk([[PATH, opened]]);
    const { doc } = open(opened, d, { route });
    d.files.set(PATH, concat(opened, new TextEncoder().encode('\n% their markups\n')));
    const { saved, shown } = await saveAnswering(doc, 'overwrite');
    assert.equal(saved, true);
    assert.equal(shown.how, 'content');
    assert.deepEqual(d.log.writes, [{ path: PATH, how: 'whole, unchecked' }]);
    const written = d.files.get(PATH);
    assert.equal(new TextDecoder('latin1').decode(written).includes('their markups'), false);
    assert.equal((await PDFDocument.load(written)).getPageCount(), 1);
    assert.equal(doc.modified, false);
    // What was written is what the next save expects.
    assert.ok(I.matchesIdentity(I.diskIdentityOf(PATH), written));
  });

  test(`${route} save of a changed file, Save a copy: a new file from a name made of the original's; theirs untouched`, async () => {
    const opened = await sheet();
    const d = disk([[PATH, opened]]);
    const { doc } = open(opened, d, { route });
    const theirs = concat(opened, new TextEncoder().encode('\n% their markups\n'));
    d.files.set(PATH, theirs);
    const { saved } = await saveAnswering(doc, 'copy');
    assert.equal(saved, true);
    assert.equal(d.log.suggested, 'C:/set/E-101 power plan (copy).pdf');
    assert.equal(d.files.get(PATH), theirs);
    assert.deepEqual(d.log.writes, [{ path: COPY, how: 'whole, unchecked' }]);
    assert.equal(doc.filePath, COPY, 'the window works on the copy from here on');
  });

  test(`${route} save of a changed file, Reload from disk: the tab is closed unsaved and the file opened again`, async () => {
    const opened = await sheet();
    const d = disk([[PATH, opened]]);
    const calls = [];
    d.impl.closeTab = async (index, force) => { calls.push(['close', index, force]); return true; };
    d.impl.createTab = (path) => { calls.push(['tab', path]); return { index: 4 }; };
    d.impl.loadPDFIfNeeded = async (path, index) => { calls.push(['load', path, index]); };
    const { doc } = open(opened, d, { route });
    const theirs = concat(opened, new TextEncoder().encode('\n% their markups\n'));
    d.files.set(PATH, theirs);
    // The recovery file is told at once (crash-recovery-runtime.js listens),
    // after the tab is gone and before the file is opened again.
    globalThis.dispatchEvent = (event) => { calls.push(['event', event.type]); return true; };
    let saved;
    try { ({ saved } = await saveAnswering(doc, 'reload')); } finally { delete globalThis.dispatchEvent; }
    assert.equal(saved, false);
    assert.deepEqual(calls, [['close', 0, true], ['event', 'ocudraw:document-discarded'], ['tab', PATH], ['load', PATH, 4]]);
    assert.equal(d.files.get(PATH), theirs);
    assert.deepEqual(d.log.writes, []);
  });
}

test('a save that wrote the file and then failed in its own bookkeeping is not taken for another program at the next save', async () => {
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const { doc, cache } = open(opened, d);
  // The write lands; what the saver does next fails (here: keeping the bytes).
  let fail = true;
  globalThis.__saverTest.impl.setCachedPdfBytes = (path, data) => {
    if (fail) { fail = false; throw new Error('out of memory'); }
    cache.set(path, data);
  };
  const first = await saveAnswering(doc, 'overwrite');
  assert.equal(first.shown, null);
  assert.deepEqual(d.log.writes, [{ path: PATH, how: 'whole, checked' }]);
  assert.deepEqual(takeMessages(), ['out of memory']);
  assert.ok(I.matchesIdentity(I.diskIdentityOf(PATH), d.files.get(PATH)), 'the file is known as this save left it');
  // The next save: against the file as written, so it goes through unasked.
  const second = await saveAnswering(doc, 'overwrite');
  assert.equal(second.saved, true);
  assert.equal(second.shown, null, 'not asked: nobody else touched the file');
  assert.deepEqual(d.log.writes.map((w) => w.how), ['whole, checked', 'whole, checked']);
});

// ── A large file read by range, written in place by another program ───────
// The range source fails with its own code (file-range.js): the opened
// version cannot be read, so no save can be built. Before, that failure was
// taken for the refusal of a write, and Overwrite anyway and Save a copy
// each ran into it again and brought the dialog back.

function sourceFailure() {
  return Object.assign(new Error(`file-changed-on-disk: ${PATH}`), { code: 'file-changed-on-disk' });
}

/** PATH open by range: nothing of it in memory, and reading it whole fails. */
function openUnreadable(d) {
  const { doc, cache } = open(new Uint8Array(0), d);
  cache.delete(PATH);
  I.forgetDiskIdentity(PATH);
  let reads = 0;
  globalThis.__saverTest.impl.getPdfBytes = async () => { reads++; throw sourceFailure(); };
  return { doc, reads: () => reads };
}

for (const choice of ['overwrite', 'copy', null]) {
  test(`the opened version of a file can no longer be read, answered ${choice}: asked once, as that case, and nothing is written`, async () => {
    const theirs = await sheet();
    const d = disk([[PATH, theirs]]);
    const { doc, reads } = openUnreadable(d);
    const { saved, shown } = await saveAnswering(doc, choice);
    assert.equal(saved, false);
    assert.equal(shown.how, 'unreadable');
    assert.equal(shown.fileName, 'E-101 power plan.pdf');
    assert.equal(reads(), 1, 'the save was not run again: the question cannot come back');
    assert.deepEqual(d.log.writes, []);
    assert.equal(d.log.suggested, undefined, 'no file dialog for a copy that cannot be made');
    assert.equal(d.files.get(PATH), theirs);
    assert.equal(doc.modified, true);
    assert.deepEqual(takeMessages(), [], 'said in the dialog, not as a raw error');
    assert.equal(getDialogs().some((x) => x.name === 'changed-on-disk'), false);
  });
}

test('the opened version can no longer be read, Reload from disk: the file is opened again as it is', async () => {
  const d = disk([[PATH, await sheet()]]);
  const calls = [];
  d.impl.closeTab = async (index, force) => { calls.push(['close', index, force]); return true; };
  d.impl.createTab = (path) => { calls.push(['tab', path]); return { index: 0 }; };
  d.impl.loadPDFIfNeeded = async (path) => { calls.push(['load', path]); };
  const { doc } = openUnreadable(d);
  globalThis.dispatchEvent = () => true;
  try {
    const { saved, shown } = await saveAnswering(doc, 'reload');
    assert.equal(saved, false);
    assert.equal(shown.how, 'unreadable');
  } finally { delete globalThis.dispatchEvent; }
  assert.deepEqual(calls, [['close', 0, true], ['tab', PATH], ['load', PATH]]);
  assert.deepEqual(d.log.writes, []);
});

test('the opened version can no longer be read, with nobody to ask: the save rejects as changed on disk', async () => {
  const d = disk([[PATH, await sheet()]]);
  const { doc } = openUnreadable(d);
  const dialog = answerDialog('overwrite');
  await assert.rejects(savePDF(null, { zonderHandtekeningVraag: true, changedOnDisk: 'refuse' }, doc),
    (e) => e.code === 'changed-on-disk' && e.how === 'unreadable' && e.path === PATH);
  dialog.stop();
  assert.equal(await dialog.shown, null);
  assert.deepEqual(d.log.writes, []);
});

test('a call for the document\'s bytes alone leaves no refusal behind for a later save to find', async () => {
  const { savedPdfBytes } = await import('./saver.js');
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const { doc, cache } = open(opened, d);
  // The call fails, in either of the two ways a save is refused for …
  cache.delete(PATH);
  for (const failure of [new Error('changed-on-disk: content'), sourceFailure()]) {
    globalThis.__saverTest.impl.getPdfBytes = async () => { throw failure; };
    assert.equal(await savedPdfBytes(doc), null);
    assert.deepEqual(takeMessages(), [failure.message], 'reported as the failure of that call');
  }
  // … and a later save fails for a reason of its own: reported as that, with no question from the earlier call.
  cache.set(PATH, opened);
  delete globalThis.__saverTest.impl.getPdfBytes;
  d.log.denied.add(PATH);
  const { saved, shown } = await saveAnswering(doc, 'overwrite');
  assert.equal(saved, false);
  assert.equal(shown, null, 'no changed-on-disk question');
  assert.deepEqual(takeMessages(), ['The file is being used by another application. Please close it and try again.']);
  assert.deepEqual(d.log.writes, []);
});

// ── After a crash ─────────────────────────────────────────────────────────
// The markups come back from the recovery file onto the file as it is opened
// again. What the file held before the crash travels in the entry, so a file
// another program changed in between is still not written over.

async function crashAndRecover(opened, onDiskAfter, d) {
  const R = await import('../core/crash-recovery.js');
  const before = open(opened, d);
  const text = JSON.stringify(R.recoverySnapshot([before.doc]));
  // The crash: nothing in memory survives.
  I.forgetDiskIdentity(PATH);
  state.documents = [];
  // The app starts again and opens the drawing as the file is now (the loader records that) …
  const after = open(onDiskAfter, d);
  after.doc.annotations = [];
  after.doc.modified = false;
  // … and the user takes the offered markups back.
  const entry = R.parseRecovery(text).documents[0];
  const result = await R.applyRecoveredMarkups(after.doc, entry, { ensurePage: async () => {} });
  assert.equal(result.restored, 1);
  assert.equal(after.doc.modified, true);
  return after.doc;
}

test('crash, the file changed by another program, recover, save: refused, their file untouched', async () => {
  const opened = await sheet();
  const theirs = concat(opened, new TextEncoder().encode('\n% their markups, saved while this app was down\n'));
  const d = disk([[PATH, theirs]]);
  const doc = await crashAndRecover(opened, theirs, d);
  const { saved, shown } = await saveAnswering(doc, null);
  assert.equal(saved, false);
  assert.equal(shown.how, 'content');
  assert.deepEqual(d.log.writes, []);
  assert.equal(d.files.get(PATH), theirs);
});

test('crash, the file untouched, recover, save: saved without a question', async () => {
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const doc = await crashAndRecover(opened, opened, d);
  const { saved, shown } = await saveAnswering(doc, null);
  assert.equal(saved, true);
  assert.equal(shown, null);
  assert.deepEqual(d.log.writes, [{ path: PATH, how: 'whole, checked' }]);
});

test('an entry from a version before the identity was kept leaves the reopened file\'s own identity in place', async () => {
  const R = await import('../core/crash-recovery.js');
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const { doc } = open(opened, d);
  const entry = R.recoveryEntry(doc);
  assert.ok(I.isIdentity(entry.diskIdentity));
  delete entry.diskIdentity;
  await R.applyRecoveredMarkups(doc, entry, { ensurePage: async () => {} });
  assert.ok(I.matchesIdentity(I.diskIdentityOf(PATH), opened));
  // A damaged one is not taken either.
  await R.applyRecoveredMarkups(doc, { ...entry, diskIdentity: { length: 5, head: 'zz' } }, { ensurePage: async () => {} });
  assert.ok(I.matchesIdentity(I.diskIdentityOf(PATH), opened));
});

test('an appended save after an edit that changed the bytes in memory only writes the whole file, checked', async () => {
  // Find and replace puts edited bytes in the document's cache; the file on
  // disk is still the one that was opened, so this is not a changed file.
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const { doc, cache } = open(opened, d, { route: 'appended' });
  const edited = await PDFDocument.load(opened, { updateMetadata: false });
  edited.setTitle('edited in memory');
  cache.set(PATH, new Uint8Array(await edited.save({ useObjectStreams: false })));
  const { saved, shown } = await saveAnswering(doc, null);
  assert.equal(saved, true);
  assert.equal(shown, null);
  assert.deepEqual(d.log.writes, [{ path: PATH, how: 'whole, checked' }]);
});

test('the same edit, with the file also changed by someone else: refused', async () => {
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const { doc, cache } = open(opened, d, { route: 'appended' });
  const edited = await PDFDocument.load(opened, { updateMetadata: false });
  edited.setTitle('edited in memory');
  cache.set(PATH, new Uint8Array(await edited.save({ useObjectStreams: false })));
  const theirs = concat(opened, new Uint8Array([10, 37, 10]));
  d.files.set(PATH, theirs);
  const { saved, shown } = await saveAnswering(doc, null);
  assert.equal(saved, false);
  assert.equal(shown.how, 'content');
  assert.equal(d.files.get(PATH), theirs);
});

test('an appended save of a file the editor has no identity for is refused when the append does not fit', async () => {
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  const { doc } = open(opened, d, { route: 'appended' });
  I.forgetDiskIdentity(PATH);
  const theirs = concat(opened, new Uint8Array([10, 37, 10]));
  d.files.set(PATH, theirs);
  const { saved, shown } = await saveAnswering(doc, null);
  assert.equal(saved, false);
  assert.equal(shown.how, 'content');
  assert.equal(d.files.get(PATH), theirs);
  assert.deepEqual(d.log.writes, []);
});

test('Save As over another file the user chose is not checked against a file once open there', async () => {
  const opened = await sheet();
  const d = disk([[PATH, opened], [COPY, new Uint8Array([1, 2, 3])]]);
  const { doc } = open(opened, d);
  I.rememberDiskIdentity(COPY, new Uint8Array([9, 9, 9, 9]));
  try {
    assert.equal(await savePDF(COPY, { zonderHandtekeningVraag: true, becomesFile: true }, doc), true);
  } finally { I.forgetDiskIdentity(COPY); }
  assert.deepEqual(d.log.writes, [{ path: COPY, how: 'whole, unchecked' }]);
  assert.equal(d.files.get(PATH), opened);
});

// ── A tablet's save by range ────────────────────────────────────────────────
// The plugin compares the document with the staged copy the save appends to
// (DocumentPlugin.appendCommit, SourceIdentity) and refuses in the same words.

const URI = 'content://provider/document/E-101.pdf';

function openByRange(bytes, append) {
  const doc = { id: `range-${Math.random()}`, filePath: URI, fileName: 'E-101.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, annotations: [], pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
    undoStack: [{}], redoStack: [], savedUndoStackLength: 0, modified: true, _rangeSource: H.bytesSource(bytes, 'read-1') };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  const whole = () => { throw new Error('a save by range read or wrote the whole file'); };
  globalThis.__saverTest = { impl: {
    isMobile: () => true, isTauri: () => true,
    writeBinaryFileAtomic: whole, writeBinaryFile: whole, readBinaryFile: whole, appendBinaryFileAtomic: whole,
    mobileDocumentAppend: append,
    adoptSavedGeneration: async (d) => { d.pdfDoc = {}; },
    bevestigOpslaanMetHandtekeningen: async () => true,
    undoStackOf: (target) => target.undoStack,
    markDocumentSaved: (target) => { target.modified = false; },
  } };
  const live = state.documents[0];
  live.annotations = [createAnnotation({ type: 'box', page: 1, x: 30, y: 40, width: 50, height: 30,
    color: '#275ca1', strokeColor: '#275ca1', lineWidth: 2 })];
  return live;
}

test('save by range of a document another app changed: nothing replaces it; Overwrite anyway says so to the plugin', async () => {
  const opened = await sheet();
  const calls = [];
  let document = concat(opened, new TextEncoder().encode('\n% their markups\n'));
  const append = async (uri, token, increment, _check, { overwrite = false } = {}) => {
    calls.push({ uri, token, overwrite });
    if (!overwrite) throw new Error('changed-on-disk: content; the document was changed by another app since it was opened and was left as it was');
    document = concat(opened, increment);
    return { file: 'saved-1.pdf', size: document.length, token: 'saved-1', end: async () => {} };
  };
  const theirs = document;

  const doc = openByRange(opened, append);
  const cancelled = await saveAnswering(doc, null, { rangeSave: true });
  assert.equal(cancelled.saved, false);
  assert.deepEqual(takeMessages(), []);
  assert.deepEqual(cancelled.shown, { fileName: 'E-101.pdf', how: 'content', unsaved: 1 });
  assert.equal(document, theirs);
  assert.equal(doc.modified, true);
  assert.deepEqual(calls, [{ uri: URI, token: 'read-1', overwrite: false }]);

  const forced = await saveAnswering(doc, 'overwrite', { rangeSave: true });
  assert.equal(forced.saved, true);
  assert.deepEqual(calls.slice(1), [{ uri: URI, token: 'read-1', overwrite: false }, { uri: URI, token: 'read-1', overwrite: true }]);
  assert.deepEqual(document.subarray(0, opened.length), opened);
  assert.equal(doc.modified, false);
});

test('save by range of a document that is gone: asked, with Save a copy as the way to keep the work', async () => {
  const opened = await sheet();
  const doc = openByRange(opened, async () => { throw new Error('changed-on-disk: missing; the document is no longer there'); });
  const { saved, shown } = await saveAnswering(doc, null, { rangeSave: true });
  assert.equal(saved, false);
  assert.equal(shown.how, 'missing');
  assert.equal(doc.modified, true);
});
