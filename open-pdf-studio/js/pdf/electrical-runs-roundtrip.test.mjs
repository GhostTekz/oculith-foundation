// Electrical runs on real PDF bytes (docs/reference/editor/raceways.md):
//   - migration: a file saved before wireway, the new tray styles and conduit
//     types (js/pdf/fixtures/raceways-before-mep.pdf, a synthetic sheet with
//     a tagged EMT run with conductors and marks, a ladder tray with a basket
//     branch and a true-size PVC run, on a /Rotate 90 cropped page) opens with
//     the same run objects, the same values and labels, and saves them back
//     unchanged;
//   - every new conduit type, every tray style and a wireway save and reopen
//     with their marks, supports and fittings on a rotated, cropped sheet.

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { register } from 'node:module';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { measureKindType, MEASURE_EXTRA_KEY } = await import('../annotations/measure-extras.js');
const { createRacewayAnnotation } = await import('../tools/raceway/raceway-creator.js');
const { CONDUIT_TYPE_IDS, TRAY_STYLES } = await import('../annotations/raceway.js');

const QUARTER_INCH = { pixelsPerUnit: 18, unit: 'ft' };
const FIXTURE = new URL('./fixtures/raceways-before-mep.pdf', import.meta.url);

function openDocument(measureScale, annotations = []) {
  state.documents = [{ id: `el-rt-${Math.random()}`, filePath: 'C:/rw/input.pdf', pdfDoc: {},
    currentPage: 1, annotations, measureScale, pageRotations: {}, _annotationPagesReady: new Set([1]),
    textEdits: [] }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

async function save(bytes, annotations, measureScale) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  openDocument(measureScale, annotations);
  assert.equal(await savePDF('C:/rw/output.pdf', { zonderHandtekeningVraag: true }), true);
  return saved;
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (m) models.push(m);
    }
    return models.filter((m) => measureKindType(m) === 'measureRaceway');
  } finally {
    await task.destroy();
  }
}

/** The stored run objects (/OPS_MeasureExtra rw) of a saved file, in page order. */
async function storedRuns(bytes) {
  const doc = await PDFDocument.load(bytes);
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots'))).asArray().map((r) => doc.context.lookup(r));
  return annots.map((d) => d.get(PDFName.of(MEASURE_EXTRA_KEY))).filter(Boolean)
    .map((v) => JSON.parse(v.decodeText()));
}

test('migration: runs saved before the MEP runs open, recompute and save back unchanged', async () => {
  const old = new Uint8Array(fs.readFileSync(FIXTURE));
  const before = await storedRuns(old);
  assert.equal(before.length, 4, 'the fixture holds four runs');
  const runs = await reopen(old);
  assert.equal(runs.length, 4);
  const byRid = new Map(before.map((d) => [d.rid, d]));
  for (const r of runs) {
    const d = before.find((x) => (x.rid ? x.rid === r.id : JSON.stringify(x.rw) === JSON.stringify(r.raceway)));
    assert.ok(d, `run ${r.id} is in the fixture`);
    assert.deepEqual(r.raceway, d.rw, 'the run object is unchanged');
  }
  // Recalculated with today's code: the same lengths, fittings, bends and labels.
  const texts = new Map(runs.map((r) => [r, r.measureText]));
  const values = new Map(runs.map((r) => [r, r.measureValue]));
  const fits = new Map(runs.map((r) => [r, JSON.stringify(r.measureFittings)]));
  openDocument(QUARTER_INCH, runs);
  recalculateAllMeasurements();
  for (const r of runs) {
    // The fill was saved with code tables; without any it is the same figure, marked an estimate.
    assert.equal(r.measureText.replace('Fill est. ', 'Fill '), texts.get(r), 'the label is unchanged');
    assert.ok(Math.abs(r.measureValue - values.get(r)) < 1e-6, 'the length is unchanged');
    assert.equal(JSON.stringify(r.measureFittings), fits.get(r), 'the fittings are unchanged');
  }
  const emt = runs.find((r) => r.raceway.tag === 'F-3');
  assert.match(emt.measureText, /^F-3 · .* · 3\/4" EMT · 2 × 90°, 1 × 90° up, 1 × pull box · Bends 90° \| 180° · Fill est\. 7% \(≤40%\)$/u);
  assert.equal(emt.measureHangers, 5, 'supports are new: 49.7 ft of EMT at 10 ft');
  // Saved again: the stored run objects are byte for byte the same.
  const resaved = await save(old, runs, QUARTER_INCH);
  const after = await storedRuns(resaved);
  assert.deepEqual(after.map((d) => JSON.stringify(d.rw)).sort(), before.map((d) => JSON.stringify(d.rw)).sort());
  assert.equal(byRid.size, 4);
});

test('every conduit type, every tray style and a wireway save and reopen on a rotated cropped sheet', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([792, 612]);
  page.setCropBox(20, 30, 760, 580);
  page.setRotation(degrees(90));
  openDocument(QUARTER_INCH);
  const made = [];
  CONDUIT_TYPE_IDS.forEach((conduitType, i) => {
    const y = 40 + i * 20;
    made.push(createRacewayAnnotation([{ x: 40, y }, { x: 340, y }, { x: 340, y: y + 10 }],
      { kind: 'conduit', conduitType, tradeSize: '1', marks: { 0: 'jbox', 2: 'down45' }, tag: `C-${i}` }, 1));
  });
  TRAY_STYLES.forEach((trayStyle, i) => {
    const y = 300 + i * 40;
    made.push(createRacewayAnnotation([{ x: 400, y }, { x: 700, y }],
      { kind: 'tray', trayStyle, marks: { 1: 'cap' }, ...(trayStyle === 'ladder' ? { loadDepthIn: 4, railIn: 6 } : {}) }, 1));
  });
  made.push(createRacewayAnnotation([{ x: 40, y: 400 }, { x: 300, y: 400 }, { x: 300, y: 560 }],
    { kind: 'wireway', wirewayType: 'gutter', widthIn: 8, heightIn: 8, hangerFt: 4, marks: { 2: 'up' } }, 1));
  const saved = await save(await source.save(), made, QUARTER_INCH);
  const back = await reopen(saved);
  assert.equal(back.length, made.length);
  for (const m of made) {
    const b = back.find((x) => JSON.stringify(x.raceway) === JSON.stringify(m.raceway));
    assert.ok(b, `${m.subject} reopens with the same run object`);
    assert.deepEqual(b.measureFittings, m.measureFittings, `${m.subject} fittings`);
    assert.equal(b.measureHangers, m.measureHangers, `${m.subject} supports`);
    assert.ok(Math.abs(b.points[0].x - m.points[0].x) < 0.01 && Math.abs(b.points[0].y - m.points[0].y) < 0.01, 'points in annotation space');
  }
  const gutter = back.find((x) => x.raceway.kind === 'wireway');
  assert.match(gutter.measureText, /8"×8" Gutter · 1 × 90°, 1 × 90° up$/u);
  assert.equal(gutter.measureHangers, Math.ceil(gutter.measureValue / 4 - 1e-9));
  const ent = back.find((x) => x.raceway.conduitType === 'ENT');
  assert.match(ent.measureText, /1" ENT · .*1 × 45° down, 1 × junction box/u);
  // Other viewers list the run under its size label (the Subject).
  const doc = await PDFDocument.load(saved);
  const subjects = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots'))).asArray()
    .map((r) => doc.context.lookup(r).get(PDFName.of('Subj'))?.decodeText?.()).filter(Boolean);
  assert.ok(subjects.includes('8"×8" Gutter'), `the Subject is the size label (${subjects.join(', ')})`);
});
