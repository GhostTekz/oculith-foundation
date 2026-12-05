import assert from 'node:assert/strict';
import test from 'node:test';

const { pixelsPerUnitFor, ratioPointsPerUnit, parseScaleString } = await import('./scale-string.js');
const { ratioPixelsPerUnit } = await import('./scale-entry.js');
const { scaleDataFromEquation } = await import('./scale-presets.js');

test('one ratio gives one scale, whichever way it was set: a scale string, the ratio, the paper-real equation', () => {
  assert.equal(pixelsPerUnitFor('1:100', 'mm'), 0.028346456692913385);
  for (const unit of ['mm', 'cm', 'm', 'in', 'ft']) {
    for (const n of [1, 2, 5, 10, 20, 24, 25, 27.5, 48, 50, 96, 100, 200, 250, 500, 1000, 1250]) {
      assert.equal(pixelsPerUnitFor(`1:${n}`, unit), ratioPixelsPerUnit(n, unit), `1:${n} ${unit}`);
      assert.equal(ratioPointsPerUnit(n, unit), ratioPixelsPerUnit(n, unit));
    }
  }
  for (const n of [10, 20, 50, 100, 200, 500]) {
    assert.equal(scaleDataFromEquation({ paperValue: 1, paperUnit: 'mm', realValue: n, realUnit: 'mm' }, {}).pixelsPerUnit,
      pixelsPerUnitFor(`1:${n}`, 'mm'), `1 mm = ${n} mm`);
  }
  assert.equal(pixelsPerUnitFor('1:48', 'ft'), 18);
  assert.equal(pixelsPerUnitFor('1:0', 'mm'), null);
  assert.equal(pixelsPerUnitFor('1:100', 'yd'), null);
  assert.equal(parseScaleString('1/50'), 50);
});
