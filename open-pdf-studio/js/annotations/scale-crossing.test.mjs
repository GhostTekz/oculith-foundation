import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { degrees, PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { state } = await import('../core/state.js');
const {
  calculateArea, calculateDistance, calculatePerimeter, chooseMeasurementScale, formatMeasurement,
  measurementScaleOf, recalculateAllMeasurements,
} = await import('./measurement.js');
const { createScaleRegion, invalidateScaleRegionCache, pixelsPerUnitFor } = await import('./scale-region.js');
const {
  AMBIGUOUS_MARK, crossingScale, crossingWarning, pointsPerMetre, sameScale, scaleOptionLabel,
} = await import('./scale-crossing.js');
const { measureExtrasFromJson, measureExtrasToJson } = await import('./measure-extras.js');
const { viewportNaarPagina, viewportNaarScherm } = await import('../pdf/weergave-rotatie.js');
const { createAnnotation } = await import('./factory.js');

// Page scale 1:100 in mm: 72 / 2540 pt per mm.
const PAGE_100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm' };
const close = (a, b, rel = 1e-12) => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${a} != ${b}`);

function openDoc({ pageScale = PAGE_100, annotations = [], pageDims } = {}) {
  const doc = {
    id: `crossing-${Math.random()}`, currentPage: 1, annotations,
    pageScales: pageScale ? { 1: { ...pageScale, method: 'ratio' } } : {},
    measureScale: null, pageRotations: {},
    pageDims: pageDims || { 1: { widthPt: 800, heightPt: 600, offsetXPt: 0, offsetYPt: 0, rotation: 0 } },
  };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  state.preferences.measureRounding = undefined;
  invalidateScaleRegionCache();
  return doc;
}

function region(props) {
  return createScaleRegion({ page: 1, units: 'mm', ...props });
}

test('the scale of a scale is compared physically, across units', () => {
  const mm = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm' };
  const m = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'm'), unit: 'm' };
  const ft = { pixelsPerUnit: pixelsPerUnitFor('1:48', 'ft'), unit: 'ft' };
  assert.ok(sameScale(mm, m), '1:100 in mm and in m are one drawing scale');
  assert.ok(!sameScale(mm, ft));
  assert.ok(!sameScale(mm, { pixelsPerUnit: 1, unit: 'pt', calibrated: false }));
  assert.ok(sameScale({ unit: 'pt', calibrated: false }, { pixelsPerUnit: 1, unit: 'pt', calibrated: false }));
  close(pointsPerMetre(mm), 72 / 2.54);
});

test('a length inside one region keeps that region\'s scale, with no warning', () => {
  const detail = region({ x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', label: 'Detail 3' });
  openDoc({ annotations: [detail] });
  const d = calculateDistance(120, 120, 280, 230, 1);
  close(d.value, Math.hypot(160, 110) / pixelsPerUnitFor('1:20', 'mm'));
  assert.equal(d.crossing, undefined);
  assert.equal(d.ambiguous, undefined);
  assert.ok(!formatMeasurement(d).includes(AMBIGUOUS_MARK));
});

test('a length crossing from a region onto the page is ambiguous until a scale is picked', () => {
  const detail = region({ x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', label: 'Detail 3' });
  const doc = openDoc({ annotations: [detail] });
  // From inside the detail (midpoint inside it too) to the plan on the right.
  const d = calculateDistance(150, 150, 330, 150, 1);
  assert.equal(d.crossing, true);
  assert.equal(d.ambiguous, true);
  // The value is still the midpoint's (the detail's) until a choice is made.
  close(d.value, 180 / pixelsPerUnitFor('1:20', 'mm'));
  assert.ok(formatMeasurement(d).endsWith(` ${AMBIGUOUS_MARK}`), formatMeasurement(d));

  const line = createAnnotation({ type: 'measureDistance', page: 1, startX: 150, startY: 150, endX: 330, endY: 150 });
  doc.annotations.push(line);
  recalculateAllMeasurements();
  assert.ok(line.measureText.endsWith(AMBIGUOUS_MARK), line.measureText);
  const resolved = measurementScaleOf(line);
  assert.deepEqual(resolved.options.map((o) => o.id), [`region:${detail.id}`, 'page']);
  const warning = crossingWarning(resolved);
  assert.match(warning, /Detail 3 \(1:20\)/u);
  assert.match(warning, /Page scale \(1:100\)/u);

  // Pick the page scale: stored on the markup, the value follows, no marker.
  assert.equal(chooseMeasurementScale(line, 'page'), true);
  assert.deepEqual(line.measureScaleChoice.source, 'page');
  close(line.measureValue, 180 / PAGE_100.pixelsPerUnit);
  assert.ok(!line.measureText.includes(AMBIGUOUS_MARK), line.measureText);
  assert.match(crossingWarning(measurementScaleOf(line)), /uses Page scale \(1:100\), as chosen/u);

  // Pick the detail: its own value.
  assert.equal(chooseMeasurementScale(line, `region:${detail.id}`), true);
  close(line.measureValue, 180 / pixelsPerUnitFor('1:20', 'mm'));

  // The chosen region's scale changes: the choice still names the region.
  detail.scaleString = '1:25';
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  close(line.measureValue, 180 / pixelsPerUnitFor('1:25', 'mm'));
  assert.ok(!line.measureText.includes(AMBIGUOUS_MARK));

  // The chosen region is deleted: the line no longer crosses (all on the page).
  doc.annotations.splice(doc.annotations.indexOf(detail), 1);
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  close(line.measureValue, 180 / PAGE_100.pixelsPerUnit);
  assert.ok(!line.measureText.includes(AMBIGUOUS_MARK));
});

test('a page-scale choice no longer applies once the page scale changes', () => {
  const detail = region({ x: 100, y: 100, width: 200, height: 150, scaleString: '1:20' });
  const doc = openDoc({ annotations: [detail] });
  const line = createAnnotation({ type: 'measureDistance', page: 1, startX: 150, startY: 150, endX: 330, endY: 150 });
  doc.annotations.push(line);
  recalculateAllMeasurements();
  chooseMeasurementScale(line, 'page');
  doc.pageScales = { 1: { pixelsPerUnit: pixelsPerUnitFor('1:50', 'mm'), unit: 'mm', method: 'ratio' } };
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  assert.ok(line.measureText.endsWith(AMBIGUOUS_MARK),
    'a different page scale is not the scale the user picked: ambiguous again');
});

test('a polyline and an area crossing two regions list both, and the page when a vertex is outside', () => {
  const left = region({ x: 0, y: 0, width: 200, height: 300, scaleString: '1:50', label: 'Section A' });
  const right = region({ x: 200, y: 0, width: 200, height: 300, scaleString: '1:20', label: 'Section B' });
  openDoc({ annotations: [left, right] });
  const across = [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 250, y: 50 }, { x: 350, y: 50 }];
  const perim = calculatePerimeter(across, 1);
  assert.equal(perim.ambiguous, true);
  assert.equal(perim.scaleOptions.length, 2);

  // Three regions' worth: one vertex out on the page.
  const area = calculateArea([{ x: 50, y: 50 }, { x: 350, y: 50 }, { x: 350, y: 250 }, { x: 50, y: 500 }], undefined, 1);
  assert.equal(area.ambiguous, true);
  assert.equal(area.scaleOptions.length, 3);
  assert.ok(formatMeasurement(area).endsWith(AMBIGUOUS_MARK));

  // A hole that reaches into the other region counts too.
  const inLeft = [{ x: 10, y: 10 }, { x: 190, y: 10 }, { x: 190, y: 290 }, { x: 10, y: 290 }];
  assert.equal(calculateArea(inLeft, undefined, 1).crossing, undefined);
  const hole = [{ x: 150, y: 100 }, { x: 250, y: 100 }, { x: 250, y: 150 }];
  assert.equal(calculateArea(inLeft, [hole], 1).ambiguous, true);
});

test('two regions with the same scale are not a crossing', () => {
  const a = region({ x: 0, y: 0, width: 200, height: 300, scaleString: '1:20', units: 'mm' });
  const b = region({ x: 200, y: 0, width: 200, height: 300, scaleString: '1:20', units: 'cm' });
  openDoc({ annotations: [a, b] });
  const d = calculateDistance(100, 100, 300, 100, 1);
  assert.equal(d.crossing, undefined);
});

test('a region nested in a region: inner wins inside it, a length leaving it crosses', () => {
  const outer = region({ x: 0, y: 0, width: 400, height: 400, scaleString: '1:50', label: 'Plan' });
  const inner = region({ x: 100, y: 100, width: 100, height: 100, scaleString: '1:10', label: 'Detail' });
  openDoc({ annotations: [outer, inner] });
  const inside = calculateDistance(110, 110, 190, 190, 1);
  assert.equal(inside.crossing, undefined);
  close(inside.value, Math.hypot(80, 80) / pixelsPerUnitFor('1:10', 'mm'));
  const outward = calculateDistance(150, 150, 350, 150, 1);
  assert.equal(outward.ambiguous, true);
  const labels = outward.scaleOptions.map((s) => scaleOptionLabel(s));
  // The midpoint (250, 150) is in the plan, the start in the detail.
  assert.deepEqual(labels, ['Plan (1:50)', 'Detail (1:10)'], 'the reference point first, then the vertices');
  // Inside the outer region only: no crossing with the page outside it.
  assert.equal(calculateDistance(250, 250, 350, 350, 1).crossing, undefined);
});

test('an uncalibrated page around a region: the page part is named as having no scale', () => {
  const detail = region({ x: 100, y: 100, width: 100, height: 100, scaleString: '1:20', label: 'Detail' });
  openDoc({ pageScale: null, annotations: [detail] });
  const d = calculateDistance(150, 150, 400, 150, 1);
  assert.equal(d.ambiguous, true);
  assert.deepEqual(d.scaleOptions.map((s) => scaleOptionLabel(s)), ['No scale set', 'Detail (1:20)']);
});

test('a crossing area whose centroid falls in a small region that no vertex is in is ambiguous', () => {
  const detail = region({ x: 180, y: 180, width: 40, height: 40, scaleString: '1:5' });
  openDoc({ annotations: [detail] });
  const square = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 }];
  const area = calculateArea(square, undefined, 1);
  assert.equal(area.ambiguous, true, 'the centroid alone must not give the whole area the detail\'s scale');
});

test('a rotated, cropped page: the crossing is found in page space after both rotations', async () => {
  const crop = { x: 81, y: 47, width: 360, height: 260 };
  const source = await PDFDocument.create();
  const page = source.addPage([700, 600]);
  page.setCropBox(crop.x, crop.y, crop.width, crop.height);
  page.setRotation(degrees(90));
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(await source.save()), isEvalSupported: false, verbosity: 0 });
  try {
    const readPage = await (await task.promise).getPage(1);
    const nativeViewport = readPage.getViewport({ scale: 1 });
    // A region over the lower strip of the rotated page (page space 260 x 360).
    const strip = region({ x: 0, y: 280, width: 260, height: 80, scaleString: '1:20', label: 'Strip' });
    openDoc({ annotations: [strip], pageDims: { 1: { widthPt: 360, heightPt: 260, offsetXPt: crop.x, offsetYPt: crop.y, rotation: 90 } } });
    const appView = { pageW: nativeViewport.width, pageH: nativeViewport.height,
      rotation: 0, viewRotation: 270, zoom: 1.25, offsetX: -75, offsetY: 35 };
    const pagePoint = ([x, y]) => {
      const [px, py] = nativeViewport.convertToViewportPoint(x, y);
      const screen = viewportNaarScherm(appView, px, py);
      return viewportNaarPagina(appView, screen.x, screen.y);
    };
    // PDF points right of the crop's middle land in the strip; left of it on the page.
    const a = pagePoint([crop.x + 330, crop.y + 100]);
    const b = pagePoint([crop.x + 200, crop.y + 100]);
    assert.ok(a.y > 280 && b.y < 280, `${JSON.stringify(a)} ${JSON.stringify(b)}`);
    const d = calculateDistance(a.x, a.y, b.x, b.y, 1);
    assert.equal(d.ambiguous, true);
    assert.deepEqual(d.scaleOptions.map((s) => scaleOptionLabel(s)), ['Page scale (1:100)', 'Strip (1:20)']);
    const both = pagePoint([crop.x + 340, crop.y + 100]);
    assert.equal(calculateDistance(a.x, a.y, both.x, both.y, 1).crossing, undefined);
  } finally {
    await task.destroy();
  }
});

test('the choice is saved in the measurement JSON and read back', () => {
  const ann = { type: 'measureDistance', measureValue: 2, measureUnit: 'mm',
    measureScaleChoice: { source: 'region:abc', ppm: 1417.3 } };
  const json = measureExtrasToJson(ann);
  assert.ok(json, 'a plain distance with a choice writes the JSON');
  assert.deepEqual(measureExtrasFromJson('measureDistance', json).measureScaleChoice, { source: 'region:abc', ppm: 1417.3 });
  assert.equal(measureExtrasToJson({ type: 'measureDistance', measureValue: 2 }), null, 'nothing to store without one');
  assert.equal(measureExtrasFromJson('measureDistance', JSON.stringify({ v: 1, scale: { source: '<script>' } })).measureScaleChoice,
    undefined, 'an unknown source is dropped');
});

test('crossingScale is pure: a choice that names no present scale leaves the value ambiguous', () => {
  const scales = { left: { pixelsPerUnit: 1, unit: 'mm', method: 'page' }, right: { pixelsPerUnit: 2, unit: 'mm', regionId: 'r', method: 'scaleRegion' } };
  const scaleAt = (x) => (x < 10 ? scales.left : scales.right);
  const points = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
  assert.equal(crossingScale({ points, reference: { x: 10, y: 0 }, scaleAt, choice: { source: 'region:gone' } }).ambiguous, true);
  const chosen = crossingScale({ points, reference: { x: 10, y: 0 }, scaleAt, choice: { source: 'page', ppm: 1000 } });
  assert.equal(chosen.ambiguous, false);
  assert.equal(chosen.scale, scales.left);
});
