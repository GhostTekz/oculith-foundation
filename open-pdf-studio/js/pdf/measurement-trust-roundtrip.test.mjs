// Measurement trust through real PDF bytes: display precision and units
// change only what is shown (never the stored geometry or the computed
// value), repeated save and reopen does not drift, and the scale chosen for
// a measurement that crosses scales survives a save.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const {
  applyPageScale, chooseMeasurementScale, recalculateAllMeasurements, formatMeasurement,
} = await import('../annotations/measurement.js');
const { setMeasureDisplay } = await import('../annotations/measure-display-setting.js');
const { invalidateScaleRegionCache, createScaleRegion, pixelsPerUnitFor } = await import('../annotations/scale-region.js');
const { DISPLAY_UNITS, precisionOptions } = await import('../annotations/measure-precision.js');
const { AMBIGUOUS_MARK } = await import('../annotations/scale-crossing.js');

// 1/4" = 1'-0": 18 pt per foot.
const QUARTER_INCH = { pixelsPerUnit: pixelsPerUnitFor('1:48', 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:48' };
// Synthetic, unrounded geometry (no value sits on a display step).
const DIST = { startX: 101.123456789, startY: 202.987654321, endX: 433.314159265, endY: 377.271828182 };
const AREA = [{ x: 120.111111, y: 480.222222 }, { x: 333.333333, y: 470.777777 }, { x: 350.123123, y: 640.456456 }, { x: 140.987987, y: 655.555555 }];
const POLY = [{ x: 60.5432101, y: 700.0123456 }, { x: 260.9876543, y: 710.3333333 }, { x: 410.7070707, y: 760.1212121 }];

function openDocument(annotations = [], pageScales = { 1: { ...QUARTER_INCH } }) {
  state.documents = [{ id: `trust-${Math.random()}`, filePath: '/drawings/input.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, annotations, measureScale: null, pageScales, pageRotations: {},
    _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  invalidateScaleRegionCache();
  return state.documents[0];
}

function buildModels() {
  return [
    createAnnotation({ type: 'measureDistance', page: 1, ...DIST }),
    createAnnotation({ type: 'measureArea', page: 1, points: AREA.map(p => ({ ...p })) }),
    createAnnotation({ type: 'measurePerimeter', page: 1, points: POLY.map(p => ({ ...p })) }),
  ];
}

const geometry = (models) => JSON.stringify(models.map(m => (m.type === 'measureDistance'
  ? [m.startX, m.startY, m.endX, m.endY] : m.points.map(p => [p.x, p.y]))));
const values = (models) => models.map(m => m.measureValue);

async function save(bytes, doc) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('/drawings/output.pdf', { zonderHandtekeningVraag: true }), true);
  assert.ok(saved, 'the saver wrote PDF bytes');
  return saved;
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const pdfLibDoc = await PDFDocument.load(bytes.slice());
    const colors = await extractAnnotationColors(1, pdfLibDoc);
    const models = [];
    for (const annotation of await page.getAnnotations()) {
      const model = await convertPdfAnnotation(annotation, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (model && model.type?.startsWith('measure')) models.push(model);
    }
    const order = ['measureDistance', 'measureArea', 'measurePerimeter'];
    return models.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  } finally {
    await task.destroy();
  }
}

function maxDisplacement(a, b) {
  const pa = JSON.parse(geometry(a)).flat(2);
  const pb = JSON.parse(geometry(b)).flat(2);
  assert.equal(pa.length, pb.length);
  return Math.max(...pa.map((v, i) => Math.abs(v - pb[i])));
}

test('switching display units and precision changes only the text, never geometry or value', () => {
  const models = buildModels();
  const doc = openDocument(models);
  recalculateAllMeasurements();
  const g0 = geometry(models);
  const v0 = values(models);
  const texts = new Set();
  for (let round = 0; round < 3; round++) {
    for (const unit of DISPLAY_UNITS) {
      for (const option of precisionOptions('ft')) {
        applyPageScale({ ...QUARTER_INCH, precision: option.precision }, [1]);
        setMeasureDisplay({ unit, dual: round === 1 });
        assert.equal(geometry(models), g0, `geometry after ${unit} / ${option.value}`);
        assert.deepEqual(values(models), v0, `values after ${unit} / ${option.value}`);
        texts.add(models[0].measureText);
      }
    }
  }
  assert.ok(texts.size > 10, `the text did change with the display (${texts.size} variants)`);
  assert.equal(doc.pageScales[1].pixelsPerUnit, QUARTER_INCH.pixelsPerUnit, 'precision never touches the scale');
  // Back to the start: the same text as at first.
  applyPageScale({ ...QUARTER_INCH }, [1]);
  setMeasureDisplay({ unit: 'auto', dual: false });
  assert.equal(geometry(models), g0);
});

test('five saves and reopens move no endpoint by more than 0.01 pt and do not drift', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([612, 792]);
  page.setCropBox(18, 24, 576, 744);
  page.setRotation(degrees(90));
  let bytes = await source.save();
  const original = buildModels();
  let doc = openDocument(original);
  recalculateAllMeasurements();
  const v0 = values(original);
  let previous = original;
  for (let cycle = 1; cycle <= 5; cycle++) {
    // Display settings change between saves; the stored geometry must not care.
    setMeasureDisplay({ unit: DISPLAY_UNITS[cycle % DISPLAY_UNITS.length], dual: cycle % 2 === 0 });
    bytes = await save(bytes, doc);
    const reopened = await reopen(bytes);
    assert.equal(reopened.length, 3, `cycle ${cycle}: all three measurements reopen`);
    const fromOriginal = maxDisplacement(original, reopened);
    assert.ok(fromOriginal <= 0.01, `cycle ${cycle}: ${fromOriginal} pt from the original endpoints`);
    if (cycle > 1) {
      const drift = maxDisplacement(previous, reopened);
      assert.ok(drift <= 1e-9, `cycle ${cycle}: ${drift} pt drift from the previous reopen`);
    }
    doc = openDocument(reopened);
    recalculateAllMeasurements();
    values(reopened).forEach((v, i) => assert.ok(Math.abs(v - v0[i]) <= 1e-4 * Math.abs(v0[i]),
      `cycle ${cycle}: value ${v} vs ${v0[i]} (0.01 % gate)`));
    previous = reopened;
  }
});

test('the scale chosen for a crossing measurement survives save and reopen', async () => {
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const bytes = await source.save();
  const detail = createScaleRegion({ page: 1, x: 50, y: 50, width: 200, height: 200, scaleString: '1:20', units: 'mm', label: 'Detail 4' });
  const line = createAnnotation({ type: 'measureDistance', page: 1, startX: 100, startY: 100, endX: 400, endY: 100 });
  const mm100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm', method: 'ratio' };
  const doc = openDocument([detail, line], { 1: mm100 });
  recalculateAllMeasurements();
  assert.ok(line.measureText.endsWith(AMBIGUOUS_MARK), `marked before a choice: ${line.measureText}`);
  const ambiguousBytes = await save(bytes, doc);
  const [ambiguousReopened] = await reopen(ambiguousBytes);
  assert.ok(ambiguousReopened.measureText.endsWith(AMBIGUOUS_MARK), 'the marker is in the saved label');

  assert.equal(chooseMeasurementScale(line, 'page'), true);
  // The document's own markup took the choice (the save may have replaced the objects).
  const chosen = doc.annotations.find(a => a.id === line.id);
  assert.equal(chosen.measureScaleChoice.source, 'page');
  const chosenValue = chosen.measureValue;
  const savedBytes = await save(bytes, doc);
  const [reopened] = await reopen(savedBytes);
  assert.deepEqual(reopened.measureScaleChoice, chosen.measureScaleChoice);
  assert.ok(!reopened.measureText.includes(AMBIGUOUS_MARK), reopened.measureText);
  const reDoc = openDocument([createScaleRegion({ ...detail }), reopened], { 1: mm100 });
  reDoc.annotations[0].id = detail.id;
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  assert.ok(Math.abs(reopened.measureValue - chosenValue) <= 1e-6 * chosenValue);
  assert.equal(formatMeasurement({ value: 1, unit: 'mm', ambiguous: true }), `1 mm ${AMBIGUOUS_MARK}`);
});

test('a file saved before crossings were marked is relabelled when it is read', async () => {
  const { syncCrossingLabels } = await import('../annotations/measurement.js');
  const { neemEigenViewportsOver } = await import('../annotations/named-viewports.js');
  const { leesEigenViewports } = await import('./viewports-vp.js');
  const { leesPdfViewports } = await import('./pdf-viewports.js');
  const source = await PDFDocument.create();
  source.addPage([792, 612]);
  const mm100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm', method: 'ratio' };
  const detail = createScaleRegion({ page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' });
  const crossing = createAnnotation({ type: 'measureDistance', page: 1, startX: 150, startY: 150, endX: 330, endY: 150 });
  const inside = createAnnotation({ type: 'measureDistance', page: 1, startX: 110, startY: 110, endX: 290, endY: 240 });
  const doc = openDocument([detail, crossing, inside], { 1: mm100 });
  recalculateAllMeasurements();
  const saved = await save(await source.save(), doc);
  // As the editor before this change wrote it: the value, no marker.
  const old = await PDFDocument.load(saved);
  for (const ref of old.getPages()[0].node.lookup(PDFName.of('Annots')).asArray()) {
    const dict = old.context.lookup(ref);
    const contents = dict.get(PDFName.of('Contents'));
    if (contents && contents.decodeText?.() === '1270 (?)') dict.set(PDFName.of('Contents'), PDFString.of('1270'));
  }
  const bytes = await old.save();

  // Reopen as the loader does: markups first, then the file's scales and regions.
  const models = await reopen(bytes);
  const lib = await PDFDocument.load(bytes.slice());
  const reopened = openDocument(models, undefined);
  reopened.pageScales = undefined;
  reopened.pdfViewports = leesPdfViewports(lib);
  const [oldLine, plain] = reopened.annotations;
  assert.equal(oldLine.measureText, '1270', 'the file\'s label, as saved');
  assert.equal(syncCrossingLabels(reopened, models), 0, 'without its regions nothing crosses yet');
  assert.ok(neemEigenViewportsOver(reopened, leesEigenViewports(lib)) > 0, 'the region comes back');
  // (The region read back carries its display precision, so the digits may follow it.)
  assert.match(oldLine.measureText, /^1270(\.0+)? \(\?\)$/u, 'relabelled once the region is in');
  assert.ok(Math.abs(oldLine.measureValue - 1270) < 1e-6, 'the value is the one it always had');
  assert.equal(plain.measureText, '1567', 'a measurement inside one region keeps the file\'s label');
  // A page load after the regions (the other order) relabels too; a second pass changes nothing.
  oldLine.measureText = '1270';
  assert.equal(syncCrossingLabels(reopened, [oldLine]), 1);
  assert.match(oldLine.measureText, /^1270(\.0+)? \(\?\)$/u);
  assert.equal(syncCrossingLabels(reopened), 0);
});

test('a selected dimension changes from feet to inches independently and keeps its choice in PDF', async () => {
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const props = await import('../solid/stores/propertiesStore.js');
  const doc = openDocument([10, 50].map(y => createAnnotation({
    type: 'measureDistance', page: 1, startX: 20, endX: 236, startY: y, endY: y,
  })));
  recalculateAllMeasurements();
  setMeasureDisplay({ unit: 'ft' });
  const [a, b] = doc.annotations;
  const before = geometry(doc.annotations);
  props.storeShowProperties(a);
  props.updateAnnotProp('measureDisplayUnit', 'in');
  assert.deepEqual([a.measureText, b.measureText], ['144"', '12.00 ft']);
  assert.deepEqual([a.measureValue, a.measureUnit, a.measureScale], [12, 'ft', undefined]);
  assert.equal(doc.pageScales[1].pixelsPerUnit, QUARTER_INCH.pixelsPerUnit);
  assert.equal(geometry(doc.annotations), before);
  const models = await reopen(await save(await source.save(), doc));
  const first = models.find(m => m.measureDisplayUnit === 'in');
  assert.ok(first);
  assert.deepEqual([first.measureText, first.measureValue, first.measureUnit], ['144"', 12, 'ft']);
  openDocument(models);
  setMeasureDisplay({ unit: 'mm' });
  assert.equal(first.measureText, '144"');
  props.storeShowProperties(first);
  props.updateAnnotProp('measureDisplayUnit', 'auto');
  assert.equal(first.measureText, '3658 mm');
  assert.equal(first.measureDisplayUnit, undefined);
});

test('switching the status bar unit preserves an explicit scale and skips page points', () => {
  const doc = openDocument([
    createAnnotation({ type: 'measureDistance', page: 1, startX: 0, endX: 32, startY: 1, endY: 1,
      measureValue: 8, measureUnit: 'ft', measureScale: 0.25, measureText: '8 ft' }),
    createAnnotation({ type: 'measureDistance', page: 2, startX: 0, endX: 25, startY: 2, endY: 2,
      measureValue: 25, measureUnit: 'pt', measureText: 'Scale not set · 25 pt' }),
  ]);
  const [a, b] = doc.annotations;
  setMeasureDisplay({ unit: 'in' });
  assert.deepEqual([a.measureText, a.measureScale, a.measureUnit, a.measureValue], ['96"', 0.25, 'ft', 8]);
  assert.equal(b.measureText, 'Scale not set · 25 pt');
  setMeasureDisplay({ unit: 'auto' });
  assert.equal(a.measureText, '8.00 ft');
});

test('relabel saved file totals, rise/drop, and legacy geometry without rewriting quantities', () => {
  const doc = openDocument([
    createAnnotation({ type: 'measurePerimeter', page: 1, measureValue: 14, measureUnit: 'ft',
      measureText: 'A1', points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }],
      extMeasure: { xFactor: 1, xUnit: '′', distance: { unit: 'ft' }, labelText: 'A1', riseDrop: 2 } }),
    createAnnotation({ type: 'measureDistance', page: 1, startX: 0, startY: 0, endX: 216, endY: 0,
      measureText: '12 ft' }),
  ]);
  const [fileRun, legacy] = doc.annotations;
  const stored = values(doc.annotations);
  setMeasureDisplay({ unit: 'in' });
  assert.equal(fileRun.measureText, 'A1\rL = 168"\rRise/Drop = 24"');
  assert.equal(legacy.measureText, '144"');
  assert.deepEqual(values(doc.annotations), stored);
});

test('an inch label follows endpoint edits and page scale recalculation', async () => {
  const { refreshMeasuredValue } = await import('../annotations/transforms.js');
  const props = await import('../solid/stores/propertiesStore.js');
  const doc = openDocument([createAnnotation({
    type: 'measureDistance', page: 1, startX: 0, startY: 0, endX: 126, endY: 0,
  })]);
  const line = doc.annotations[0];
  recalculateAllMeasurements();
  props.storeShowProperties(line);
  props.updateAnnotProp('measureDisplayUnit', 'in');
  assert.equal(line.measureText, '84"');
  line.endX += 1.3125;
  refreshMeasuredValue(line);
  assert.equal(line.measureText, '84 7/8"');
  recalculateAllMeasurements();
  assert.equal(line.measureText, '84 7/8"');
  assert.equal(line.measureUnit, 'ft');
  assert.ok(Math.abs(line.measureValue * 12 - 84.875) < 1e-8);
});

test('existing feet-inch measurements switch to total inches and back across a PDF save without a page scale', async () => {
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const props = await import('../solid/stores/propertiesStore.js');
  const doc = openDocument([
    createAnnotation({ type: 'measureDistance', page: 1, startX: 10, startY: 20, endX: 90, endY: 20,
      measureScale: 0.125, measureUnit: '′', measureText: "10'-0\"" }),
    createAnnotation({ type: 'measureDistance', page: 1, startX: 10, startY: 50, endX: 220, endY: 50,
      measureValue: 10 + 1 / 24, measureUnit: 'FT', measureText: "10'-0 1/2\"" }),
  ], {});
  const before = geometry(doc.annotations);
  const stored = list => list.map(m => [m.measureUnit, m.measureValue, m.measureScale]);
  const quantities = stored(doc.annotations);
  for (const line of doc.annotations) {
    props.storeShowProperties(line);
    assert.equal(props.canShowMeasurementUnits(), true);
    assert.equal(props.updateAnnotProp('measureDisplayUnit', 'in'), true);
  }
  assert.deepEqual(doc.annotations.map(m => m.measureText), ['120"', '120 1/2"']);
  assert.deepEqual(stored(doc.annotations), quantities);
  const models = await reopen(await save(await source.save(), doc));
  const reopened = openDocument(models, {});
  assert.deepEqual(models.map(m => m.measureText), ['120"', '120 1/2"']);
  assert.deepEqual(stored(models), quantities);
  assert.equal(geometry(models), before);
  for (const line of reopened.annotations) {
    props.storeShowProperties(line);
    assert.equal(props.annotProps.measureDisplayUnit, 'in');
    props.updateAnnotProp('measureDisplayUnit', 'ft-in');
  }
  assert.deepEqual(models.map(m => m.measureText), ["10'-0\"", "10'-0 1/2\""]);
  assert.deepEqual(stored(models), quantities);
});

test('an imported distance with only a file scale uses that scale without creating a stored total', () => {
  const doc = openDocument([createAnnotation({
    type: 'measureDistance', page: 1, startX: 0, startY: 0, endX: 80, endY: 0, measureText: "10'-0\"",
    extMeasure: { xFactor: 0.125, xUnit: 'ft.', distance: { unit: 'ft.' } },
  })]);
  setMeasureDisplay({ unit: 'in' });
  const line = doc.annotations[0];
  assert.equal(line.measureText, '120"');
  assert.equal(line.measureValue, undefined);
  assert.equal(line.measureUnit, undefined);
  assert.equal(line.extMeasure.xUnit, 'ft.');
});

test('a custom length caption displays the stored total even after the page scale changed or went away', () => {
  for (const pageScales of [{}, { 1: { ...QUARTER_INCH } }]) {
    const doc = openDocument([createAnnotation({
      type: 'measureDistance', page: 1, startX: 0, startY: 0, endX: 80, endY: 0,
      measureValue: 10, measureUnit: 'ft', measureText: "10'-0\" · Slope 75%",
      measureCaption: ['length', 'slope'], measureSlope: 75, measureSlopeMode: 'grade', measureBaseValue: 8,
    })], pageScales);
    const line = doc.annotations[0];
    setMeasureDisplay({ unit: 'in' });
    assert.equal(line.measureText, '120" · Slope 75%');
    assert.deepEqual([line.measureValue, line.measureUnit, line.measureBaseValue], [10, 'ft', 8]);
    setMeasureDisplay({ unit: 'ft-in' });
    assert.equal(line.measureText, "10'-0\" · Slope 75%");
  }
});
