import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scaleCheck, SCALE_CHECK_GOOD_PCT } from './scale-check.js';
import { ratioPixelsPerUnit } from './scale-entry.js';

test('the length a 1/4" = 1\'-0" scale gives two picked points, against the known one', () => {
  const scale = { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft' };
  // 1 inch on paper (72 pt) is 4 ft at 1/4" = 1'-0".
  const r = scaleCheck(72, scale, 4, 'ft');
  assert.ok(Math.abs(r.measured - 4) < 1e-9);
  assert.ok(Math.abs(r.errorPct) < 1e-9);
  // Known as 48 in: the same.
  assert.ok(Math.abs(scaleCheck(72, scale, 48, 'in').errorPct) < 1e-9);
  // The dimension is really 3'-11": the scale measures 2.13 % long.
  const off = scaleCheck(72, scale, 47 / 12, 'ft');
  assert.ok(off.errorPct > 2 && off.errorPct < 2.2);
  assert.ok(Math.abs(off.errorPct) > SCALE_CHECK_GOOD_PCT);
});

test('a metric scale checked in metres', () => {
  const scale = { pixelsPerUnit: ratioPixelsPerUnit(100, 'mm'), unit: 'mm' };
  const r = scaleCheck(72, scale, 2.54, 'm'); // 25.4 mm on paper is 2.54 m at 1:100
  assert.ok(Math.abs(r.errorPct) < 1e-9);
});

test('nothing to check without a scale, a distance or a known length', () => {
  assert.equal(scaleCheck(0, { pixelsPerUnit: 1, unit: 'mm' }, 1, 'mm'), null);
  assert.equal(scaleCheck(10, null, 1, 'mm'), null);
  assert.equal(scaleCheck(10, { pixelsPerUnit: 1, unit: 'mm' }, 0, 'mm').errorPct, null);
});
