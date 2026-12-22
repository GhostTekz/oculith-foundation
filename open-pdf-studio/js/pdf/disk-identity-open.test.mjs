// The loader records what a document's file holds when it reads it from the
// disk (disk-identity.js): the identity a later save checks the file against.
// The real loadPDF, reading through the platform's file read.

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
const I = await import('./disk-identity.js');

console.log = () => {};
console.info = () => {};
console.warn = () => {};
console.error = () => {};

async function sheet(title) {
  const lib = await PDFDocument.create({ updateMetadata: false });
  lib.addPage([612, 792]);
  lib.setTitle(title);
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

async function openFromDisk(path, bytes) {
  state.documents = [createDocument(path)];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  globalThis.__loaderTest = { impl: {
    isTauri: () => false,
    readBinaryFile: async (asked) => { assert.equal(asked, path); return bytes.slice(); },
    setViewMode: async () => { L.notePagePainted(doc); },
    showMessage: () => {},
  } };
  const quiet = console.error;
  console.error = () => {};
  try { await L.loadPDF(path, 0, null, { exactScopeGranted: true }); } finally { console.error = quiet; }
  assert.ok(doc.pdfDoc, 'the file opened');
  return doc;
}

async function close(doc) {
  L.cancelAnnotationLoading(doc);
  try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
  state.documents = [];
  L.clearCachedPdfBytes(doc.filePath);
}

test('opening a file records its identity; opening it again records the file as it is then', async () => {
  const path = '/sets/identity-open.pdf';
  const first = await sheet('as first opened');
  assert.equal(I.diskIdentityOf(path), null);
  let doc = await openFromDisk(path, first);
  assert.ok(I.matchesIdentity(I.diskIdentityOf(path), first), 'the identity of the bytes read');
  await close(doc);
  // Closed: nothing is kept of a file no open document saves to.
  assert.equal(I.diskIdentityOf(path), null);

  // A colleague saved it meanwhile; a reload reads their version, and the
  // next save is checked against that one.
  const theirs = await sheet('as a colleague saved it, with a longer title');
  doc = await openFromDisk(path, theirs);
  assert.ok(I.matchesIdentity(I.diskIdentityOf(path), theirs));
  assert.equal(I.matchesIdentity(I.diskIdentityOf(path), first), false);
  await close(doc);
});

test('a document opened from bytes the editor was handed for a file takes them for what the file holds', async () => {
  // Bytes a caller read from the file, or wrote to the app's own backing
  // file: a save writes back only over them (save-handed-bytes.test.mjs).
  const path = '/sets/identity-preloaded.pdf';
  state.documents = [createDocument(path)];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  globalThis.__loaderTest = { impl: { isTauri: () => false, setViewMode: async () => { L.notePagePainted(doc); }, showMessage: () => {} } };
  const quiet = console.error;
  console.error = () => {};
  const handed = await sheet('handed over');
  // pdf.js takes the buffer it is given: a copy, so the test keeps its own.
  try { await L.loadPDF(path, 0, handed.slice(), { exactScopeGranted: true }); } finally { console.error = quiet; }
  assert.ok(doc.pdfDoc);
  assert.ok(I.matchesIdentity(I.diskIdentityOf(path), handed), 'the identity of the bytes handed over');
  await close(doc);
  // A memory key (a print capture held in memory) is no file: nothing is recorded.
  const key = '__memory__capture-1';
  state.documents = [createDocument(key)];
  state.activeDocumentIndex = 0;
  const captured = state.documents[0];
  globalThis.__loaderTest.impl.setViewMode = async () => { L.notePagePainted(captured); };
  console.error = () => {};
  try { await L.loadPDF(key, 0, await sheet('captured'), { exactScopeGranted: true }); } finally { console.error = quiet; }
  assert.equal(I.diskIdentityOf(key), null);
  await close(captured);
});

test('a renamed file keeps its identity under the new name', () => {
  I.rememberDiskIdentity('/sets/before.pdf', new Uint8Array([1, 2, 3]));
  L.moveCachedPdfBytes('/sets/before.pdf', '/sets/after.pdf');
  assert.equal(I.diskIdentityOf('/sets/before.pdf'), null);
  assert.equal(I.diskIdentityOf('/sets/after.pdf').length, 3);
  I.forgetDiskIdentity('/sets/after.pdf');
});

test('closing everything forgets every file', () => {
  I.rememberDiskIdentity('/sets/one.pdf', new Uint8Array([1]));
  I.rememberDiskIdentity('/sets/two.pdf', new Uint8Array([2]));
  L.clearCachedPdfBytes();
  assert.equal(I.diskIdentityOf('/sets/one.pdf'), null);
  assert.equal(I.diskIdentityOf('/sets/two.pdf'), null);
});
