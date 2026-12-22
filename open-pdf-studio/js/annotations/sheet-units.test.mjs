// Calibrate on a sheet with no scale opens Set Scale in the sheet's own
// units (sheet-units.js): the scale notes read from that page, else from the
// rest of the set, else the units used where the app runs. It used to open
// in inches and feet on every sheet, so on a metric sheet a typed 3900 read
// as 1:30223 until both units were changed to mm.

import assert from 'node:assert/strict';
import test from 'node:test';
import { sheetUnitSystem } from './sheet-units.js';
import { initialSetScaleForm, setScaleCommit } from './set-scale-form.js';

const metricNote = { ratio: 100, imperial: false, status: 'pending' };
const archNote = { ratio: 48, imperial: true, status: 'pending' };

test("the sheet's units come from its scale notes, then the set's, else none", () => {
  assert.equal(sheetUnitSystem({ scaleProposals: { 5: { pageScale: metricNote, views: [] } } }, 5), 'metric');
  assert.equal(sheetUnitSystem({ scaleProposals: { 5: { pageScale: null, views: [archNote, archNote] } } }, 5), 'imperial');
  // A rejected note is still the sheet's way of writing scales.
  assert.equal(sheetUnitSystem({ scaleProposals: { 5: { pageScale: { ...metricNote, status: 'rejected' }, views: [] } } }, 5), 'metric');
  // Nothing on the page: the other pages, by majority.
  const set = { scaleProposals: { 1: { pageScale: metricNote, views: [] }, 2: { pageScale: metricNote, views: [] }, 3: { pageScale: archNote, views: [] }, 5: { pageScale: null, views: [] } } };
  assert.equal(sheetUnitSystem(set, 5), 'metric');
  assert.equal(sheetUnitSystem({ scaleProposals: { 1: { pageScale: metricNote, views: [] }, 2: { pageScale: archNote, views: [] } } }, 5), null, 'a tie says nothing');
  assert.equal(sheetUnitSystem({}, 5), null);
  assert.equal(sheetUnitSystem(null, 5), null);
});

test('a calibration pick on a sheet with no scale opens in the sheet units, else in inches and feet as before', () => {
  const metric = initialSetScaleForm({ referencePixelLength: 72, sheetUnits: 'metric' }, null, [], { system: 'imperial' });
  assert.deepEqual([metric.paperText, metric.paperUnit, metric.realUnit], ['25.4', 'mm', 'mm']);
  // 25.4 mm picked, 2540 typed: 1:100 at once.
  const r = setScaleCommit({ ...metric, realText: '2540' }, { pageNum: 1, pageCount: 1 });
  assert.equal(r.scaleData.scaleRatio, '1:100');
  const imperial = initialSetScaleForm({ referencePixelLength: 54, sheetUnits: 'imperial' }, null, [], { system: 'metric' });
  assert.deepEqual([imperial.paperText, imperial.paperUnit, imperial.realUnit], ['0.75', 'in', 'ft']);
  const here = initialSetScaleForm({ referencePixelLength: 72 }, null, [], { system: 'metric' });
  assert.deepEqual([here.paperUnit, here.realUnit], ['in', 'ft'], 'no notes: inches and feet, whatever the locale');
  const us = initialSetScaleForm({ referencePixelLength: 54 }, null, [], { system: 'imperial' });
  assert.deepEqual([us.paperUnit, us.realUnit], ['in', 'ft']);
  // A scale already set keeps its own units.
  const kept = initialSetScaleForm({ referencePixelLength: 54, sheetUnits: 'metric' }, { pixelsPerUnit: 18, unit: 'ft' }, [], { system: 'metric' });
  assert.equal(kept.realUnit, 'ft');
});
