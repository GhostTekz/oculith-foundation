// Count tally rows (count-tally.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { tallyRows, tallyTotal } from './count-tally.js';

const c = (categoryId, number, page = 1, extra = {}) => ({ type: 'count', categoryId, number, page, ...extra });

test('rows per category, this page or the whole document, with the last numbered count', () => {
  const anns = [c('dup', 1), c('dup', 3), c('dup', 2, 2), c('gfi', 1, 1, { subject: 'GFCI receptacle', symbolId: 'elec.rec.gfci' }), { type: 'box' }];
  const cats = [{ id: 'dup', name: 'Duplex receptacle', color: '#2563eb', markerStyle: 'symbol', symbolId: 'elec.rec.duplex' }];
  const page1 = tallyRows(anns, { categories: cats, page: 1, nameOf: (a) => a.subject });
  assert.deepEqual(page1.map((r) => [r.name, r.count]), [['Duplex receptacle', 2], ['GFCI receptacle', 1]]);
  assert.equal(page1[0].last.number, 3);
  assert.equal(page1[1].symbolId, 'elec.rec.gfci', 'an unknown category takes its look from its counts');
  const all = tallyRows(anns, { categories: cats, nameOf: (a) => a.subject });
  assert.equal(all[0].count, 3);
  assert.equal(tallyTotal(all), 4);
});

test('the active category is listed at zero', () => {
  const rows = tallyRows([], { categories: [{ id: 'x', name: 'Exit sign' }], include: ['x', 'missing'] });
  assert.deepEqual(rows.map((r) => [r.name, r.count]), [['Exit sign', 0]]);
});
