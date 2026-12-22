// The real save on a protected PDF (saver.js with saver/protected-save.js):
// a calibration and a length saved into a file encrypted with AES-256 whose
// permissions allow annotations come back encrypted with the same security,
// and read back with the same scale and value. A file whose permissions do
// not allow annotations is refused, and nothing is written.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { leesPdfViewports } = await import('./pdf-viewports.js');
const { paginaSchaal } = await import('../annotations/schaal-op-punt.js');
const { applyPageScale } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { readProtection, unlockProtection, loadDecrypted, loadReadable } = await import('./saver/protected-pdf.js');

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

function openDocument() {
  state.documents = [{ id: `protected-${Math.random()}`, filePath: '/drawings/protected.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations: [], measureScale: null,
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, selectedAnnotations: [] }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

async function save(bytes) {
  let saved = null;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  const ok = await savePDF('/drawings/output.pdf', { zonderHandtekeningVraag: true });
  return { ok, saved };
}

test('a calibration and a length saved into a protected file keep its protection and read back the same', async () => {
  const original = fixture('protected-annotate.pdf');
  const doc = openDocument();
  // 1/4" = 1'-0": 18 pt per foot.
  applyPageScale({ pixelsPerUnit: 18, unit: 'ft', method: 'ratio', scaleRatio: 48 }, [1]);
  // Two lengths: what they share in the saved file is encrypted once.
  doc.annotations.push({ id: 'len-1', type: 'measureDistance', page: 1, startX: 72, startY: 196, endX: 360, endY: 196,
    measureValue: 16, measureUnit: 'ft', measureText: "16'-0\"", color: '#ff0000', lineWidth: 1, opacity: 1 });
  doc.annotations.push({ id: 'len-2', type: 'measureDistance', page: 1, startX: 72, startY: 120, endX: 216, endY: 120,
    measureValue: 8, measureUnit: 'ft', measureText: "8'-0\"", color: '#ff0000', lineWidth: 1, opacity: 1 });
  const { ok, saved } = await save(original);
  assert.equal(ok, true);
  assert.ok(saved?.length > 0, 'written');

  const before = readProtection(await PDFDocument.load(original, { ignoreEncryption: true, throwOnInvalidObject: false }));
  const after = readProtection(await PDFDocument.load(saved, { ignoreEncryption: true }));
  assert.ok(after, 'still encrypted');
  for (const k of ['o', 'u', 'oe', 'ue', 'perms']) assert.deepEqual(after[k], before[k], k);
  assert.equal(after.p, before.p);
  assert.ok(!Buffer.from(saved).toString('latin1').includes("16'-0"), 'the length text is encrypted');

  // Read back through a decrypted copy: the page scale and the length.
  // As the app reads its markups and scales back on the next open (loader.js, pdf-lib-worker.js).
  const back = await loadReadable(saved, { updateMetadata: false });
  assert.equal(back.isEncrypted, false, 'read decrypted');
  const scale = paginaSchaal({ annotations: [], pdfViewports: leesPdfViewports(back), measureScale: null }, 1);
  assert.equal(scale.pixelsPerUnit, 18, 'exactly the scale set');
  assert.equal(scale.unit, 'ft');
  const annots = back.getPages()[0].node.lookup(PDFName.of('Annots'));
  const texts = annots.asArray().map((r) => back.context.lookup(r)).map((a) => a.lookup(PDFName.of('Contents'))?.decodeText?.());
  assert.ok(texts.some((t) => /16'-0"/.test(t || '')) && texts.some((t) => /8'-0"/.test(t || '')), JSON.stringify(texts));
  // An independent reader sees the same strings in every place.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false }).promise;
  const page = await pdf.getPage(1);
  const viaReader = (await page.getAnnotations()).map((a) => a.contentsObj?.str).filter(Boolean);
  assert.deepEqual(viaReader.sort(), texts.filter(Boolean).sort());
});

test('a protected file whose permissions do not allow annotations is refused and nothing is written', async () => {
  openDocument().annotations.push({ id: 'len-2', type: 'measureDistance', page: 1, startX: 72, startY: 196, endX: 360, endY: 196 });
  const { ok, saved } = await save(fixture('protected-no-annotate.pdf'));
  assert.equal(ok, false);
  assert.equal(saved, null);
});

// A save into a protected file is a full rewrite: a digital signature in it
// would no longer match its bytes. A protected file with a signed signature
// field (a /Sig value with /ByteRange and /Contents) is refused, nothing is
// written, and the message says why.
test('a protected file with a signature is refused and nothing is written', async () => {
  openDocument().annotations.push({ id: 'len-3', type: 'measureDistance', page: 1, startX: 72, startY: 196, endX: 360, endY: 196 });
  const { ok, saved } = await save(fixture('protected-signed.pdf'));
  assert.equal(ok, false);
  assert.equal(saved, null);
});

// The tablet's save by range never reaches the protected save: the range
// reader refuses a file whose trailer has /Encrypt (range-document.js), and
// the saver shows that refusal ("cannot be saved on a tablet … Save it on a
// computer"), writing nothing.
test('the save by range refuses a protected file before any protected save', async () => {
  const { openRangeSave } = await import('./saver/range-save.js');
  const H = await import('./range-save.testhulp.mjs');
  for (const name of ['protected-annotate.pdf', 'protected-signed.pdf', 'protected-aes128.pdf']) {
    assert.equal((await openRangeSave(H.bytesSource(fixture(name)))).reason, 'encrypted', name);
  }
});
