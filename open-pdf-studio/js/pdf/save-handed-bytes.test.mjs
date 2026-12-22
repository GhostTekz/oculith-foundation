// A document opened from bytes handed to the loader for a file (a caller that
// read the file itself, the app's own backing file of a new document) saves
// back over that file only while it still holds those bytes.
//
// The loader recorded no identity for handed bytes, so the first whole-file
// save to that file was not checked: a change another program made after the
// open was written over without a question.
//
// The real loadPDF and the real saver on real PDF bytes, against a disk that
// behaves as the native checked write does (save-changed-on-disk.test.mjs).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
  './own-catalog.js', './pdf-viewports.js', './markup-columns.js', '../core/document-name.js', './disk-identity.js',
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

const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { getDialogs, closeDialog } = await import('../solid/stores/dialogStore.js');
const I = await import('./disk-identity.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};
console.error = () => {};

const PATH = '/sets/E-101 power plan.pdf';

async function sheet(seed = 5) {
  const lib = await PDFDocument.create({ updateMetadata: false });
  const page = lib.addPage([612, 792]);
  page.node.set(lib.context.obj('Contents').constructor.of('Contents'),
    lib.context.register(lib.context.stream(H.noise(90_000, seed))));
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

/** The disk as the native side behaves (atomic_file.rs write_checked). */
function disk(initial) {
  const files = new Map(initial);
  const log = { writes: [] };
  return {
    files,
    log,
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

/** Open PATH from `handed` (as a caller that read the file passes them), then draw a markup. */
async function openHanded(handed, d) {
  state.documents = [createDocument(PATH)];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  globalThis.__loaderTest = { impl: {
    isTauri: () => false,
    readBinaryFile: async () => assert.fail('the file is not read: its bytes were handed over'),
    setViewMode: async () => { L.notePagePainted(doc); },
    showMessage: () => {},
  } };
  globalThis.__saverTest = { impl: {
    writeBinaryFileAtomic: d.writeBinaryFileAtomic,
    saveFileDialog: async () => null,
    bevestigOpslaanMetHandtekeningen: async () => true,
    opslaanAlsStandaardPad: (target) => target.filePath,
    undoStackOf: (target) => target.undoStack,
    markDocumentSaved: (target) => { target.modified = false; },
  } };
  // pdf.js takes the buffer it is given: the loader gets a copy.
  await L.loadPDF(PATH, 0, handed.slice(), { exactScopeGranted: true });
  assert.ok(doc.pdfDoc, 'the file opened');
  doc.annotations = [createAnnotation({ type: 'box', page: 1, x: 30, y: 40, width: 50, height: 30,
    color: '#275ca1', strokeColor: '#275ca1', lineWidth: 2 })];
  doc.annotations[0].id = 'fixed-markup-id-0001';
  doc._annotationPagesReady = new Set([1]);
  doc.modified = true;
  return doc;
}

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

test('opened from handed bytes, then the file changed by another program, save: refused, their file untouched', async () => {
  const opened = await sheet();
  const d = disk([[PATH, opened]]);
  try {
    const doc = await openHanded(opened, d);
    const theirs = H.concatBytes(opened, new TextEncoder().encode('\n% their markups\n'));
    d.files.set(PATH, theirs);
    const { saved, shown } = await saveAnswering(doc, null);
    assert.equal(saved, false);
    assert.equal(shown?.how, 'content', 'the changed-on-disk question');
    assert.deepEqual(d.log.writes, [], 'nothing was written');
    assert.equal(d.files.get(PATH), theirs);
    assert.equal(doc.modified, true);
    // Overwrite anyway still replaces it, as for any file.
    const again = await saveAnswering(doc, 'overwrite');
    assert.equal(again.saved, true);
    assert.deepEqual(d.log.writes, [{ path: PATH, how: 'whole, unchecked' }]);
  } finally {
    await closeAll();
  }
});

test('handed bytes that are not what the file holds: the first save asks instead of writing over the file', async () => {
  const onDisk = await sheet(7);
  const d = disk([[PATH, onDisk]]);
  try {
    const doc = await openHanded(await sheet(5), d);
    const { saved, shown } = await saveAnswering(doc, null);
    assert.equal(saved, false);
    assert.equal(shown?.how, 'content');
    assert.equal(d.files.get(PATH), onDisk);
  } finally {
    await closeAll();
  }
});

test('opened from handed bytes, the file untouched: saved unasked, the same bytes as a save with no check, and the next save too', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-19T10:00:00Z') });
  let drawn = 0;
  t.mock.method(globalThis.crypto, 'randomUUID', () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, '0')}`);
  const opened = await sheet();
  const results = [];
  for (const checkKnown of [true, false]) {
    const d = disk([[PATH, opened]]);
    try {
      const doc = await openHanded(opened, d);
      // The route before this change: no identity known.
      if (!checkKnown) I.forgetDiskIdentity(PATH);
      drawn = 0;
      const { saved, shown } = await saveAnswering(doc, null);
      assert.equal(saved, true);
      assert.equal(shown, null, 'no question for an unchanged file');
      assert.deepEqual(d.log.writes, [{ path: PATH, how: checkKnown ? 'whole, checked' : 'whole, unchecked' }]);
      results.push(d.files.get(PATH));
      if (checkKnown) {
        doc.annotations[0].color = '#a12727';
        doc.modified = true;
        const second = await saveAnswering(doc, null);
        assert.equal(second.saved, true);
        assert.equal(second.shown, null);
        assert.equal(d.log.writes.length, 2);
      }
    } finally {
      await closeAll();
    }
  }
  assert.ok(results[0].length > opened.length);
  assert.deepEqual(results[0], results[1], 'the check does not change what is written');
});
