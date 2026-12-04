// Shared save -> reopen helpers for the run round-trip tests (pipe, duct):
// the real saver on a stubbed file system, PDF.js plus the annotation
// converter to read the result back. Call installRunTestHooks() first.

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { PDFDocument, PDFName } from 'pdf-lib';

let m = null;

export async function installRunTestHooks() {
  if (m) return m;
  register('../core/app-test-hooks.mjs', import.meta.url);
  register('./saver-test-hooks.mjs', import.meta.url);
  const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
  installeerBrowserStubs();
  const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
  installeerCanvas();
  m = {
    ...(await import('../core/state.js')),
    ...(await import('./saver.js')),
    ...(await import('./loader/annotation-converter.js')),
    ...(await import('./loader/color-extraction.js')),
    ...(await import('../annotations/scale-region.js')),
    ...(await import('../annotations/measurement.js')),
    ...(await import('../annotations/measure-extras.js')),
    ...(await import('../tools/raceway/raceway-creator.js')),
  };
  return m;
}

export function openDocument(measureScale, annotations = []) {
  m.state.documents = [{ id: `run-rt-${Math.random()}`, filePath: 'C:/rw/input.pdf', pdfDoc: {},
    currentPage: 1, annotations, measureScale, pageRotations: {}, _annotationPagesReady: new Set([1]),
    textEdits: [] }];
  m.state.activeDocumentIndex = 0;
  m.state.preferences.measureScale = null;
  m.invalidateScaleRegionCache();
  return m.state.documents[0];
}

export async function save(bytes, annotations, measureScale) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  openDocument(measureScale, annotations);
  assert.equal(await m.savePDF('C:/rw/output.pdf', { zonderHandtekeningVraag: true }), true);
  return saved;
}

/** The run annotations of page 1 of `bytes`, as the editor opens them. */
export async function reopenRuns(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await m.extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const x = await m.convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (x) models.push(x);
    }
    return models.filter((x) => m.measureKindType(x) === 'measureRaceway');
  } finally {
    await task.destroy();
  }
}

/** The appearance streams (/AP /N, decoded text) of the runs in `bytes`. */
export async function runAppearances(bytes) {
  const doc = await PDFDocument.load(bytes);
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots'))).asArray().map((r) => doc.context.lookup(r));
  return annots.filter((d) => d.get(PDFName.of(m.MEASURE_EXTRA_KEY)) || d.get(PDFName.of(m.RUN_KEY))).map((d) => {
    const ap = doc.context.lookup(doc.context.lookup(d.get(PDFName.of('AP'))).get(PDFName.of('N')));
    return Buffer.from(ap.getContents()).toString('latin1');
  });
}

/** The stored run JSON of each run in `bytes`: { key, data } (key OPS_MeasureExtra or OPS_RunV1). */
export async function storedRunData(bytes) {
  const doc = await PDFDocument.load(bytes);
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots'))).asArray().map((r) => doc.context.lookup(r));
  const out = [];
  for (const d of annots) {
    for (const key of [m.RUN_KEY, m.MEASURE_EXTRA_KEY]) {
      const v = d.get(PDFName.of(key));
      if (v) { out.push({ key, data: JSON.parse(v.decodeText()), both: !!(d.get(PDFName.of(m.RUN_KEY)) && d.get(PDFName.of(m.MEASURE_EXTRA_KEY))) }); break; }
    }
  }
  return out;
}
