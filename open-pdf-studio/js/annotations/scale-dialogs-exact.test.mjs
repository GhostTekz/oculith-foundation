// The scale dialogs store exactly what the user set.
//
// Real length (calibrate a viewport from a picked distance), Apply Scale to
// Viewport, Set Scale and the legacy Set Viewport Scale dialog, through the
// rules each dialog binds to its controls and the app's own scale chain:
//  - a distance calibrated as 2500 mm reads 2500 mm afterwards (the scale
//    was snapped to a round ratio and the distance then read 2489.2 mm);
//  - Apply with nothing edited changes nothing, bit for bit;
//  - renaming a viewport leaves its ratio as stored;
//  - a picked paper length is converted when its unit changes;
//  - 1,000 where the decimal mark is a point is refused, never read as 1.
//
// Tolerance. Picked points are whole page points here and typed lengths are
// exact decimals, so the only error is float rounding in the scale
// arithmetic: at most 16 roundings between the typed length and the length
// read back, each within 2^-53 (1.2e-16) relative, 1.8e-15 in all. The bound
// used is 4e-15 relative for a length and 8e-15 for an area (the scale
// enters squared). A value 1e-14 off must fail (the control below).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { applyPageScale, calculateArea, calculateDistance } = await import('./measurement.js');
const { createScaleRegion, invalidateScaleRegionCache } = await import('./scale-region.js');
const { paginaOfDocumentSchaal } = await import('./schaal-op-punt.js');
const { exactScaleString, parseScaleString, pixelsPerUnitFor, shownScaleString } = await import('./scale-string.js');
const {
  chosenScaleString, measuredScaleChoice, roundDenominatorNear, scaleStringFromMeasurement,
} = await import('./scale-from-measurement.js');
const nv = await import('./named-viewports.js');
const { changePaperUnit, formRatioText, initialSetScaleForm, setScaleCommit } = await import('./set-scale-form.js');
const { initialViewportForm, viewportValuesFromForm, viewportScaleString } = await import('./viewport-scale-form.js');
const { equationRatio, parseEquationLength, parseScaleEquation } = await import('./scale-presets.js');
const { parseRatioInput } = await import('./scale-entry.js');
const {
  openedViewportScale, presetPixelsPerUnit, viewportRatioCommit, viewportScaleApply,
} = await import('./legacy-viewport-scale.js');

const LENGTH_TOL = 4e-15;
const AREA_TOL = 8e-15;
const within = (actual, expected, rel) => Math.abs(actual - expected) <= rel * Math.abs(expected);
const reads = (actual, expected, rel, msg) =>
  assert.ok(within(actual, expected, rel), `${msg}: ${actual} is not ${expected} within ${rel} relative`);

function openDocument() {
  state.documents = [{ id: `scale-exact-${Math.random()}`, currentPage: 1, scale: 1, pdfDoc: { numPages: 1 },
    viewMode: 'single', annotations: [], measureScale: null,
    undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  invalidateScaleRegionCache();
  return state.documents[0];
}

/** A viewport over the test geometry, as the Add Viewport tool leaves it. */
function addViewport(doc, values = {}) {
  const ann = createScaleRegion({ page: 1, x: 50, y: 50, width: 500, height: 400, scaleString: '1:100', units: 'mm',
    label: 'Plan', ...values });
  doc.annotations.push(ann);
  invalidateScaleRegionCache();
  return ann;
}

/** What Real length's Apply does to the viewport (MeasuredLengthDialog handleOk). */
function applyRealLength(ann, pickedPt, value, unit, useRound = false) {
  const scaleString = chosenScaleString(measuredScaleChoice(pickedPt, value, unit), useRound);
  assert.ok(scaleString, 'the dialog has a scale to apply');
  ann.scaleString = scaleString;
  ann.units = unit;
  invalidateScaleRegionCache();
  return scaleString;
}

// The calibrated triangle: legs 144 and 108 points, hypotenuse 180, area
// 144 x 108 / 2 = 7776 square points. At 1:48 a foot is 18 points:
// 8 / 6 / 10 ft and 7776 / 324 = 24 ft2. At 1:24 a foot is 36 points:
// 4 / 3 / 5 ft and 7776 / 1296 = 6 ft2.
const A = { x: 100, y: 100 };
const B = { x: 244, y: 100 };
const C = { x: 244, y: 208 };
const side = (p, q) => calculateDistance(p.x, p.y, q.x, q.y, 1);
function triangle() {
  return { ab: side(A, B), bc: side(B, C), ca: side(C, A), area: calculateArea([A, B, C], [], 1) };
}
function assertTriangle(t, [ab, bc, ca, area], unit, msg) {
  for (const m of [t.ab, t.bc, t.ca]) assert.equal(m.unit, unit, `${msg}: unit`);
  reads(t.ab.value, ab, LENGTH_TOL, `${msg}: 144 pt side`);
  reads(t.bc.value, bc, LENGTH_TOL, `${msg}: 108 pt side`);
  reads(t.ca.value, ca, LENGTH_TOL, `${msg}: 180 pt side`);
  reads(t.area.value, area, AREA_TOL, `${msg}: area`);
}

test('the tolerance has a failing control just outside it', () => {
  assert.equal(within(2500, 2500, LENGTH_TOL), true);
  assert.equal(within(2500 * (1 + 2e-15), 2500, LENGTH_TOL), true);
  assert.equal(within(2500 * (1 + 1e-14), 2500, LENGTH_TOL), false, '1e-14 off is outside the length bound');
  assert.equal(within(24 * (1 + 2e-14), 24, AREA_TOL), false, '2e-14 off is outside the area bound');
  // The fault itself is eleven orders of magnitude outside it.
  assert.equal(within(2489.2, 2500, LENGTH_TOL), false);
});

// ── Fault 1: Real length snapped the derived scale to a round ratio ─────────

test('a distance calibrated as 2500 mm reads 2500 mm, not the 2489.2 mm of a snapped 1:98', () => {
  const doc = openDocument();
  const ann = addViewport(doc);
  // 72 points is one inch on paper, 25.4 mm: 2500 / 25.4 = 98.4251968503937.
  const stored = applyRealLength(ann, 72, 2500, 'mm');
  assert.notEqual(stored, '1:98', 'the round ratio is not what Apply stores');
  reads(parseScaleString(stored), 2500 / 25.4, LENGTH_TOL, 'the stored ratio');
  const d = calculateDistance(100, 100, 172, 100, 1);
  assert.equal(d.unit, 'mm');
  reads(d.value, 2500, LENGTH_TOL, 'the picked distance');
  // What the snapped ratio gave: 25.4 mm x 98.
  reads(72 / pixelsPerUnitFor('1:98', 'mm'), 2489.2, 1e-12, 'the old reading at 1:98');
});

test('the round ratio is offered with what the distance reads at it, and only applies when chosen', () => {
  const choice = measuredScaleChoice(72, 2500, 'mm');
  assert.equal(choice.shown, '1:98.4252');
  assert.equal(choice.round.scaleString, '1:98');
  reads(choice.round.reads, 2489.2, 1e-12, 'the reading the tick box names');
  assert.equal(chosenScaleString(choice, false), choice.exact);
  assert.equal(chosenScaleString(choice, true), '1:98');
  // A ratio that is whole already, or far from any whole one, has no offer.
  assert.equal(measuredScaleChoice(72, 2540, 'mm').round, null, '1:100 exactly');
  assert.equal(measuredScaleChoice(72, 2540, 'mm').exact, '1:100');
  assert.equal(roundDenominatorNear(50.3), null, '0.6 % off 50: no offer');
  assert.equal(roundDenominatorNear(50.2), 50, '0.4 % off 50: offered');
  assert.equal(roundDenominatorNear(0.3), null);
  // Invalid input gives no scale at all.
  for (const [d, v, u] of [[0, 2500, 'mm'], [72, 0, 'mm'], [72, NaN, 'mm'], [72, 2500, 'km'], [72, -1, 'mm']]) {
    assert.equal(measuredScaleChoice(d, v, u), null);
    assert.equal(scaleStringFromMeasurement(d, v, u), null);
  }
});

test('an exact scale string reads back as the same number', () => {
  for (const n of [48, 98.42519685039370, 53.4217391, 0.5, 1 / 3, 1234567.891, 100.00000000000001]) {
    assert.equal(parseScaleString(exactScaleString(n)), n, String(n));
  }
  for (const bad of [0, -1, NaN, Infinity, 1e-9, 1e22]) assert.equal(exactScaleString(bad), null, String(bad));
  // For reading only: six significant digits.
  assert.equal(shownScaleString('1:98.4251968503937'), '1:98.4252');
  assert.equal(shownScaleString('1:48'), '1:48');
});

test('every unit: a picked distance calibrated by typing reads the typed length', () => {
  const doc = openDocument();
  const ann = addViewport(doc);
  for (const [picked, value, unit] of [
    [137.3, 2500, 'mm'], [72, 250, 'cm'], [311.7, 2.5, 'm'], [144, 96, 'in'], [143.7, 8, 'ft'], [9.25, 12.5, 'ft'],
  ]) {
    applyRealLength(ann, picked, value, unit);
    const d = calculateDistance(100, 100, 100 + picked, 100, 1);
    assert.equal(d.unit, unit);
    reads(d.value, value, LENGTH_TOL, `${picked} pt as ${value} ${unit}`);
  }
});

// ── The calibrated triangle through the calibrate routes ────────────────────

test('the triangle reads 8 / 6 / 10 ft and 24 ft2 at 1:48, and 4 / 3 / 5 ft and 6 ft2 at 1:24', () => {
  const doc = openDocument();
  const ann = addViewport(doc, { scaleString: '1:48', units: 'ft' });
  assertTriangle(triangle(), [8, 6, 10, 24], 'ft', '1:48');
  ann.scaleString = '1:24';
  invalidateScaleRegionCache();
  assertTriangle(triangle(), [4, 3, 5, 6], 'ft', '1:24');
});

test('Real length: the 144 pt side typed as 8 ft gives 8 / 6 / 10 ft and 24 ft2', () => {
  const doc = openDocument();
  const ann = addViewport(doc);
  applyRealLength(ann, 144, 8, 'ft');
  assertTriangle(triangle(), [8, 6, 10, 24], 'ft', 'Real length');
  // And as 4 ft: 1:24.
  applyRealLength(ann, 144, 4, 'ft');
  assertTriangle(triangle(), [4, 3, 5, 6], 'ft', 'Real length, 4 ft');
});

test('Apply Scale to Viewport, Calibrate: the 144 pt side typed as 8 ft gives 8 / 6 / 10 ft and 24 ft2', () => {
  const doc = openDocument();
  const ann = addViewport(doc);
  const left = initialViewportForm({}, ann, null);
  const picked = initialViewportForm({ initial: { label: 'Plan', form: { ...left, fromReference: false } }, pickedPoints: 144 }, ann, null);
  const values = viewportValuesFromForm({ ...picked, realText: '8', realUnit: 'ft' }, 'Plan', null, { decimal: '.' });
  assert.equal(nv.pasViewportToe(ann.id, values).ok, true);
  assertTriangle(triangle(), [8, 6, 10, 24], 'ft', 'viewport Calibrate');
});

test('Set Scale, Calibrate: the 144 pt side typed as 8 ft gives 8 / 6 / 10 ft and 24 ft2 on the page', () => {
  openDocument();
  const form = initialSetScaleForm({ referencePixelLength: 144 }, null, [], { system: 'imperial' });
  const commit = setScaleCommit({ ...form, realText: '8' }, { pageNum: 1, pageCount: 1, decimal: '.' });
  applyPageScale(commit.scaleData, commit.pages);
  assertTriangle(triangle(), [8, 6, 10, 24], 'ft', 'Set Scale Calibrate');
});

test('a pick that is no round paper length still reads the typed length in the viewport dialog', () => {
  // 143.7 points is 50.694166... mm; the paper field shows 50.6942. The
  // scale comes from the picked length, not from the four decimals shown.
  const doc = openDocument();
  const ann = addViewport(doc);
  const picked = initialViewportForm({ initial: { label: 'Plan', form: initialViewportForm({}, ann, null) }, pickedPoints: 143.7 }, ann, null);
  assert.deepEqual([picked.paperText, picked.paperUnit], ['50.6942', 'mm']);
  const values = viewportValuesFromForm({ ...picked, realText: '8', realUnit: 'ft' }, 'Plan', null, { decimal: '.' });
  assert.equal(nv.pasViewportToe(ann.id, values).ok, true);
  const d = calculateDistance(100, 100, 243.7, 100, 1);
  reads(d.value, 8, LENGTH_TOL, 'the picked 143.7 pt');
});

// ── Fault 3: Apply re-rounded the ratio when only the name was edited ───────

test('renaming a viewport in the dialog leaves its ratio, unit and equation as stored', () => {
  const doc = openDocument();
  const ann = addViewport(doc);
  const stored = applyRealLength(ann, 72, 2500, 'mm');
  assert.equal(stored, '1:98.4251968503937');
  const before = JSON.stringify({ scaleString: ann.scaleString, units: ann.units, equation: ann.equation });
  const opened = { region: JSON.parse(JSON.stringify(ann)), form: initialViewportForm({}, ann, null) };
  // The fields show the ratio to ten digits; that text is not the scale.
  assert.equal(opened.form.realText, '98.42519685');
  const values = viewportValuesFromForm(opened.form, 'Detail 7', opened, { decimal: '.' });
  assert.equal(values.scaleString, stored);
  assert.equal(nv.pasViewportToe(ann.id, values).ok, true);
  assert.equal(ann.label, 'Detail 7');
  assert.equal(JSON.stringify({ scaleString: ann.scaleString, units: ann.units, equation: ann.equation }), before);
  reads(calculateDistance(100, 100, 172, 100, 1).value, 2500, LENGTH_TOL, 'after the rename');
});

test('Apply with nothing edited is a no-op on the stored scale, also with only the precision changed', () => {
  const doc = openDocument();
  const ann = addViewport(doc, { scaleString: '1:53.421739130434784', units: 'mm' });
  const opened = { region: JSON.parse(JSON.stringify(ann)), form: initialViewportForm({}, ann, null) };
  const same = viewportValuesFromForm(opened.form, ann.label, opened, { decimal: '.' });
  assert.equal(nv.pasViewportToe(ann.id, same).ok, true);
  assert.equal(ann.scaleString, '1:53.421739130434784');
  const precise = viewportValuesFromForm({ ...opened.form, precision: 3 }, ann.label, opened, { decimal: '.' });
  assert.equal(nv.pasViewportToe(ann.id, precise).ok, true);
  assert.equal(ann.scaleString, '1:53.421739130434784');
  assert.equal(ann.precision, 3);
  // An edited equation is a new scale.
  const edited = viewportValuesFromForm({ ...opened.form, realText: '50' }, ann.label, opened, { decimal: '.' });
  assert.equal(edited.scaleString, '1:50');
});

test('a viewport scale is stored as given: no rounding to six digits on the way in', () => {
  const check = nv.controleerViewportInvoer({ label: 'A', scaleString: '1:98.4251968503937', units: 'mm' });
  assert.equal(check.waarden.scaleString, '1:98.4251968503937');
  // The forms a scale may be given in still read as before.
  assert.equal(nv.controleerViewportInvoer({ label: 'A', scaleString: '1/4" = 1\'-0"', units: 'ft' }).waarden.scaleString, '1:48');
  assert.equal(nv.controleerViewportInvoer({ label: 'A', scaleString: ' 1 : 75 ', units: 'mm' }).waarden.scaleString, '1:75');
  assert.equal(nv.controleerViewportInvoer({ label: 'A', scaleString: '2:1', units: 'mm' }).fout, 'schaal');
  // An equation's ratio: only float dust is removed, never digits.
  assert.equal(viewportScaleString(100.00000000000001), '1:100');
  assert.equal(viewportScaleString(100.000001), '1:100.000001');
  assert.equal(viewportScaleString(53.4217391), '1:53.4217391');
});

// ── Fault 2: the legacy dialog stored 1:100 mm on an unedited Apply ─────────

test('legacy Set Viewport Scale: Apply with nothing edited changes nothing', () => {
  for (const ann of [
    { scaleRatio: '1:53.4', pixelsPerUnit: 72 / (25.4 * 53.4), unit: 'mm', name: 'Detail A' },
    { scaleRatio: '1:48', pixelsPerUnit: 18, unit: 'ft', name: 'Detail B' },
    { scaleRatio: '', pixelsPerUnit: 17.3, unit: 'ft', name: 'Detail C' },
    { scaleRatio: '1:50', pixelsPerUnit: presetPixelsPerUnit(50), unit: 'mm', name: 'Detail D' },
    { scaleRatio: '1:50', pixelsPerUnit: presetPixelsPerUnit(50), unit: 'mm', name: '' },
  ]) {
    const before = JSON.stringify(ann);
    const opened = openedViewportScale(ann, false);
    assert.deepEqual(viewportScaleApply({ ...opened }, opened, ann, false), { kind: 'same' }, ann.name);
    assert.equal(JSON.stringify(ann), before);
  }
});

test('legacy Set Viewport Scale: a scale the preset list cannot show opens as what is stored', () => {
  // 1:53.4 opened as the preset 1:100 before, and 1:48 in feet as 1:48 mm.
  const odd = openedViewportScale({ scaleRatio: '1:53.4', pixelsPerUnit: 72 / (25.4 * 53.4), unit: 'mm' }, false);
  assert.deepEqual([odd.mode, odd.customValue, odd.customUnit, Number(odd.refPixels)], ['custom', '1', 'mm', 72 / (25.4 * 53.4)]);
  const feet = openedViewportScale({ scaleRatio: '1:48', pixelsPerUnit: 18, unit: 'ft' }, false);
  assert.deepEqual([feet.mode, feet.customValue, feet.customUnit, feet.refPixels], ['custom', '1', 'ft', '18']);
  const preset = openedViewportScale({ scaleRatio: '1:50', pixelsPerUnit: presetPixelsPerUnit(50), unit: 'mm' }, false);
  assert.deepEqual([preset.mode, preset.presetRatio], ['preset', '50']);
  // A new viewport (the tool drew it at 1:100 mm) starts at the preset.
  const fresh = openedViewportScale({ scaleRatio: '1:100', pixelsPerUnit: presetPixelsPerUnit(100), unit: 'mm', name: 'Viewport' }, true);
  assert.deepEqual([fresh.mode, fresh.presetRatio], ['preset', '100']);
});

test('legacy Set Viewport Scale: a rename keeps the scale, an edit stores what was typed', () => {
  const ann = { scaleRatio: '1:48', pixelsPerUnit: 18, unit: 'ft', name: 'Detail B' };
  const opened = openedViewportScale(ann, false);
  assert.deepEqual(viewportScaleApply({ ...opened, name: 'Section 2' }, opened, ann, false),
    { kind: 'store', pixelsPerUnit: 18, unit: 'ft', scaleRatio: '1:48', name: 'Section 2' });
  // 36 points for 1 ft: 1:24 in feet, 36 points per foot exactly.
  assert.deepEqual(viewportScaleApply({ ...opened, refPixels: '36' }, opened, ann, false),
    { kind: 'store', pixelsPerUnit: 36, unit: 'ft', scaleRatio: '', name: 'Detail B' });
  assert.deepEqual(viewportScaleApply({ ...opened, mode: 'preset', presetRatio: '200' }, opened, ann, false),
    { kind: 'store', pixelsPerUnit: presetPixelsPerUnit(200), unit: 'mm', scaleRatio: '1:200', name: 'Detail B' });
  // A new viewport is stored even when nothing was touched.
  const fresh = { scaleRatio: '1:100', pixelsPerUnit: presetPixelsPerUnit(100), unit: 'mm', name: 'Viewport' };
  const freshOpened = openedViewportScale(fresh, true);
  assert.equal(viewportScaleApply({ ...freshOpened }, freshOpened, fresh, true).kind, 'store');
  // Fields that are no scale store nothing.
  for (const bad of [{ customValue: '' }, { customValue: '0' }, { refPixels: 'abc' }, { refPixels: '-3' }, { customValue: '12abc' }]) {
    assert.deepEqual(viewportScaleApply({ ...opened, ...bad }, opened, ann, false), { kind: 'invalid' }, JSON.stringify(bad));
  }
});

// ── Fault 4: the paper unit changed after Calibrate kept the number ─────────

test('changing the paper unit after Calibrate converts the picked length: the scale stays', () => {
  // 144 points picked: 2 in on paper. Typed as 8 ft: 18 points per foot.
  const form = { ...initialSetScaleForm({ referencePixelLength: 144 }, null, [], { system: 'imperial' }), realText: '8' };
  assert.deepEqual([form.paperText, form.paperUnit], ['2', 'in']);
  const target = { pageNum: 1, pageCount: 1, decimal: '.' };
  assert.equal(setScaleCommit(form, target).scaleData.pixelsPerUnit, 18);
  const inMm = changePaperUnit(form, 'mm');
  // 2 in is 50.8 mm; before, the field kept "2" and the scale was 25.4 times off.
  assert.deepEqual([inMm.paperText, inMm.paperUnit, inMm.fromReference], ['50.8', 'mm', true]);
  reads(setScaleCommit(inMm, target).scaleData.pixelsPerUnit, 18, LENGTH_TOL, 'points per foot after in to mm');
  const back = changePaperUnit(changePaperUnit(inMm, 'cm'), 'in');
  assert.deepEqual([back.paperText, back.paperUnit], ['2', 'in']);
  assert.equal(setScaleCommit(back, target).scaleData.pixelsPerUnit, 18);
  // The fault: 2 mm = 8 ft is 0.7087 points per foot.
  reads(setScaleCommit({ ...form, paperUnit: 'mm', fromReference: false }, target).scaleData.pixelsPerUnit, 18 / 25.4, 1e-12,
    'what keeping the number gave');
});

test('a picked length that is no round number keeps its exact length through a unit change', () => {
  const form = { ...initialSetScaleForm({ referencePixelLength: 143.7 }, null, [], { system: 'imperial' }), realText: '8' };
  const target = { pageNum: 1, pageCount: 1, decimal: '.' };
  for (const unit of ['mm', 'cm', 'm', 'ft', 'in']) {
    const next = changePaperUnit(form, unit);
    reads(setScaleCommit(next, target).scaleData.pixelsPerUnit, 143.7 / 8, LENGTH_TOL, `paper in ${unit}`);
  }
});

test('a paper length the user typed keeps its number when the unit changes', () => {
  // Typed, not picked: the unit is part of what is being typed.
  const form = initialSetScaleForm({}, null, [], { system: 'imperial' });
  const typed = { ...form, paperText: '3', presetId: 'custom' };
  const next = changePaperUnit(typed, 'mm');
  assert.deepEqual([next.paperText, next.paperUnit, next.fromReference], ['3', 'mm', false]);
  // A picked length whose field was edited since is typed too.
  const edited = { ...initialSetScaleForm({ referencePixelLength: 144 }, null, [], { system: 'imperial' }), paperText: '2.5' };
  assert.deepEqual([changePaperUnit(edited, 'mm').paperText, changePaperUnit(edited, 'mm').fromReference], ['2.5', false]);
  assert.equal(changePaperUnit(form, 'yd'), form, 'an unknown unit changes nothing');
});

// ── Fault 9: 1,000 was read as 1 ────────────────────────────────────────────

test('1,000 where the decimal mark is a point is refused, never read as 1', () => {
  const point = { decimal: '.' };
  for (const text of ['1,000', '1,000 mm', '12,500', '1,234,567', '2,500.5']) {
    assert.equal(parseEquationLength(text, 'mm', point), null, text);
  }
  // A comma that cannot be a thousands group is still a decimal comma.
  assert.equal(parseEquationLength('0,25', 'in', point), 0.25);
  assert.equal(parseEquationLength('2,5', 'm', point), 2.5);
  assert.equal(parseEquationLength('1000', 'mm', point), 1000);
  assert.equal(parseEquationLength('1.000', 'mm', point), 1);
  // Where the decimal mark is a comma, 1,000 is 1.000.
  assert.equal(parseEquationLength('1,000', 'mm', { decimal: ',' }), 1);
  // A ratio typed as 1:1,000 is not 1:1.
  assert.equal(parseRatioInput('1:1,000', point), null);
  assert.equal(parseRatioInput('1:1000', point), 1000);
  assert.equal(parseRatioInput('1:53,42', point), 53.42);
});

test('Set Scale and the viewport dialog name the reason and store nothing', () => {
  const doc = openDocument();
  const base = initialSetScaleForm({}, null, [], { system: 'metric' });
  const typed = { ...base, paperText: '1', paperUnit: 'mm', realText: '1,000', realUnit: 'mm', presetId: 'custom' };
  const target = { pageNum: 1, pageCount: 1, decimal: '.' };
  assert.deepEqual(setScaleCommit(typed, target), { error: 'ambiguousNumber' });
  assert.equal(paginaOfDocumentSchaal(doc, 1), null, 'no scale was set');
  assert.deepEqual(setScaleCommit({ ...typed, realText: '' }, target), { error: 'invalidEquation' });
  // Typed as 1000 it is 1:1000: 72 / 25.4 / 1000 points per millimetre.
  reads(setScaleCommit({ ...typed, realText: '1000' }, target).scaleData.pixelsPerUnit, 72 / 25.4 / 1000, LENGTH_TOL, '1:1000');
  // Calibrate: the real length typed as 1,000.
  const picked = { ...initialSetScaleForm({ referencePixelLength: 72 }, null, [], { system: 'metric' }), realText: '1,000', realUnit: 'mm' };
  assert.deepEqual(setScaleCommit(picked, target), { error: 'ambiguousNumber' });
  assert.deepEqual(viewportValuesFromForm(typed, 'Plan', null, { decimal: '.' }), { error: 'ambiguousNumber' });
  // Where the decimal mark is a comma it is 1.000 mm, as typed there.
  reads(setScaleCommit(typed, { ...target, decimal: ',' }).scaleData.pixelsPerUnit, 72 / 25.4, LENGTH_TOL, 'decimal comma');
});

// ── Review: one rule for the decimal mark, exact ratios, fractions ──────────

test('a lone 0 before the comma is a decimal: 1:0,125 and 0,125" = 1\' are accepted', () => {
  const point = { decimal: '.' };
  assert.equal(parseRatioInput('1:0,125', point), 0.125);
  // 0.125 in for 1 ft: 12 / 0.125 = 96.
  assert.equal(parseRatioInput('0,125" = 1\'', point), 96);
  assert.equal(parseEquationLength('0,125', 'in', point), 0.125);
  assert.equal(parseEquationLength('0,125"', 'in', point), 0.125);
  // Where the mark is a comma both marks are decimals: the fields show a point.
  assert.equal(parseEquationLength('1,000', 'mm', { decimal: 'either' }), 1);
  assert.equal(parseEquationLength('1.000', 'mm', { decimal: 'either' }), 1);
  assert.equal(parseRatioInput('1:1,000', { decimal: 'either' }), 1);
});

test('a ratio typed on both sides is exact: whole ratios come out whole', () => {
  const point = { decimal: '.' };
  for (const [text, n] of [['1 cm = 1 m', 100], ['1/4" = 1\'-0"', 48], ['3/32" = 1\'', 128], ['1 in = 30 ft', 360],
    ['1 mm = 0.1 m', 100], ['3/8" = 1\'', 32], ['0.3 in = 3 ft', 120], ['1 : 100', 100]]) {
    assert.equal(parseRatioInput(text, point), n, text);
    const check = nv.controleerViewportInvoer({ label: 'A', scaleString: text, units: 'm' });
    assert.equal(check.waarden.scaleString, `1:${n}`, text);
  }
  // The same through the equation fields of the dialogs.
  for (const [paper, pu, real, ru, n] of [['1', 'cm', '1', 'm', 100], ['1/4', 'in', '1', 'ft', 48], ['3/32', 'in', '1', 'ft', 128],
    ['1', 'in', '30', 'ft', 360], ['1', 'mm', '0.1', 'm', 100], ['0.3', 'in', '3', 'ft', 120], ['1 1/2', 'in', '1', 'ft', 8]]) {
    assert.equal(equationRatio(parseScaleEquation(paper, pu, real, ru, point)), n, `${paper} ${pu} = ${real} ${ru}`);
    const form = { ...initialSetScaleForm({}, null, [], { system: 'metric' }), paperText: paper, paperUnit: pu, realText: real, realUnit: ru };
    assert.equal(viewportValuesFromForm(form, 'A', null, point).scaleString, `1:${n}`);
  }
});

test('property: 1 mm against k written in any metric unit, and 1 in against k/12 ft, is 1:k exactly', () => {
  const point = { decimal: '.' };
  // k / 10^p as decimal text without float arithmetic.
  const shifted = (k, p) => {
    const digits = String(k).padStart(p + 1, '0');
    const text = `${digits.slice(0, -p) || '0'}.${digits.slice(-p)}`.replace(/\.?0+$/, '');
    return p ? text : String(k);
  };
  for (let k = 1; k <= 3000; k++) {
    for (const [unit, p] of [['mm', 0], ['cm', 1], ['m', 3]]) {
      const real = shifted(k, p);
      assert.equal(equationRatio(parseScaleEquation('1', 'mm', real, unit, point)), k, `1 mm = ${real} ${unit}`);
      assert.equal(parseRatioInput(`1 mm = ${real} ${unit}`, point), k, `1 mm = ${real} ${unit}`);
    }
    // k inches of real length for one inch of paper, typed as feet and inches.
    const feet = `${Math.floor(k / 12)}' ${k % 12}"`;
    assert.equal(equationRatio(parseScaleEquation('1', 'in', feet, 'ft', point)), k, `1 in = ${feet}`);
    // 1/16 in of paper for k/16 in: 1:k.
    assert.equal(equationRatio(parseScaleEquation('1/16', 'in', `${k}/16"`, 'in', point)), k, `1/16 in = ${k}/16"`);
  }
});

test('a ratio a 1:N cannot carry is refused with its reason, never stored empty', () => {
  const point = { decimal: '.' };
  const form = initialSetScaleForm({}, null, [], { system: 'metric' });
  const tiny = { ...form, paperText: '1', paperUnit: 'm', realText: '0.0000001', realUnit: 'mm' };
  assert.deepEqual(viewportValuesFromForm(tiny, 'A', null, point), { error: 'scaleOutOfRange' });
  assert.equal(viewportScaleString(1e-7), '');
  assert.equal(nv.controleerViewportInvoer({ label: 'A', scaleString: '', units: 'mm' }).fout, 'schaal');
  // A stored 1:N that reads as a number is kept as its text, whatever its size.
  assert.equal(nv.controleerViewportInvoer({ label: 'A', scaleString: '1:0.0000001', units: 'mm' }).waarden.scaleString, '1:0.0000001');
  // One worked out from an equation that a plain decimal cannot carry is refused.
  assert.equal(nv.controleerViewportInvoer({ label: 'A', scaleString: '1 m = 0.0000001 mm', units: 'mm' }).fout, 'schaal');
  const doc = openDocument();
  const ann = addViewport(doc);
  assert.equal(nv.pasViewportToe(ann.id, { label: 'A', scaleString: '', units: 'mm' }).ok, false);
  assert.equal(ann.scaleString, '1:100', 'the viewport keeps its scale');
});

test('11/16" is eleven sixteenths in Set Scale and Calibrate, 5\' 11/16" is 60.6875 in, 17/2" is 8.5 in', () => {
  const point = { decimal: '.' };
  assert.equal(parseEquationLength('11/16"', 'in', point), 0.6875);
  assert.equal(parseEquationLength('5\' 11/16"', 'in', point), 60.6875);
  assert.equal(parseEquationLength('17/2"', 'in', point), 8.5);
  const target = { pageNum: 1, pageCount: 1, decimal: '.' };
  const base = { ...initialSetScaleForm({}, null, [], { system: 'imperial' }), presetId: 'custom' };
  // Set Scale: 11/16" of paper for 1 ft is 0.6875 x 72 = 49.5 points per foot
  // (read as 1 1/16" it was 76.5); 17/2" for 1 ft is 8.5 x 72 = 612.
  assert.equal(setScaleCommit({ ...base, paperText: '11/16"', paperUnit: 'in', realText: '1', realUnit: 'ft' }, target).scaleData.pixelsPerUnit, 49.5);
  assert.equal(setScaleCommit({ ...base, paperText: '17/2"', paperUnit: 'in', realText: '1', realUnit: 'ft' }, target).scaleData.pixelsPerUnit, 612);
  // 1 in of paper for 5' 11/16": 72 points for 60.6875 in, 72 x 12 / 60.6875 points per foot.
  reads(setScaleCommit({ ...base, paperText: '1', paperUnit: 'in', realText: '5\' 11/16"', realUnit: 'ft' }, target).scaleData.pixelsPerUnit,
    864 / 60.6875, LENGTH_TOL, 'points per foot');
  // Calibrate: 144 points picked, typed as each length; the pick reads it.
  const doc = openDocument();
  for (const [text, feet] of [['11/16"', 0.6875 / 12], ['5\' 11/16"', 60.6875 / 12], ['17/2"', 8.5 / 12]]) {
    const picked = { ...initialSetScaleForm({ referencePixelLength: 144 }, null, [], { system: 'imperial' }), realText: text };
    const commit = setScaleCommit(picked, target);
    applyPageScale(commit.scaleData, commit.pages);
    const d = calculateDistance(100, 100, 244, 100, 1);
    assert.equal(d.unit, 'ft');
    reads(d.value, feet, LENGTH_TOL, `Set Scale Calibrate, ${text}`);
    // And through the viewport dialog's Calibrate.
    const ann = addViewport(doc);
    const form = initialViewportForm({ initial: { label: 'Plan', form: initialViewportForm({}, ann, null) }, pickedPoints: 144 }, ann, null);
    const values = viewportValuesFromForm({ ...form, realText: text, realUnit: 'ft' }, 'Plan', null, point);
    assert.equal(nv.pasViewportToe(ann.id, values).ok, true, text);
    reads(calculateDistance(100, 100, 244, 100, 1).value, feet, LENGTH_TOL, `viewport Calibrate, ${text}`);
    doc.annotations.length = 0;
    invalidateScaleRegionCache();
  }
});

test('legacy viewport: 1,000 in a custom field is refused where the decimal mark is a point', () => {
  const ann = { scaleRatio: '', pixelsPerUnit: 18, unit: 'ft', name: 'Detail' };
  const opened = openedViewportScale(ann, false);
  const point = { decimal: '.' };
  assert.deepEqual(viewportScaleApply({ ...opened, customValue: '1,000' }, opened, ann, false, point), { kind: 'invalid' });
  assert.deepEqual(viewportScaleApply({ ...opened, refPixels: '2,500' }, opened, ann, false, point), { kind: 'invalid' });
  // 0,5 is a decimal: 18 points for 0.5 ft is 36 points per foot.
  assert.equal(viewportScaleApply({ ...opened, customValue: '0,5' }, opened, ann, false, point).pixelsPerUnit, 36);
  assert.equal(viewportScaleApply({ ...opened, customValue: '1,000' }, opened, ann, false, { decimal: 'either' }).pixelsPerUnit, 18);
});

test('legacy viewport Scale property: read whole, in the viewport\'s unit, the same ratio is no change', () => {
  const point = { decimal: '.' };
  const mm = { scaleRatio: '1:100', pixelsPerUnit: presetPixelsPerUnit(100), unit: 'mm' };
  // 53.4 was cut to 53 before: 1:53.4 in mm is 72 / 25.4 / 53.4 points per mm.
  const typed = viewportRatioCommit(mm, '53.4', point);
  assert.equal(typed.scaleRatio, '1:53.4');
  assert.equal(typed.unit, 'mm');
  reads(typed.pixelsPerUnit, 72 / 25.4 / 53.4, LENGTH_TOL, '1:53.4 in mm');
  // A viewport in feet stays in feet: 1:48 is 18 points per foot (it became 1:48 mm).
  const ft = { scaleRatio: '1:24', pixelsPerUnit: 36, unit: 'ft' };
  assert.deepEqual(viewportRatioCommit(ft, '48', point), { kind: 'store', pixelsPerUnit: 18, unit: 'ft', scaleRatio: '1:48' });
  // The ratio it has: nothing to store.
  assert.deepEqual(viewportRatioCommit(ft, '24', point), { kind: 'same' });
  assert.deepEqual(viewportRatioCommit(mm, 100, point), { kind: 'same' });
  assert.deepEqual(viewportRatioCommit({ scaleRatio: '1:53.4', pixelsPerUnit: 0.053, unit: 'mm' }, '1:53.4', point), { kind: 'same' });
  for (const bad of ['', 'abc', '0', '-5', '1,000', '53.4abc']) assert.deepEqual(viewportRatioCommit(mm, bad, point), { kind: 'invalid' }, bad);
});

test('a typed paper length whose unit is switched: the ratio beside it follows at once', () => {
  // The number stays (the unit is part of what is being typed); the ratio
  // the dialogs show next to the equation is that of the new equation.
  const form = { ...initialSetScaleForm({}, null, [], { system: 'imperial' }), presetId: 'custom',
    paperText: '1', paperUnit: 'in', realText: '8', realUnit: 'ft' };
  assert.equal(formRatioText(form), '1:96');
  const inMm = changePaperUnit(form, 'mm');
  assert.deepEqual([inMm.paperText, inMm.paperUnit], ['1', 'mm']);
  // 8 ft is 2438.4 mm.
  assert.equal(formRatioText(inMm), '1:2438');
});
