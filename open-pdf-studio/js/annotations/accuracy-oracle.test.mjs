// Accuracy oracle: known lengths and areas must stay inside 1e-6 page point.
// Stored geometry is PDF page space (origin bottom-left, y up, unrotated).
// Display is top-left, y down, after /Rotate. Screen pixels are not measured.

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const {
  calculateArea, calculateDistance, formatMeasurement, getMeasureScale, writeEngineArea,
} = await import('./measurement.js');
const { invalidateScaleRegionCache, pixelsPerUnitFor } = await import('./scale-region.js');
const { viewportNaarPagina, viewportNaarScherm } = await import('../pdf/weergave-rotatie.js');
const { COLUMN, EXPECTED_FT2, PT_PER_FT, ROOM_A, floorPlanPdf } = await import('../tools/dynamic-fill/floor-plan.testhulp.mjs');
const { fieldByKey } = await import('../quantities/categories.js');

const TOL = 1e-6;
const CROP = [81, 47, 600, 520];

const near = (actual, expected, msg) =>
  assert.ok(Math.abs(actual - expected) <= TOL, `${msg}: ${actual} != ${expected}`);

function ring(x, y, w, h) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function openDocument({ measureScale = null } = {}) {
  state.documents = [{
    id: `accuracy-${Math.random()}`, currentPage: 1, annotations: [], measureScale,
  }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  invalidateScaleRegionCache();
  return state.documents[0];
}

function quarterInchScale() {
  const pixelsPerUnit = pixelsPerUnitFor('1:48', 'ft');
  assert.ok(pixelsPerUnit != null);
  near(pixelsPerUnit, PT_PER_FT, '1/4 in = 1 ft');
  return { pixelsPerUnit, unit: 'ft' };
}

// Same round trip as the cropped /Rotate 90 sheet test: PDF user space to the
// PDF.js viewport, through the view-rotation helper, and back. Zoom and the
// pan offset stay on the screen point and are not part of the stored length.
function pagePointAfterRotate(nativeViewport, appView, x, y) {
  const [px, py] = nativeViewport.convertToViewportPoint(x, y);
  const screen = viewportNaarScherm(appView, px, py);
  return viewportNaarPagina(appView, screen.x, screen.y);
}

describe('accuracy oracle', { concurrency: false }, () => {
  test('room A net area subtracts the column hole', () => {
    assert.equal(PT_PER_FT, 18);
    assert.equal(ROOM_A.w, 20 * PT_PER_FT);
    assert.equal(ROOM_A.h, 15 * PT_PER_FT);
    assert.equal(COLUMN.w, 2 * PT_PER_FT);
    assert.equal(COLUMN.h, 2 * PT_PER_FT);
    openDocument({ measureScale: quarterInchScale() });
    const room = ring(ROOM_A.x, ROOM_A.y, ROOM_A.w, ROOM_A.h);
    const column = ring(COLUMN.x, COLUMN.y, COLUMN.w, COLUMN.h);
    const net = calculateArea(room, [column], 1);
    near(net.pixels, 95904, 'page points squared');
    near(net.pixels, ROOM_A.w * ROOM_A.h - COLUMN.w * COLUMN.h, '97200 minus 1296');
    near(net.value, 296, 'ft²');
    near(net.value, EXPECTED_FT2.A, 'room A');
    assert.equal(net.unit, 'ft²');
    assert.equal(net.calibrated, true);
    assert.equal(formatMeasurement(net), '296.00 ft²');
    const gross = calculateArea(room, undefined, 1);
    near(gross.pixels, 97200, 'column must be passed as a hole');
    near(gross.value, 300, 'gross ft²');
  });

  test('a 10 ft segment stays 180 page points through a /Rotate 90 display round trip', async () => {
    const bytes = await floorPlanPdf({ rotate: 90, cropBox: CROP });
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = pdfjs.getDocument({
      data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0,
    });
    try {
      const pdf = await loading.promise;
      const readPage = await pdf.getPage(1);
      const nativeViewport = readPage.getViewport({ scale: 1 });
      assert.equal(readPage.rotate, 90);
      assert.equal(readPage.view[0], CROP[0]);
      assert.equal(readPage.view[1], CROP[1]);
      openDocument({ measureScale: quarterInchScale() });

      const x0 = 100;
      const y0 = 200;
      const x1 = x0 + 10 * PT_PER_FT;
      // Stored geometry is the unrotated page point. The CropBox origin is not
      // subtracted from it; a nonzero crop does not change this length.
      const stored = calculateDistance(x0, y0, x1, y0, 1);
      near(stored.pixels, 180, 'stored page points');
      near(stored.value, 10, 'ft');
      assert.equal(stored.unit, 'ft');
      assert.equal(formatMeasurement(stored), '10\'-0"');
      assert.notEqual(stored.pixels, Math.hypot(x1 - CROP[0], y0 - CROP[1]));

      const appView = {
        pageW: nativeViewport.width, pageH: nativeViewport.height,
        rotation: 0, viewRotation: 270, zoom: 1.25, offsetX: -75, offsetY: 35,
      };
      const [dispX, dispY] = nativeViewport.convertToViewportPoint(x0, y0);
      const [dispX1, dispY1] = nativeViewport.convertToViewportPoint(x1, y0);
      const screenStart = viewportNaarScherm(appView, dispX, dispY);
      const screenEnd = viewportNaarScherm(appView, dispX1, dispY1);
      const backStart = pagePointAfterRotate(nativeViewport, appView, x0, y0);
      const backEnd = pagePointAfterRotate(nativeViewport, appView, x1, y0);
      assert.ok(Math.abs(Math.hypot(screenEnd.x - screenStart.x, screenEnd.y - screenStart.y) - 180) > 1,
        'zoomed display pixels are not the stored length');
      const mapped = calculateDistance(backStart.x, backStart.y, backEnd.x, backEnd.y, 1);
      near(mapped.pixels, 180, 'page points after /Rotate 90');
      near(mapped.value, 10, 'ft after /Rotate 90');
      assert.equal(mapped.unit, 'ft');
      assert.ok(screenStart.x !== backStart.x || screenStart.y !== backStart.y);
    } finally {
      await loading.destroy();
    }
  });

  test('a 1 ft square is 324 page points squared and the crop origin is not removed from stored points', async () => {
    const bytes = await floorPlanPdf({ rotate: 90, cropBox: CROP });
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = pdfjs.getDocument({
      data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0,
    });
    try {
      const readPage = await (await loading.promise).getPage(1);
      assert.deepEqual(readPage.view.slice(0, 2), [CROP[0], CROP[1]], 'CropBox origin is nonzero');
      openDocument({ measureScale: quarterInchScale() });
      const x = 120;
      const y = 220;
      // The square is stored in page points. Do not subtract the CropBox origin.
      const square = ring(x, y, PT_PER_FT, PT_PER_FT);
      const area = calculateArea(square, undefined, 1);
      near(area.pixels, 324, 'page points squared');
      near(area.value, 1, 'ft²');
      assert.equal(area.unit, 'ft²');
      assert.equal(formatMeasurement(area), '1.00 ft²');
      const side = calculateDistance(square[0].x, square[0].y, square[1].x, square[1].y, 1);
      near(side.pixels, PT_PER_FT, 'stored side');
      near(side.value, 1, 'stored side in ft');
      assert.deepEqual([square[0].x, square[0].y], [x, y]);
      assert.ok(x > readPage.view[0] && y > readPage.view[1]);
    } finally {
      await loading.destroy();
    }
  });

  test('an outer 4 by 3 rectangle with a 1 by 1 hole has area 11', () => {
    openDocument();
    const outer = ring(0, 0, 4, 3);
    const hole = ring(1, 1, 1, 1);
    const area = calculateArea(outer, [hole], 1);
    near(area.pixels, 11, 'page points squared');
    near(area.value, 11, 'uncalibrated value');
    assert.equal(area.unit, 'pt²');
    assert.equal(area.calibrated, false);
  });

  test('two 1 by 1 squares separated by 0.01 page point stay separate', () => {
    openDocument();
    const left = calculateArea(ring(0, 0, 1, 1), undefined, 1);
    const right = calculateArea(ring(1.01, 0, 1, 1), undefined, 1);
    near(left.pixels, 1, 'left');
    near(right.pixels, 1, 'right');
    near(left.pixels + right.pixels, 2, 'sum');
    near(left.value + right.value, 2, 'uncalibrated sum');
    assert.ok(Math.abs((left.pixels + right.pixels) - 2.01) > TOL, 'the gap is not bridged');
  });

  test('a bowtie covers both of its triangles: 0.5, with no engine', () => {
    // (0,0) (1,1) (1,0) (0,1): two triangles of base 1 and height 0.5, so
    // 2 * 0.25 = 0.5. This test used to assert 0 (the lobes cancel in a
    // signed shoelace) and relied on a native engine to correct it.
    openDocument();
    const bowtie = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ];
    const area = calculateArea(bowtie, undefined, 1);
    near(area.pixels, 0.5, 'page points squared');
    near(area.value, 0.5, 'uncalibrated value');
    assert.ok(Math.abs(area.pixels - 0) > TOL, 'the cancelling shoelace is not the answer');
    assert.ok(Math.abs(area.pixels - (0.5 + 2 * TOL)) > TOL, 'a target just outside the bound fails');
    assert.equal(getMeasureScale(1, 0.5, 0.5).pixelsPerUnit, 1);
    assert.equal(formatMeasurement(area), 'Scale not set · 0.5 pt²');
    // The same total offered by an engine changes nothing.
    const ann = { type: 'measureArea', page: 1, points: bowtie, measureValue: 0.5, measureUnit: 'pt²' };
    assert.equal(writeEngineArea(ann, 0.5), false);
  });

  test('the takeoff cases read their worked answers in ft² at 1:48', () => {
    // 1/4" = 1'-0": 18 page points per foot, so a case drawn in feet is
    // scaled by 18 and its area by 324. Declared bound: coordinates are at
    // most 24 ft = 432 pt with at most 12 vertices, so the arithmetic is
    // within 8 * 2^-52 * 12 * 432^2 = 4e-9 pt², 1.3e-11 ft². 1e-9 ft² is used.
    const FT2 = 1e-9;
    const file = JSON.parse(readFileSync(
      fileURLToPath(new URL('../../../open-pdf-geos/tests/area-cases.json', import.meta.url)), 'utf8'));
    const named = Object.fromEntries(file.cases.map((c) => [c.name, c]));
    const want = {
      'enclosed hole': 108,
      'second region apart': 132,
      'overlapping parts': 150,
      'bow tie': 8,
      'island in a cavity': 76,
    };
    openDocument({ measureScale: quarterInchScale() });
    for (const [name, ft2] of Object.entries(want)) {
      const [outer, ...extra] = named[name].rings
        .map((r) => r.map(([x, y]) => ({ x: 100 + x * PT_PER_FT, y: 100 + y * PT_PER_FT })));
      const area = calculateArea(outer, extra, 1);
      assert.equal(area.unit, 'ft²');
      assert.equal(area.calibrated, true);
      assert.ok(Math.abs(area.value - ft2) <= FT2, `${name}: ${area.value} != ${ft2}`);
      assert.ok(Math.abs(area.pixels - ft2 * 324) <= FT2 * 324, `${name}: raw ${area.pixels}`);
      assert.ok(Math.abs(area.value - (ft2 + 2 * FT2)) > FT2, `${name}: a target just outside the bound fails`);
    }
  });

  test('a replacement total written after a store read the first one is shown', async () => {
    openDocument();
    const { createMutable } = await import('solid-js/store');
    const { createRenderEffect, createRoot } = await import('solid-js');
    // An outline the built-in routine cannot measure exactly (the engine
    // is asked only for such an outline): a star drawn in one stroke
    // through 201 points, each joined to the one almost opposite.
    const outline = Array.from({ length: 201 }, (_, i) => {
      const a = (2 * Math.PI * ((i * 100) % 201)) / 201;
      return { x: 20 + 10 * Math.cos(a), y: 20 + 10 * Math.sin(a) };
    });
    const ann = {
      type: 'measureArea', page: 1, points: outline,
      measureValue: 1, measureUnit: 'pt²', measureText: 'Scale not set · 1 pt²',
    };
    const doc = createMutable({ annotations: [ann] });
    createRoot((dispose) => {
      let seen;
      createRenderEffect(() => {
        seen = doc.annotations[0].measureValue;
      });
      assert.equal(seen, 1);
      // The writer an engine uses when the built-in boolean could not finish.
      assert.equal(writeEngineArea(ann, 0.5), true);
      assert.equal(doc.annotations[0].measureValue, 0.5);
      assert.equal(doc.annotations[0].measureUnit, 'pt²');
      assert.equal(doc.annotations[0].measureText, 'Scale not set · 0.5 pt²');
      dispose();
    });
  });

  test('a circle and an axis-aligned rectangle use the quantity formulas', () => {
    const area = fieldByKey(['area'], 'area');
    assert.ok(area);
    assert.equal(area.get({ type: 'circle', width: 2, height: 2 }), Math.PI);
    assert.equal(area.get({ type: 'box', width: 4, height: 3 }), 12);
    assert.equal(area.get({ type: 'box', width: PT_PER_FT, height: PT_PER_FT }), 324);
  });

  test('1:100 millimetres, 18 pt/ft, and an uncalibrated page keep their units', () => {
    const mmPerUnit = pixelsPerUnitFor('1:100', 'mm');
    openDocument({ measureScale: { pixelsPerUnit: mmPerUnit, unit: 'mm' } });
    const millimetres = calculateDistance(0, 0, 100 * mmPerUnit, 0, 1);
    near(millimetres.pixels, 100 * mmPerUnit, 'paper points for 100 mm');
    near(millimetres.value, 100, 'mm');
    assert.equal(millimetres.unit, 'mm');
    assert.equal(millimetres.calibrated, true);
    assert.equal(formatMeasurement(millimetres), '100 mm');

    openDocument({ measureScale: quarterInchScale() });
    const feet = calculateDistance(0, 0, 10 * PT_PER_FT, 0, 1);
    near(feet.pixels, 180, 'page points');
    near(feet.value, 10, 'ft');
    assert.equal(feet.unit, 'ft');
    assert.equal(formatMeasurement(feet), '10\'-0"');

    openDocument();
    const raw = calculateDistance(0, 0, 180, 0, 1);
    near(raw.pixels, 180, 'uncalibrated page points');
    near(raw.value, 180, 'uncalibrated value');
    assert.equal(raw.unit, 'pt');
    assert.equal(raw.calibrated, false);
    assert.equal(getMeasureScale(1, 90, 0).calibrated, false);
    assert.equal(formatMeasurement(raw), 'Scale not set · 180 pt');
  });
});

// ── Curved area edges ──────────────────────────────────────────────────
//
// An arc edge of an area is a quadratic Bézier (arc-points.js): its control
// point lies on the perpendicular through the middle of the chord, at
// bulge × chord from it. It is not a circular arc, and `bulge` is not the
// tan(angle / 4) of CAD files. The closed form for that curve, worked by
// hand and independent of the code: the area between a quadratic Bézier and
// its chord is two thirds of the triangle chord-control point, so
//
//   segment = (2/3) × (1/2) × chord × (bulge × chord) = bulge × chord² / 3
//
// On a 10 ft chord a bulge of 0.3 is 10 ft² exactly. The area is measured
// over 16 straight steps per arc, which falls short of the segment by
// exactly 1/16² of it (each step is a chord of a parabola); that shortfall
// is the declared tolerance, per arc edge. A 15-step measurement would fall
// outside it, and so does the circular arc of the same rise.
describe('accuracy oracle: curved area edges', { concurrency: false }, () => {
  const SIDE_FT = 10;
  const SIDE = SIDE_FT * 18;
  const STEPS = 16;
  const segmentFt2 = (bulge, chordFt = SIDE_FT) => (bulge * chordFt * chordFt) / 3;
  const arcTolFt2 = (...segments) => segments.reduce((sum, s) => sum + Math.abs(s) / (STEPS * STEPS), 0) + 1e-9;
  const within = (actual, expected, tol) => Math.abs(actual - expected) <= tol;
  // A 10 ft square, drawn as ring(): the edge into point 1 runs along y = 0
  // and a positive bulge on it bends into the square (less area).
  const square = (arcs = {}) => ring(0, 0, SIDE, SIDE).map((p, i) => (i in arcs ? { ...p, arc: true, ...arcs[i] } : p));
  const areaFt2 = (points, holes) => {
    openDocument({ measureScale: quarterInchScale() });
    const area = calculateArea(points, holes, 1);
    assert.equal(area.unit, 'ft²');
    assert.equal(area.calibrated, true);
    return area.value;
  };

  test('the curve is the quadratic Bézier: it stands bulge × chord / 2 off the middle of the chord', async () => {
    const { arcControlPoint, expandArcPoints } = await import('./arc-points.js');
    const a = { x: 0, y: 0 };
    const b = { x: SIDE, y: 0, arc: true, bulge: 0.3 };
    const control = arcControlPoint(a, b);
    near(control.x, SIDE / 2, 'control x');
    near(control.y, 0.3 * SIDE, 'control offset = bulge × chord');
    const steps = expandArcPoints([a, b]);
    assert.equal(steps.length, 1 + STEPS);
    near(steps[STEPS / 2].x, SIDE / 2, 'middle x');
    near(steps[STEPS / 2].y, (0.3 * SIDE) / 2, 'rise = bulge × chord / 2: 1.5 ft on a 10 ft chord');
    // A circle through the same three points would stand 20.69 pt off the
    // chord a quarter of the way along (radius 163.5 pt); the curve stands
    // 3/4 of its rise there, 20.25 pt.
    near(steps[STEPS / 4].y, 0.75 * 27, 'a parabola, not a circle');
  });

  test('bulge 0.3 into and out of a 10 ft square: 90 and 110 ft²', () => {
    const seg = segmentFt2(0.3);
    assert.equal(seg, 10);
    const tol = arcTolFt2(seg);
    const inward = areaFt2(square({ 1: { bulge: 0.3 } }));
    const outward = areaFt2(square({ 1: { bulge: -0.3 } }));
    assert.ok(within(inward, 90, tol), `inward ${inward}`);
    assert.ok(within(outward, 110, tol), `outward ${outward}`);
    // The 16 steps cut the segment short by 1/256 of it, to the last digits.
    near(inward, 90 + seg / 256, 'inward, 16 steps');
    near(outward, 110 - seg / 256, 'outward, 16 steps');
    // Failing controls: 15 steps, the straight square, and the circular arc
    // of the same 1.5 ft rise (segment 10.18 ft²) are all outside tolerance.
    assert.equal(within(90 + seg / (15 * 15), 90, tol), false, '15 steps');
    assert.equal(within(100, 90, tol), false, 'the straight square');
    const radius = (25 + 1.5 * 1.5) / (2 * 1.5);
    const angle = 2 * Math.asin(5 / radius);
    const circular = (radius * radius * (angle - Math.sin(angle))) / 2;
    assert.ok(Math.abs(circular - 10.1778) < 1e-3, `circular segment ${circular}`);
    assert.equal(within(110 - seg / 256, 100 + circular, tol), false, 'the circular arc of the same rise');
  });

  test('a deep arc (bulge 1) and a shallow one (bulge 0.03)', () => {
    const deep = segmentFt2(1);
    const shallow = segmentFt2(0.03);
    near(shallow, 1, 'shallow segment, ft²');
    const deepArea = areaFt2(square({ 1: { bulge: -1 } }));
    const shallowArea = areaFt2(square({ 1: { bulge: 0.03 } }));
    assert.ok(within(deepArea, 100 + 100 / 3, arcTolFt2(deep)), `deep ${deepArea}`);
    assert.ok(within(shallowArea, 99, arcTolFt2(shallow)), `shallow ${shallowArea}`);
    assert.equal(within(deepArea, 100 + 100 / 3 + 2 * arcTolFt2(deep), arcTolFt2(deep)), false);
    assert.equal(within(shallowArea, 99 - 2 * arcTolFt2(shallow), arcTolFt2(shallow)), false);
  });

  test('bulge 0 is a straight edge: the square stays 100 ft²', () => {
    // Read as "no bulge" before, a bulge of 0 measured as 0.3: 90.04 ft².
    const area = areaFt2(square({ 1: { bulge: 0 } }));
    near(area, 100, 'bulge 0');
    assert.equal(Math.abs(area - (90 + 10 / 256)) <= TOL, false, 'not the 0.3 arc');
    near(areaFt2(square({ 0: { bulge: 0 }, 2: { bulge: 0 } })), 100, 'closing edge and another, bulge 0');
    near(areaFt2(square({ 1: { bulge: -0 } })), 100, 'minus zero');
  });

  test('an arc point without a bulge takes the default 0.3', () => {
    const tol = arcTolFt2(10);
    for (const missing of [{}, { bulge: undefined }, { bulge: null }, { bulge: NaN }]) {
      const area = areaFt2(square({ 1: missing }));
      assert.ok(within(area, 90, tol), `${JSON.stringify(missing)}: ${area}`);
    }
  });

  test('straight and curved edges in one closed shape, the closing edge curved: 125 ft²', () => {
    // Edge into point 1 bulges out (-0.3: +10 ft²), into point 3 bends in
    // (0.15: -5 ft²), the closing edge into point 0 bulges out (-0.6:
    // +20 ft²); the edge into point 2 is straight.
    const segments = [segmentFt2(-0.3), segmentFt2(0.15), segmentFt2(-0.6)];
    assert.deepEqual(segments, [-10, 5, -20]);
    const tol = arcTolFt2(...segments);
    const area = areaFt2(square({ 1: { bulge: -0.3 }, 3: { bulge: 0.15 }, 0: { bulge: -0.6 } }));
    assert.ok(within(area, 125, tol), `mixed ${area}`);
    near(area, 125 - (10 - 5 + 20) / 256, 'mixed, 16 steps');
    assert.equal(within(area, 125 + 2 * tol, tol), false);
    assert.equal(within(area, 125 - 2 * tol, tol), false);
  });

  test('a 4 ft square hole with one edge bulged out of it takes 17.6 ft² from the area', () => {
    const hole = ring(3 * 18, 3 * 18, 4 * 18, 4 * 18);
    hole[1] = { ...hole[1], arc: true, bulge: -0.3 };
    const seg = segmentFt2(0.3, 4);
    near(seg, 1.6, 'hole segment, ft²');
    const area = areaFt2(square(), [hole]);
    assert.ok(within(area, 100 - 17.6, arcTolFt2(seg)), `net ${area}`);
    assert.equal(within(area, 100 - 16, arcTolFt2(seg)), false, 'the straight hole');
  });
});
