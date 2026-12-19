// Test help: an area markup through the real saver and the real page read
// (PDF.js and the pdf-lib extraction), on generated pages. Importing this
// module sets up the browser stand-ins the saver needs.

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { PDFArray, PDFDocument, PDFName, PDFNumber, decodePDFRawStream, degrees } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
export const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
export const { createAnnotation } = await import('../annotations/factory.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

console.log = () => {};
export const N = (s) => PDFName.of(s);

/** One page 842 x 1191; `crop`: an offset CropBox. */
export async function sheet({ rotation = 0, crop = false, userUnit = 1 } = {}) {
  const lib = await PDFDocument.create();
  const page = lib.addPage([842, 1191]);
  if (rotation) page.setRotation(degrees(rotation));
  if (crop) page.setCropBox(20, 30, 800, 1100);
  if (userUnit !== 1) page.node.set(N('UserUnit'), PDFNumber.of(userUnit));
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

const documentOf = (annotations, extra = {}) => ({ id: `area-${Math.random()}`, filePath: 'C:/area/in.pdf', pdfDoc: {},
  currentPage: 1, annotations, pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [], ...extra });

/** `annotations` saved over `bytes` as a whole new file. */
export async function save(bytes, annotations, documentExtra = {}) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  state.documents = [documentOf(annotations, documentExtra)];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/area/out.pdf', { zonderHandtekeningVraag: true }), true);
  return new Uint8Array(saved);
}

/**
 * `annotations` saved over `bytes` by the appended route: the file as it
 * was, with one more revision after it. A whole-file write fails the test.
 */
export async function saveAppended(bytes, annotations) {
  let saved = null;
  const whole = () => { throw new Error('the save wrote the whole file, not an appended revision'); };
  const before = state.preferences;
  state.preferences = { ...(before || {}), incrementalSave: true };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    nativePathAccess: () => true,
    writeBinaryFile: whole,
    writeBinaryFileAtomic: whole,
    appendBinaryFileAtomic: (_p, base, revision) => {
      saved = new Uint8Array(base.length + revision.length);
      saved.set(base);
      saved.set(revision, base.length);
    },
    adoptSavedGeneration: async (doc) => { doc.pdfDoc = {}; },
  } };
  state.documents = [documentOf(annotations)];
  state.activeDocumentIndex = 0;
  try {
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
  } finally {
    state.preferences = before;
  }
  assert.ok(saved, 'an appended revision was written');
  return saved;
}

/** The models of page 1, and `toApp`: a point of the page as the file holds it, in the editor's coordinates. */
export async function reopen(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  try {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, viewport, new Map(), colors);
      if (m) models.push(m);
    }
    return { models, toApp: (x, y) => viewport.convertToViewportPoint(x, y) };
  } finally {
    await task.destroy();
  }
}

/** The annotation dictionaries of page 1 of `bytes`. */
export async function dicts(bytes) {
  const lib = await PDFDocument.load(bytes);
  return lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => lib.context.lookup(ref));
}

/** The numbers of array `key` of `dict` (an array of arrays as arrays), or undefined. */
export function numbers(dict, key) {
  const arr = dict.lookup(N(key));
  return arr instanceof PDFArray
    ? arr.asArray().map((v) => (v instanceof PDFArray ? v.asArray().map((w) => w.asNumber()) : v.asNumber()))
    : undefined;
}

/** The points of a flat coordinate list. */
export const pairs = (flat) => flat.reduce((out, v, i) => (i % 2 ? (out[out.length - 1].y = v, out) : [...out, { x: v, y: 0 }]), []);

/** The text of a string key of `dict`, or undefined. */
export function text(dict, key) {
  const value = dict.lookup(N(key));
  return value && typeof value.decodeText === 'function' ? value.decodeText() : undefined;
}

/** The operators of the appearance of `dict`. */
export function appearanceOps(dict) {
  const stream = dict.lookup(N('AP')).lookup(N('N'));
  return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
}

/** The area of the polygon through `points`, straight edges (the shoelace formula). */
export function polygonArea(points) {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}
