// Lengths, perimeters and areas whose answers were worked out on paper first
// (docs/QUALITY.md, rule 1). A PDF page has 72 points to the inch, so the
// sums below need nothing but that and the scale. When one fails, the
// program is wrong until somebody shows by hand that the sum is.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { calculateArea, calculateDistance, calculatePerimeter } = await import('./measurement.js');
const { equationFromText, scaleDataFromEquation } = await import('./scale-presets.js');
const { invalidateScaleRegionCache, pixelsPerUnitFor } = await import('./scale-region.js');

/** A document whose sheet is drawn at `scale`, measured in `unit`. */
function sheet(scale, unit) {
  const { pixelsPerUnit } = scale.startsWith('1:')
    ? { pixelsPerUnit: pixelsPerUnitFor(scale, unit) } : scaleDataFromEquation(equationFromText(scale));
  state.documents = [{ id: `sheet-${Math.random()}`, currentPage: 1, annotations: [], measureScale: { pixelsPerUnit, unit } }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
}

const near = (got, want, unit) => {
  assert.equal(got.unit, unit);
  assert.equal(got.calibrated, true);
  assert.ok(Math.abs(got.value - want) <= want * 1e-6, `read ${got.value}, worked out ${want} ${unit}`);
};
const pts = (...list) => list.map(([x, y]) => ({ x, y }));

test('an imperial scale: inches on the paper to feet on the job', () => {
  // 1/8" = 1'-0": a foot is an eighth of an inch, 9 points. 450 points are 50 ft.
  sheet('0.125 in = 1 ft', 'ft');
  near(calculateDistance(100, 100, 550, 100, 1), 50, 'ft');
  // 1/4" = 1'-0": a foot is 18 points. 450 points are 25 ft.
  sheet('0.25 in = 1 ft', 'ft');
  near(calculateDistance(100, 100, 550, 100, 1), 25, 'ft');
  // 1" = 20': 72 points are 20 ft, 450 points are 125 ft.
  sheet('1 in = 20 ft', 'ft');
  near(calculateDistance(100, 100, 550, 100, 1), 125, 'ft');
});

test('a metric scale: 1:50 and 1:100', () => {
  // 72 points are 25.4 mm on the paper: 1270 mm at 1:50, 2540 mm at 1:100.
  sheet('1:50', 'mm');
  near(calculateDistance(0, 0, 72, 0, 1), 1270, 'mm');
  sheet('1:100', 'm');
  near(calculateDistance(0, 0, 0, 720, 1), 25.4, 'm');
});

test('a slanted line', () => {
  // 30 ft over and 40 ft up at 9 points a foot: a 3-4-5 triangle, 50 ft.
  sheet('0.125 in = 1 ft', 'ft');
  near(calculateDistance(100, 100, 370, 460, 1), 50, 'ft');
});

test('a run with corners', () => {
  // 20 ft over, 15 ft down, 10 ft over at 18 points a foot: 45 ft.
  sheet('0.25 in = 1 ft', 'ft');
  near(calculatePerimeter(pts([50, 50], [410, 50], [410, 320], [590, 320]), 1), 45, 'ft');
});

test('an L-shaped room, and the shaft cut out of it', () => {
  // 40 x 30 ft with a 10 x 10 ft corner missing: 1200 - 100 = 1100 sq ft.
  // A shaft of 5 x 4 ft leaves 1080. 9 points a foot.
  sheet('0.125 in = 1 ft', 'ft');
  const room = pts([0, 0], [360, 0], [360, 180], [270, 180], [270, 270], [0, 270]);
  near(calculateArea(room, null, 1), 1100, 'ft²');
  near(calculateArea(room, [pts([90, 90], [135, 90], [135, 126], [90, 126])], 1), 1080, 'ft²');
});

test('a triangle in metres', () => {
  // 1:100, 6 m by 8 m square corner: 24 square metres. A metre is 72 / 2.54 points.
  sheet('1:100', 'm');
  const m = 72 / 2.54;
  near(calculateArea(pts([0, 0], [6 * m, 0], [0, 8 * m]), null, 1), 24, 'm²');
});
