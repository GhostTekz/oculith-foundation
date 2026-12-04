// Sheet names (sheet-name.js): set number and title, else page label, else Page N.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sheetNameOf, makeSheetNamer } from './sheet-name.js';

const register = [{ label: 'E-101', title: 'Lighting Plan Level 1', filePath: 'C:\\Jobs\\Set.pdf', page: 1 },
  { label: 'E-102', title: '', filePath: 'C:/jobs/set.pdf', page: 2 }];

test('the drawing set names a page by number and title, matching the path loosely', () => {
  assert.equal(sheetNameOf({ register, filePath: 'c:/jobs/set.pdf', page: 1 }), 'E-101 Lighting Plan Level 1');
  assert.equal(sheetNameOf({ register, filePath: 'C:/jobs/set.pdf', page: 2 }), 'E-102');
});

test('without the set: the page label, unless it is just the number; then Page N', () => {
  assert.equal(sheetNameOf({ labels: ['E-201', '2'], filePath: 'x.pdf', page: 1 }), 'E-201');
  assert.equal(sheetNameOf({ labels: ['E-201', '2'], filePath: 'x.pdf', page: 2 }), 'Page 2');
  assert.equal(sheetNameOf({ page: 3, pageN: (p) => `Pagina ${p}` }), 'Pagina 3');
});

test('a namer caches per page', () => {
  const name = makeSheetNamer({ register, filePath: 'C:/jobs/set.pdf' });
  assert.equal(name(1), 'E-101 Lighting Plan Level 1');
  assert.equal(name(9), 'Page 9');
});
