// The /Measure scale written for an area measurement (saver/ext-natief.js):
// found back from the stored value and the area it was measured over. That
// area has its curved edges as the measurement takes them (16 straight
// steps), its further parts added and its holes taken off. Taken over the
// bare vertices, a square with three curved edges on an uncalibrated page
// was written as "1 pt = 1.117597171 pt".
//
// Worked by hand: the area between a quadratic Bézier and its chord is
// bulge × chord² / 3, and 16 straight steps measure 255/256 of it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray } from 'pdf-lib';
import { N, state, createAnnotation, sheet, save, dicts } from './area-roundtrip.testhulp.mjs';

const { calculateArea, formatMeasurement } = await import('../annotations/measurement.js');
const { schaalVanMeting } = await import('./saver/ext-natief.js');

const SIDE = 180;
const SEGMENT = (bulge, chord = SIDE) => (bulge * chord * chord) / 3;
const square = (arcs = {}) => [{ x: 100, y: 200 }, { x: 280, y: 200 }, { x: 280, y: 380 }, { x: 100, y: 380 }]
  .map((p, i) => (i in arcs ? { ...p, arc: true, bulge: arcs[i] } : p));
// Out by 0.3 into point 1, in by 0.15 into point 3, the closing edge out by 0.6.
const MIXED = { 1: -0.3, 3: 0.15, 0: -0.6 };
const MIXED_STEPS = SIDE * SIDE + (SEGMENT(0.3) - SEGMENT(0.15) + SEGMENT(0.6)) * 255 / 256; // 40468.359375
const hole = () => [{ x: 150, y: 250 }, { x: 222, y: 250, arc: true, bulge: -0.3 }, { x: 222, y: 322 }, { x: 150, y: 322 }];

/** A measured area with the number the editor measures for it on an uncalibrated page. */
function measured(points, holes) {
  const area = calculateArea(points, holes, 1);
  return createAnnotation({ type: 'measureArea', page: 1, subject: 'measured', points, ...(holes ? { holes } : {}),
    color: '#ff0000', strokeColor: '#ff0000', fillColor: '#ffcc00', lineWidth: 1,
    measureValue: area.value, measureUnit: area.unit, measureText: formatMeasurement(area) });
}

test('the /Measure scale of a curved measured area on an uncalibrated page is 1 pt = 1 pt', async () => {
  // Three curved edges; a second part beside the square; a hole.
  const part = [{ x: 400, y: 200 }, { x: 460, y: 200 }, { x: 460, y: 260 }, { x: 400, y: 260 }];
  for (const [points, holes] of [[square(MIXED), undefined], [square(MIXED), [hole()]], [square({ 1: -1, 2: -1, 3: -1 }), [part]]]) {
    const source = measured(points, holes);
    assert.equal(schaalVanMeting(source), 1);
    const [dict] = await dicts(await save(await sheet(), [source]));
    const measure = dict.lookup(N('Measure'));
    assert.equal(measure.lookup(N('R')).decodeText(), '1 pt = 1 pt');
    assert.equal(measure.lookup(N('X'), PDFArray).lookup(0).lookup(N('C')).asNumber(), 1);
    // Only /Measure follows from the geometry: the stored value is the model's.
    assert.equal(dict.lookup(N('OPS_MeasureValue')).asNumber(), source.measureValue);
  }
  // Worked: 40468.359375 pt² measured at 2 pt to the unit is 10117.08984375,
  // and the scale found back from value and geometry is 1/2 unit per point.
  assert.equal(schaalVanMeting({ type: 'measureArea', points: square(MIXED), measureValue: MIXED_STEPS / 4 }), 0.5);
});

// ── one area for the number and for the scale found back from it ───────────
// The scale is found back from the stored value and the area it was
// measured over, so both come from one routine (vlak-ringen.js
// measuredRegion): the region that is filled.

const { measuredRegion } = await import('../annotations/vlak-ringen.js');

const box = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
// Worked by hand, in pt² on a page without a scale.
const KNOWN = [
  // 12 × 10 with an enclosed 4 × 3 hole: 120 − 12.
  { name: 'an outline with a hole', points: box(100, 100, 12, 10), holes: [box(104, 103, 4, 3)], area: 108 },
  // Two 10 × 10 parts that share 5 × 10: 100 + 100 − 50.
  { name: 'two parts that overlap', points: box(100, 100, 10, 10), holes: [box(105, 100, 10, 10)], area: 150 },
  // 12 × 10, a cavity of 8 × 6 in it, an island of 2 × 2 in the cavity: 120 − 48 + 4.
  { name: 'a cavity with an island', points: box(100, 100, 12, 10), holes: [box(102, 102, 8, 6), box(105, 104, 2, 2)], area: 76 },
];

for (const { name, points, holes, area } of KNOWN) {
  test(`${name}: the measured area is ${area} and the scale found back from it is the scale it was measured at`, async () => {
    const live = calculateArea(points, holes, 1);
    assert.ok(Math.abs(live.value - area) <= 1e-9, `calculateArea gives ${live.value}`);
    assert.equal(live.unit, 'pt²');
    assert.equal(measuredRegion(points, holes).area, live.pixels);
    // Measured without a scale: one point to the point, exactly.
    assert.equal(schaalVanMeting({ type: 'measureArea', points, holes, measureValue: live.value }), 1);
    // The worked area at 2 pt to the unit is a quarter of it: half a unit to the point.
    assert.ok(Math.abs(schaalVanMeting({ type: 'measureArea', points, holes, measureValue: area / 4 }) - 0.5) <= 1e-12);
    // And at 18 pt to the foot (1/4" = 1'-0").
    assert.ok(Math.abs(schaalVanMeting({ type: 'measureArea', points, holes, measureValue: area / 324 }) - 1 / 18) <= 1e-12);
    // In the file: the scale beside the number it belongs to.
    const source = measured(points, holes);
    const [dict] = await dicts(await save(await sheet(), [source]));
    assert.equal(dict.lookup(N('Measure')).lookup(N('R')).decodeText(), '1 pt = 1 pt');
    assert.ok(Math.abs(dict.lookup(N('OPS_MeasureValue')).asNumber() - area) <= 1e-9);
  });
}

// ── an area the desktop engine measured ────────────────────────────────────
// Where the built-in routine cannot measure an outline exactly, the desktop
// engine's total replaces the stored value (geos-area.js refineMeasureArea).
// The markup keeps that total, tied to its outline, so the value, a later
// recalculation, the label's mark and the scale found back from the value
// all read the same area (vlak-ringen.js measuredRegionOf). Before, nothing
// kept it: the scale was found back over the sum of the rings (0.6649 mm
// to the point on a sheet of 0.5) and the next recalculation put the ring
// sum back.

const { applyPageScale, recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { refineMeasureArea } = await import('../annotations/geos-area.js');
const { areaState } = await import('../annotations/area-rule.js');
const { pendingValueChange } = await import('../annotations/value-change.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { vlakRegion } = await import('../annotations/vlak-ringen.js');

// A star drawn in one stroke through 401 points, each joined to the one
// almost opposite: far more crossings than the built-in routine takes on.
const N_STAR = 401;
const star = (dx = 0) => Array.from({ length: N_STAR }, (_, i) => {
  const a = (2 * Math.PI * ((i * 200) % N_STAR)) / N_STAR;
  return { x: 400 + dx + 300 * Math.cos(a), y: 500 + 300 * Math.sin(a) };
});
// What the engine answers for it: any total that is not the ring sum.
const ENGINE = 250000;

function engineSheet(annotations, extra = {}) {
  state.documents = [{ id: `engine-${Math.random()}`, filePath: null, currentPage: 1, scale: 1, pdfDoc: { numPages: 1 }, viewMode: 'single',
    annotations, measureScale: null, detectedScale: null, selectedAnnotations: [], selectedAnnotation: null,
    undoStack: [], redoStack: [], savedUndoStackLength: 0, _eigenViewportsGelezen: true, ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

test('an area the engine measured keeps its total: value, recalculation, mark and the scale found back agree', async () => {
  const points = star();
  const builtIn = vlakRegion(points, undefined);
  assert.equal(builtIn.exact, false, 'the built-in routine does not measure this outline exactly');
  assert.ok(Math.abs(builtIn.area - 141370.22323669467) <= 1e-6, `ring sum ${builtIn.area}`);
  const ann = measured(points);
  assert.match(ann.measureText, /^≈ /, 'drawn: the ring sum, marked approximate');
  const doc = engineSheet([ann]);
  // The sheet at 2 pt to the millimetre.
  applyPageScale({ pixelsPerUnit: 2, unit: 'mm' }, [1]);
  const area = doc.annotations[0];
  assert.equal(area.measureUnit, 'mm²');
  assert.equal(area.measureValue, builtIn.area / 4);
  let asked = 0;
  assert.equal(await refineMeasureArea(area, () => { asked += 1; return ENGINE; }), true);
  assert.equal(asked, 1);
  // The engine's total over 4, without the approximate mark.
  assert.equal(area.measureValue, ENGINE / 4);
  assert.equal(area.measureText, formatMeasurement({ value: ENGINE / 4, unit: 'mm²', calibrated: true }));
  assert.equal(areaState(area), null);
  // Half a millimetre to the point, not the square root of 62500 over the ring sum (0.6649).
  assert.equal(schaalVanMeting(area), 0.5);
  // A later recalculation reads the same total.
  recalculateAllMeasurements();
  assert.equal(area.measureValue, ENGINE / 4);
  assert.equal(area.measureText, formatMeasurement({ value: ENGINE / 4, unit: 'mm²', calibrated: true }));
  // In the file: the value and the /Measure scale it was measured at.
  const [dict] = await dicts(await save(await sheet(), [area]));
  assert.equal(dict.lookup(N('OPS_MeasureValue')).asNumber(), ENGINE / 4);
  assert.equal(dict.lookup(N('Measure')).lookup(N('R')).decodeText(), '1 pt = 0.5 mm');
  // Asked again for the same outline: nothing to do.
  assert.equal(await refineMeasureArea(area, () => ENGINE), false);
});

test('an engine total belongs to its outline: one moved by any route is the ring sum again, marked', async () => {
  const ann = measured(star());
  const doc = engineSheet([ann]);
  const area = doc.annotations[0];
  assert.equal(await refineMeasureArea(area, () => ENGINE), true);
  assert.equal(area.measureValue, ENGINE);
  // Moved 10 pt by a route that does not know the total (the outline itself changed).
  area.points = star(10);
  const moved = vlakRegion(area.points, undefined);
  recalculateAllMeasurements();
  assert.equal(area.measureValue, moved.area, 'the ring sum of the moved outline');
  assert.match(area.measureText, /^≈ /);
  assert.equal(areaState(area), 'approximate');
  assert.ok(Math.abs(schaalVanMeting(area) - 1) <= 1e-12);
});

test('the engine replacing a number read from a file flags it; one drawn here is not flagged', async () => {
  // As read from a file saved by a build without the engine: the ring sum, marked.
  const fromFile = measured(star());
  fromFile.pdfSource = true;
  const before = { value: fromFile.measureValue, text: fromFile.measureText };
  const doc = engineSheet([fromFile]);
  const area = doc.annotations[0];
  assert.equal(await refineMeasureArea(area, () => ENGINE, undefined, undefined, { fromFile: true }), true);
  assert.equal(area.measureValue, ENGINE);
  const record = pendingValueChange(area);
  assert.ok(record, 'flagged');
  assert.equal(record.reason, 'self-crossing');
  assert.equal(record.from, before.value);
  assert.equal(record.text, before.text);
  assert.equal(record.to, ENGINE);
  // Drawn in this session: the engine's answer is the measurement finishing.
  const drawn = engineSheet([measured(star())]).annotations[0];
  assert.equal(await refineMeasureArea(drawn, () => ENGINE), true);
  assert.equal(drawn.measureValue, ENGINE);
  assert.equal(pendingValueChange(drawn), null);
});
