// Offset, Multiply, a length typed while dragging a grip, the style-type
// editor and Dynamic Fill store what the user set:
//  - Offset offers the last distance as the same distance in the sheet's
//    unit (12 in was offered as 12 on a sheet in millimetres);
//  - a Multiply unit switch does not round the typed offset;
//  - 12' 6" typed during a grip drag sets the length (it set nothing);
//  - an emptied number field stores nothing (it stored 0).
//
// Tolerance: unit conversions are one product and one quotient of exact
// numbers, so at most 4 roundings of 2^-53 each (4.4e-16 relative); the
// bound used is 1e-15 relative, and a value 4e-15 off fails (the control).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { offsetPrefill } = await import('./offset-entry.js');
const { offsetDistanceToPoints } = await import('./offset-geometry.js');
const {
  appliedOffsetPoints, offsetField, switchedOffsetField, typedOffsetField, typedOffsetNumber,
} = await import('./multiply-entry.js');
const { eenheidVoor, nieuwEindpuntVoorInvoer, pixelsPerEenheidVoor } = await import('./grip-lengte.js');
const { MM_TO_PT, shownMm, typedHatchScale, typedMmToPt } = await import('../annotations/style-type-entry.js');
const { nieuwEindpuntVoorInvoer: gripEnd } = await import('./grip-lengte.js');
const fill = await import('./dynamic-fill/session.js');

const TOL = 1e-15;
const within = (actual, expected, rel = TOL) => Math.abs(actual - expected) <= rel * Math.abs(expected);
const reads = (actual, expected, msg, rel = TOL) =>
  assert.ok(within(actual, expected, rel), `${msg}: ${actual} is not ${expected} within ${rel} relative`);

test('the tolerance has a failing control just outside it', () => {
  assert.equal(within(304.8 * (1 + 5e-16), 304.8), true);
  assert.equal(within(304.8 * (1 + 4e-15), 304.8), false);
});

// ── Fault 5: Offset reused the last number in a new unit ────────────────────

test('Offset offers the last distance as the same distance in this sheet\'s unit', () => {
  const inches = { value: 12, unit: 'in', calibrated: true };
  // The same unit: the same number.
  assert.equal(offsetPrefill(inches, { unit: 'in', calibrated: true }), 12);
  // 12 in is 304.8 mm, 30.48 cm, 0.3048 m and 1 ft (12 mm was offered before).
  assert.equal(offsetPrefill(inches, { unit: 'mm', calibrated: true }), 304.8);
  assert.equal(offsetPrefill(inches, { unit: 'cm', calibrated: true }), 30.48);
  assert.equal(offsetPrefill(inches, { unit: 'm', calibrated: true }), 0.3048);
  assert.equal(offsetPrefill(inches, { unit: 'ft', calibrated: true }), 1);
  // 2500 mm is 2.5 m; 3.2 m is 3200 mm; 150 mm is 5.905511811... in.
  assert.equal(offsetPrefill({ value: 2500, unit: 'mm', calibrated: true }, { unit: 'm', calibrated: true }), 2.5);
  assert.equal(offsetPrefill({ value: 3.2, unit: 'm', calibrated: true }, { unit: 'mm', calibrated: true }), 3200);
  reads(offsetPrefill({ value: 150, unit: 'mm', calibrated: true }, { unit: 'in', calibrated: true }), 150 / 25.4, '150 mm in inches');
  reads(offsetPrefill({ value: 12.5, unit: 'ft', calibrated: true }, { unit: 'mm', calibrated: true }), 3810, '12.5 ft in mm');
});

test('Offset: page points and a calibrated unit are not the same distance, so nothing is offered', () => {
  const points = { value: 12, unit: 'pt', calibrated: false };
  assert.equal(offsetPrefill(points, { unit: 'mm', calibrated: true }), null);
  assert.equal(offsetPrefill({ value: 12, unit: 'in', calibrated: true }, { unit: 'pt', calibrated: false }), null);
  assert.equal(offsetPrefill(points, { unit: 'pt', calibrated: false }), 12);
  assert.equal(offsetPrefill(null, { unit: 'mm', calibrated: true }), null);
});

test('Offset: the offered distance is the same length on the sheet as the one typed', () => {
  // Typed 12 on a sheet at 1:48 in inches (1.5 pt per inch); offered on a
  // sheet at 1:48 in millimetres: both are 18 points.
  const inScale = { pixelsPerUnit: 72 / 48, unit: 'in', calibrated: true };
  const mmScale = { pixelsPerUnit: 72 / 25.4 / 48, unit: 'mm', calibrated: true };
  const typed = offsetDistanceToPoints(12, inScale);
  assert.equal(typed, 18);
  const offered = offsetPrefill({ value: 12, unit: 'in', calibrated: true }, mmScale);
  reads(offsetDistanceToPoints(offered, mmScale), 18, 'the offered distance in points');
  // The fault: 12 mm at that scale is 0.7087 points.
  reads(offsetDistanceToPoints(12, mmScale), 18 / 25.4, 'what the bare number gave', 1e-12);
});

// ── Fault 6: the Multiply unit switch rounded to three decimals ─────────────

const MM = { unit: 'mm', perUnit: 72 / 25.4 / 100 }; // 1:100 in mm
const PT = { unit: 'pt', perUnit: 1 };

test('Multiply: switching the unit and back gives the typed offset again', () => {
  const typed = typedOffsetField(offsetField('0'), '1000.1234');
  const inPoints = switchedOffsetField(typed, MM, PT);
  // 1000.1234 mm at 1:100 is 10.001234 mm on paper: 28.34995464566929 pt.
  reads(typedOffsetNumber(inPoints.text), 1000.1234 * 72 / 25.4 / 100, 'shown in points');
  assert.notEqual(inPoints.text, '28.35', 'not cut to three decimals');
  const back = switchedOffsetField(inPoints, PT, MM);
  assert.equal(back.text, '1000.1234');
  assert.equal(back.back, null);
  // The fault: 28.35 pt back in mm was 1000.125.
  reads(Math.round(28.35 / MM.perUnit * 1000) / 1000, 1000.125, 'what three decimals gave', 1e-12);
});

test('Multiply: what is applied after a switch is the typed distance', () => {
  const inPoints = switchedOffsetField(offsetField('1000.1234'), MM, PT);
  // Copy with the unit left on points: the offset in page points.
  reads(typedOffsetNumber(inPoints.text) * PT.perUnit, 1000.1234 * MM.perUnit, 'applied in points');
});

test('Multiply: a value typed after the switch is converted, not restored', () => {
  const inPoints = switchedOffsetField(offsetField('1000.1234'), MM, PT);
  const edited = typedOffsetField(inPoints, '36');
  assert.equal(edited.back, null);
  const back = switchedOffsetField(edited, PT, MM);
  // 36 pt is half an inch on paper, 12.7 mm, 1270 mm at 1:100.
  reads(typedOffsetNumber(back.text), 1270, '36 pt in mm at 1:100');
  // Typing the shown text again keeps the way back.
  assert.equal(switchedOffsetField(typedOffsetField(inPoints, inPoints.text), PT, MM).text, '1000.1234');
  // Text that is no number, or the same unit, is left as it is.
  assert.equal(switchedOffsetField(offsetField('abc'), MM, PT).text, 'abc');
  assert.equal(switchedOffsetField(offsetField('5'), MM, MM).text, '5');
  assert.equal(switchedOffsetField(offsetField('-12,5'), PT, MM).text, String(-12.5 / MM.perUnit));
});

// ── Fault 7: feet and inches typed during a grip drag set nothing ───────────

test('12\' 6" typed while dragging a grip sets 12.5 ft', () => {
  // 1:48 in feet: 18 points per foot. 12'-6" is 12.5 ft: 225 points.
  const fixed = { x: 100, y: 100 };
  const dragged = { x: 180, y: 100 };
  const scale = { pixelsPerUnit: 18, unit: 'ft', calibrated: true };
  const unit = eenheidVoor({ type: 'line' }, scale);
  assert.equal(unit, 'ft');
  const px = pixelsPerEenheidVoor({ type: 'line' }, scale.pixelsPerUnit);
  for (const text of ['12\' 6"', '12\'-6"', '12\'6', '150"', '12.5\'']) {
    const p = nieuwEindpuntVoorInvoer(text, fixed, dragged, px, null, unit);
    assert.ok(p, `${text} sets the end point`);
    reads(p.x - fixed.x, 225, `${text}: length in points`);
    assert.equal(p.y, 100);
  }
  // The plain number in the unit is the same point.
  assert.deepEqual(nieuwEindpuntVoorInvoer('12.5', fixed, dragged, px, null, unit), { x: 325, y: 100 });
  // The fault: without the unit the typed length set nothing.
  assert.equal(nieuwEindpuntVoorInvoer('12\' 6"', fixed, dragged, px), null);
});

test('typed feet and inches are read in the unit the dragged markup measures in', () => {
  const fixed = { x: 0, y: 0 };
  const dragged = { x: 10, y: 0 };
  // A sheet in millimetres at 1:100: 12'-6" is 3810 mm, 108 points.
  const mm = { pixelsPerUnit: 72 / 25.4 / 100, unit: 'mm', calibrated: true };
  const p = nieuwEindpuntVoorInvoer('12\' 6"', fixed, dragged, mm.pixelsPerUnit, null, eenheidVoor({ type: 'arrow' }, mm));
  reads(p.x, 108, '3810 mm at 1:100 in points');
  // A dimension line with its own scale: its own unit (0.5 in per point).
  const own = { type: 'measureDistance', measureScale: 0.5, measureUnit: 'in' };
  assert.equal(eenheidVoor(own, mm), 'in');
  const q = nieuwEindpuntVoorInvoer('12\' 6"', fixed, dragged, pixelsPerEenheidVoor(own, mm.pixelsPerUnit), null, eenheidVoor(own, mm));
  reads(q.x, 300, '150 in at 0.5 in per point');
  // No scale: feet and inches have no length in page points; nothing is set.
  const none = { pixelsPerUnit: 1, unit: 'pt', calibrated: false };
  assert.equal(eenheidVoor({ type: 'line' }, none), null);
  assert.equal(nieuwEindpuntVoorInvoer('12\' 6"', fixed, dragged, 1, null, null), null);
});

// ── Fault 8: an emptied number field stored 0 ───────────────────────────────

test('style types: an empty field or text that is no number stores nothing', () => {
  for (const text of ['', '  ', 'abc', '0', '-1', '1.2.3', '12abc']) {
    assert.equal(typedMmToPt(text), null, JSON.stringify(text));
    assert.equal(typedHatchScale(text), null, JSON.stringify(text));
  }
});

test('style types: a typed thickness is stored as typed, not rounded to a hundredth of a point', () => {
  // 0.35 mm is 0.35 x 72 / 25.4 = 0.99212598... pt (0.99 pt, 0.34925 mm, before).
  const pt = typedMmToPt('0.35');
  reads(pt, 0.35 * 72 / 25.4, '0.35 mm in points');
  reads(pt / MM_TO_PT, 0.35, 'read back in mm');
  assert.equal(within(0.99 / MM_TO_PT, 0.35), false, 'the rounded point value is not 0.35 mm');
  assert.equal(shownMm(pt), 0.35);
  // 0.5 mm is 360 / 254 points: 1.41732283464566929..., rounded once.
  assert.equal(typedMmToPt('0,5', { decimal: '.' }), 1.4173228346456692);
  assert.equal(typedHatchScale('150'), 150);
  assert.equal(typedHatchScale('62.5'), 62.5);
});

test('Dynamic Fill: an emptied gap or line weight keeps the setting', () => {
  fill.setOptions({ gap: 7, minWeight: 0.35 });
  assert.deepEqual([fill.options().gap, fill.options().minWeight], [7, 0.35]);
  for (const text of ['', ' ', 'abc', '-3']) {
    fill.setOptions({ gap: text });
    fill.setOptions({ minWeight: text });
    assert.deepEqual([fill.options().gap, fill.options().minWeight], [7, 0.35], JSON.stringify(text));
  }
  // A typed number, a typed 0 included, is stored.
  fill.setOptions({ gap: '12' });
  fill.setOptions({ minWeight: '0,5' });
  assert.deepEqual([fill.options().gap, fill.options().minWeight], [12, 0.5]);
  fill.setOptions({ gap: '0', minWeight: 0 });
  assert.deepEqual([fill.options().gap, fill.options().minWeight], [0, 0]);
  assert.equal(fill.typedSetting('', 7), 7);
  assert.equal(fill.typedSetting(NaN, 7), 7);
  assert.equal(fill.typedSetting('3.25', 7), 3.25);
});

// ── Review: float dust, one unit in the last place, thousands groups ────────

test('Offset: the offered distance has no float dust', () => {
  // 0.13 in is 3.302 mm (0.13 x 25.4 in doubles is 3.3020000000000005).
  assert.equal(offsetPrefill({ value: 0.13, unit: 'in', calibrated: true }, { unit: 'mm', calibrated: true }), 3.302);
  assert.equal(offsetPrefill({ value: 0.1, unit: 'ft', calibrated: true }, { unit: 'in', calibrated: true }), 1.2);
  assert.equal(offsetPrefill({ value: 3.302, unit: 'mm', calibrated: true }, { unit: 'in', calibrated: true }), 0.13);
  // Every hundredth of an inch up to 20 in is its exact millimetres.
  for (let i = 1; i <= 2000; i++) {
    const mm = offsetPrefill({ value: i / 100, unit: 'in', calibrated: true }, { unit: 'mm', calibrated: true });
    assert.equal(mm, Number((i * 0.254).toFixed(3)), `${i / 100} in`);
  }
});

test('Multiply: after a switch that is not edited, the typed offset is what is applied', () => {
  // Typed 3044.707 pt, switched to the sheet's unit, Copy: 3044.707 pt
  // (the shown value converted back gave 3044.7070000000003).
  const typed = offsetField('3044.707');
  const shown = switchedOffsetField(typed, PT, MM);
  assert.equal(appliedOffsetPoints(shown, MM.unit, MM.perUnit), 3044.707);
  // Typed points are applied as typed whatever the scale and the value.
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 5000; i++) {
    const text = (rnd() * 5000).toFixed(i % 5);
    const scale = { unit: ['mm', 'cm', 'm', 'in', 'ft'][i % 5], perUnit: rnd() * 40 + 0.001 };
    const field = switchedOffsetField(offsetField(text), PT, scale);
    assert.equal(appliedOffsetPoints(field, scale.unit, scale.perUnit), Number(text), `${text} pt at ${scale.perUnit}`);
    // And through a second switch back.
    const back = switchedOffsetField(field, scale, PT);
    assert.equal(back.text, text);
    assert.equal(appliedOffsetPoints(back, 'pt', 1), Number(text));
  }
});

test('Multiply: an offset typed in the sheet unit is its points, rounded once', () => {
  // 1000.1234 mm at 1:100: the typed digits times the scale, one rounding.
  const direct = appliedOffsetPoints(offsetField('1000.1234'), MM.unit, MM.perUnit);
  reads(direct, 1000.1234 * 72 / 25.4 / 100, 'typed in mm');
  // Switched to points and left alone: the same points.
  const inPoints = switchedOffsetField(offsetField('1000.1234'), MM, PT);
  assert.equal(appliedOffsetPoints(inPoints, 'pt', 1), direct);
  // Negative offsets (left and up), a decimal comma, and text that is no number.
  assert.equal(appliedOffsetPoints(offsetField('-12,5'), 'pt', 1), -12.5);
  assert.equal(appliedOffsetPoints(offsetField('0'), 'pt', 1), 0);
  for (const bad of ['', 'abc', '1e3', '1.2.3']) assert.ok(Number.isNaN(appliedOffsetPoints(offsetField(bad), 'pt', 1)), bad);
});

test('1,000 where the decimal mark is a point is refused in the style-type fields', () => {
  const point = { decimal: '.' };
  for (const text of ['1,000', '12,500', '1,234,567']) {
    assert.equal(typedMmToPt(text, point), null, text);
    assert.equal(typedHatchScale(text, point), null, text);
  }
  // A lone 0 is no thousands group: 0,125 is a decimal.
  reads(typedMmToPt('0,125', point), 0.125 * 72 / 25.4, '0,125 mm');
  assert.equal(typedHatchScale('0,125', point), 0.125);
  // Where the mark is a comma, 1,000 is 1.000; a point stays a decimal mark.
  reads(typedMmToPt('1,000', { decimal: 'either' }), 72 / 25.4, 'decimal comma');
  assert.equal(typedHatchScale('1.000', { decimal: 'either' }), 1);
});

test('a fraction of an inch typed during a grip drag is that fraction', () => {
  // 18 pt per foot. 11/16" is 1.03125 pt, 5' 11/16" is 91.03125 pt, 17/2" is 12.75 pt.
  const fixed = { x: 0, y: 0 };
  for (const [text, points] of [['11/16"', 1.03125], ['5\' 11/16"', 91.03125], ['17/2"', 12.75]]) {
    reads(gripEnd(text, fixed, { x: 10, y: 0 }, 18, null, 'ft').x, points, text);
  }
});
