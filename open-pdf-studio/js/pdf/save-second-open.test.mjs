// Opening a file that an open tab saves to, while that tab works on a working
// copy of it (after a page edit: the tab shows the copy and Save writes the
// real file, page-manager.js), shows that tab. The file is not opened a
// second time.
//
// Opened a second time, the new tab's read recorded the file as it was then
// (disk-identity.js keeps one identity per path), so the first tab's save was
// checked against that later moment: a change another program made in
// between was written over without a question. And two tabs saving to one
// file write over each other's saves the same way.
//
// The real createTab, the real loadPDF and the real saver on real PDF bytes,
// against a disk that behaves as the native checked write does (see
// save-changed-on-disk.test.mjs).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js', 'js/ui/chrome/tabs.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
  './own-catalog.js', './pdf-viewports.js', './markup-columns.js', '../core/document-name.js', './disk-identity.js',
  './queued-load.js',
] } });
const legacyPdfjs = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
const pdfjsForNode = `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(legacyPdfjs)}; export const GlobalWorkerOptions = {};`)}`;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) { return s === 'pdfjs-dist' ? { url: ${JSON.stringify(pdfjsForNode)}, shortCircuit: true } : n(s, c); }`)}`);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
globalThis.CustomEvent ??= class { constructor(type) { this.type = type; } };
document.dispatchEvent ??= () => true;

const { state, findDocumentByPath } = await import('../core/state.js');
const L = await import('./loader.js');
const { createTab } = await import('../ui/chrome/tabs.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { getDialogs, closeDialog } = await import('../solid/stores/dialogStore.js');
const I = await import('./disk-identity.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};
console.error = () => {};

const REAL = '/sets/E-101 power plan.pdf';
const WORKING = '/cache/opds-edit-1766140800000-1.pdf';

async function sheet(pages = 1) {
  const lib = await PDFDocument.create({ updateMetadata: false });
  for (let i = 0; i < pages; i++) {
    const page = lib.addPage([612, 792]);
    page.node.set(lib.context.obj('Contents').constructor.of('Contents'),
      lib.context.register(lib.context.stream(H.noise(90_000, 5 + i))));
  }
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

/** The disk as the native side behaves (atomic_file.rs write_checked), and what was read from it. */
function disk(initial) {
  const files = new Map(initial);
  const log = { writes: [], reads: [] };
  return {
    files,
    log,
    read: async (path) => { log.reads.push(path); const held = files.get(path); return held ? held.slice() : null; },
    writeBinaryFileAtomic: (path, data, { expect = null } = {}) => {
      const held = files.get(path);
      if (expect) {
        if (held === undefined) throw new Error('changed-on-disk: missing');
        if (!I.matchesIdentity(expect, held)) throw new Error('changed-on-disk: content');
      }
      files.set(path, data.slice());
      log.writes.push({ path, how: expect ? 'whole, checked' : 'whole, unchecked' });
      return true;
    },
  };
}

function wire(d) {
  globalThis.__loaderTest = { impl: {
    isTauri: () => false,
    readBinaryFile: (path) => d.read(path),
    setViewMode: async () => { for (const doc of state.documents) L.notePagePainted(doc); },
    showMessage: () => {},
  } };
  globalThis.__saverTest = { impl: {
    writeBinaryFileAtomic: d.writeBinaryFileAtomic,
    saveFileDialog: async () => null,
    bevestigOpslaanMetHandtekeningen: async () => true,
    opslaanAlsStandaardPad: (target) => target.saveTargetPath || target.filePath,
    undoStackOf: (target) => target.undoStack,
    markDocumentSaved: (target) => { target.modified = false; },
  } };
}

/** Open `path` the way the open routes do (createTab, then a load only for a tab that needs one). */
async function openByPath(path) {
  const { index } = createTab(path, false);
  state.activeDocumentIndex = index;
  await L.loadPDFIfNeeded(path, index);
  return state.documents[index];
}

/**
 * The tab after a page edit, as page-manager.js leaves it: it shows a working
 * copy of the edited bytes, Save writes the real file, and the real file's
 * identity is the one recorded when it was opened.
 */
function afterPageEdit(doc, edited) {
  L.setCachedPdfBytes(WORKING, edited);
  doc.filePath = WORKING;
  doc._renderTemp = true;
  doc.saveTargetPath = REAL;
  doc.isUntitled = false;
  doc.annotations = [createAnnotation({ type: 'box', page: 1, x: 30, y: 40, width: 50, height: 30,
    color: '#275ca1', strokeColor: '#275ca1', lineWidth: 2 })];
  doc.annotations[0].id = 'fixed-markup-id-0001';
  doc._annotationPagesReady = new Set([1]);
  doc.modified = true;
}

/** Answer the changed-on-disk dialog when it opens: what it showed, or null if it never opened. */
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

async function saveAnswering(doc, choice) {
  const dialog = answerDialog(choice);
  try {
    state.activeDocumentIndex = state.documents.indexOf(doc);
    const saved = await savePDF(null, { zonderHandtekeningVraag: true }, doc);
    dialog.stop();
    return { saved, shown: await dialog.shown };
  } finally {
    dialog.stop();
  }
}

async function closeAll() {
  for (const doc of state.documents) {
    L.cancelAnnotationLoading(doc);
    try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
  }
  state.documents = [];
  L.clearCachedPdfBytes();
}

test('opening the file a tab on a working copy saves to shows that tab: no second tab, no second read', async () => {
  const opened = await sheet();
  const d = disk([[REAL, opened]]);
  wire(d);
  try {
    const first = await openByPath(REAL);
    assert.ok(first.pdfDoc, 'the file opened');
    afterPageEdit(first, await sheet(2));
    d.log.reads.length = 0;

    const again = await openByPath(REAL);
    assert.equal(again, first, 'the tab that saves to the file');
    assert.equal(state.documents.length, 1);
    assert.deepEqual(d.log.reads, [], 'the file was not read again');
    assert.equal(first.filePath, WORKING, 'the tab still shows its working copy');
    assert.equal(first.modified, true, 'its unsaved work is untouched');
    assert.ok(I.matchesIdentity(I.diskIdentityOf(REAL), opened), 'the file is still known as it was opened');
    // A tab that shows the path itself is still found first.
    assert.equal(findDocumentByPath(WORKING), 0);
  } finally {
    await closeAll();
  }
});

test('a change another program made after the page edit is not written over by the tab\'s save, after the file was opened again', async () => {
  const opened = await sheet();
  const d = disk([[REAL, opened]]);
  wire(d);
  try {
    const first = await openByPath(REAL);
    afterPageEdit(first, await sheet(2));
    // A colleague saves the file meanwhile.
    const theirs = H.concatBytes(opened, new TextEncoder().encode('\n% their markups\n'));
    d.files.set(REAL, theirs);
    // The user opens it again (Open, recent files, drag and drop: createTab).
    await openByPath(REAL);
    const { saved, shown } = await saveAnswering(first, null);
    assert.equal(saved, false);
    assert.equal(shown?.how, 'content', 'the changed-on-disk question');
    assert.deepEqual(d.log.writes, [], 'nothing was written');
    assert.equal(d.files.get(REAL), theirs, 'their file is as they left it');
    assert.equal(first.modified, true);
  } finally {
    await closeAll();
  }
});

test('nobody changed the file: the tab\'s save after opening it again writes as before, the same bytes as without the second open', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-19T10:00:00Z') });
  let drawn = 0;
  t.mock.method(globalThis.crypto, 'randomUUID', () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, '0')}`);
  const opened = await sheet();
  const edited = await sheet(2);
  const results = [];
  for (const openAgain of [false, true]) {
    const d = disk([[REAL, opened]]);
    wire(d);
    try {
      const first = await openByPath(REAL);
      afterPageEdit(first, edited);
      if (openAgain) await openByPath(REAL);
      drawn = 0;
      const { saved, shown } = await saveAnswering(first, null);
      assert.equal(saved, true, `saved (opened again: ${openAgain})`);
      assert.equal(shown, null, 'no question for an unchanged file');
      assert.deepEqual(d.log.writes, [{ path: REAL, how: 'whole, checked' }]);
      results.push(d.files.get(REAL));
    } finally {
      await closeAll();
    }
  }
  assert.ok(results[0].length > opened.length);
  assert.deepEqual(results[1], results[0], 'byte for byte the same file');
});

test('a route that loads the file straight into that tab (the reload after an export over it) leaves the tab as it is', async () => {
  const opened = await sheet();
  const d = disk([[REAL, opened]]);
  wire(d);
  try {
    const first = await openByPath(REAL);
    const pdfDoc = first.pdfDoc;
    afterPageEdit(first, await sheet(2));
    // An export wrote the file; the export then opens its result (exporter.js, pdfx-export.js).
    const exported = await sheet(3);
    d.files.set(REAL, exported);
    d.log.reads.length = 0;
    const { index } = createTab(REAL, false);
    assert.equal(state.documents[index], first);
    await L.loadPDF(REAL, index);
    assert.deepEqual(d.log.reads, [], 'not read into the tab');
    assert.equal(first.pdfDoc, pdfDoc, 'the tab keeps its document');
    assert.equal(first.filePath, WORKING, 'and its working copy: the file never passes for one');
    assert.equal(first.annotations.length, 1, 'and its unsaved markups');
    // Its save does not write over what the export wrote unasked.
    const { saved, shown } = await saveAnswering(first, null);
    assert.equal(saved, false);
    assert.equal(shown?.how, 'content');
    assert.equal(d.files.get(REAL), exported);
  } finally {
    await closeAll();
  }
});
