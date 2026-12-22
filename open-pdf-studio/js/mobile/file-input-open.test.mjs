// A drawing picked through the phone viewer's plain file input (the fallback
// when the system picker cannot be reached) has no path and no document the
// app could write back to: the input gives its bytes and a bare file name.
// Opened under that name, a plain Save wrote the whole file to a path made
// of the bare name, unchecked: never the user's file, and said nowhere. It
// opens as a copy now: Save asks where to save it (Save As), and the viewer
// says so once when it opens.
//
// The real openFileInputPick, the real loader and tab and the real saver.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('../pdf/saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js', 'js/ui/chrome/tabs.js'] } });
register('../pdf/loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
  './own-catalog.js', './pdf-viewports.js', './markup-columns.js', '../core/document-name.js', './disk-identity.js',
  './untitled-backing.js', '../ui/chrome/tabs.js',
] } });
const legacyPdfjs = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
const pdfjsForNode = `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(legacyPdfjs)}; export const GlobalWorkerOptions = {};`)}`;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) { return s === 'pdfjs-dist' ? { url: ${JSON.stringify(pdfjsForNode)}, shortCircuit: true } : n(s, c); }`)}`);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
globalThis.CustomEvent ??= class { constructor(type) { this.type = type; } };
document.dispatchEvent ??= () => true;
globalThis.window.addEventListener ??= () => {};
globalThis.window.removeEventListener ??= () => {};

const { state } = await import('../core/state.js');
const L = await import('../pdf/loader.js');
const { savePDF } = await import('../pdf/saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { openFileInputPick } = await import('./file-input-open.js');

console.log = () => {};
console.info = () => {};
console.warn = () => {};
console.error = () => {};

const NAME = 'E-101 power plan.pdf';
const BACKING = '/cache/untitled/opds-untitled-1766140800000-1.pdf';
const CHOSEN = 'content://provider/document/E-101 power plan (copy).pdf';

async function sheet() {
  const lib = await PDFDocument.create({ updateMetadata: false });
  lib.addPage([612, 792]);
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

/** The app around the picked file: the native side, the disk, the dialogs. */
function app() {
  const files = new Map();
  const log = { writes: [], asked: [], said: [], removed: [] };
  globalThis.window.__TAURI__ = {
    core: { invoke: async (command) => { if (command === 'create_untitled_pdf_backing') return BACKING; throw new Error(`unexpected ${command}`); } },
    path: {},
    fs: {
      writeFile: async (path, data) => { files.set(path, new Uint8Array(data)); },
      remove: async (path) => { log.removed.push(path); files.delete(path); },
    },
  };
  globalThis.__loaderTest = { impl: {
    isTauri: () => true,
    readBinaryFile: async () => assert.fail('the picked file has no path to read'),
    setViewMode: async () => { for (const doc of state.documents) L.notePagePainted(doc); },
    showMessage: () => {},
    getNextUntitledName: () => 'Untitled 1',
  } };
  globalThis.__saverTest = { impl: {
    writeBinaryFileAtomic: (path, data, { expect = null } = {}) => {
      files.set(path, data.slice());
      log.writes.push({ path, how: expect ? 'whole, checked' : 'whole, unchecked' });
      return true;
    },
    saveFileDialog: async (suggested) => { log.asked.push(suggested); return CHOSEN; },
    bevestigOpslaanMetHandtekeningen: async () => true,
    opslaanAlsStandaardPad: (target) => target.fileName,
    undoStackOf: (target) => target.undoStack,
    markDocumentSaved: (target) => { target.modified = false; },
  } };
  return { files, log };
}

const picked = (bytes) => ({ name: NAME, arrayBuffer: async () => bytes.slice().buffer });

async function closeAll() {
  for (const doc of state.documents) {
    L.cancelAnnotationLoading(doc);
    try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
  }
  state.documents = [];
  L.clearCachedPdfBytes();
  delete globalThis.window.__TAURI__;
}

test('a file from the plain file input opens as a copy, and says so once', async () => {
  const bytes = await sheet();
  const { log } = app();
  try {
    const doc = await openFileInputPick(picked(bytes), { inApp: true, say: (text) => log.said.push(text) });
    assert.ok(doc?.pdfDoc, 'the drawing opened');
    assert.equal(doc.fileName, NAME, 'under the picked name');
    assert.equal(doc.isUntitled, true, 'with no file of its own: Save asks where');
    assert.notEqual(doc.filePath, NAME, 'the bare name is no path');
    assert.equal(doc.modified, false, 'nothing is unsaved yet');
    assert.deepEqual(log.said, ['Opened as a copy: this file was picked without a place the app can save to. Save asks where to save a copy; the original stays as it is.']);
  } finally {
    await closeAll();
  }
});

test('Save of a file from the plain file input asks where to save a copy, and never writes a path made of the bare name', async () => {
  const bytes = await sheet();
  const { files, log } = app();
  try {
    const doc = await openFileInputPick(picked(bytes), { inApp: true, say: () => {} });
    doc.annotations = [createAnnotation({ type: 'box', page: 1, x: 30, y: 40, width: 50, height: 30,
      color: '#275ca1', strokeColor: '#275ca1', lineWidth: 2 })];
    doc._annotationPagesReady = new Set([1]);
    doc.modified = true;
    state.activeDocumentIndex = state.documents.indexOf(doc);
    const saved = await savePDF(null, { zonderHandtekeningVraag: true }, doc);
    assert.equal(saved, true);
    assert.deepEqual(log.asked, [NAME], 'Save As, suggesting the picked name');
    assert.deepEqual(log.writes.map((w) => w.path), [CHOSEN], 'written where the user chose');
    assert.equal(files.has(NAME), false, 'nothing under the bare name');
    assert.equal(doc.filePath, CHOSEN, 'the window continues on the saved copy');
    assert.deepEqual(log.removed, [BACKING], 'only the app\'s own backing file is removed');
    assert.equal((await PDFDocument.load(files.get(CHOSEN))).getPageCount(), 1);
  } finally {
    await closeAll();
  }
});

test('the browser build keeps opening the picked file under its name (its save is a download)', async () => {
  const bytes = await sheet();
  app();
  globalThis.__loaderTest.impl.isTauri = () => false;
  try {
    const doc = await openFileInputPick(picked(bytes), { inApp: false, say: () => assert.fail('nothing to say') });
    assert.ok(doc?.pdfDoc);
    assert.equal(doc.filePath, NAME);
    assert.equal(!!doc.isUntitled, false);
  } finally {
    await closeAll();
  }
});
