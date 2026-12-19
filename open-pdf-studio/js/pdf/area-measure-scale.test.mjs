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
import { N, createAnnotation, sheet, save, dicts } from './area-roundtrip.testhulp.mjs';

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
