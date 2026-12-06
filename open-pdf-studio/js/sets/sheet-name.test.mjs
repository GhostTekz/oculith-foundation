// Sheet names (sheet-name.js): set number and title, else page label, else Page N.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sheetNameOf, sheetPartsOf, makeSheetNamer } from './sheet-name.js';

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

test('the number and the title apart, from the same sources as the name', () => {
  assert.deepEqual(sheetPartsOf({ register, filePath: 'c:/jobs/set.pdf', page: 1 }), { number: 'E-101', title: 'Lighting Plan Level 1' });
  assert.deepEqual(sheetPartsOf({ labels: [' E-201 ', '2'], filePath: 'x.pdf', page: 1 }), { number: 'E-201', title: '' });
  assert.deepEqual(sheetPartsOf({ labels: ['E-201', '2'], filePath: 'x.pdf', page: 2 }), { number: '', title: '' }, 'a label that is just the page number names nothing');
  assert.deepEqual(sheetPartsOf({ page: 3 }), { number: '', title: '' });
  const name = makeSheetNamer({ register, filePath: 'C:/jobs/set.pdf', labels: ['x', 'y', 'S-3'] });
  assert.deepEqual(name.parts(1), { number: 'E-101', title: 'Lighting Plan Level 1' });
  assert.deepEqual(name.parts(2), { number: 'E-102', title: '' }, 'the set wins over the page label');
  assert.deepEqual(name.parts(3), { number: 'S-3', title: '' });
  assert.deepEqual(name.parts(4), { number: '', title: '' });
  assert.equal(name.parts(1), name.parts(1), 'cached per page');
  for (const p of [1, 2, 3]) assert.equal(name(p), [name.parts(p).number, name.parts(p).title].filter(Boolean).join(' '));
});

test('a long set is named without walking the whole set once per page', () => {
  const big = Array.from({ length: 600 }, (_, i) => ({ label: `E-${1000 + i}`, title: `Plan ${i}`, filePath: i % 2 ? 'other.pdf' : 'Set.PDF', page: i + 1 }));
  let reads = 0;
  const counted = big.map((s) => ({ ...s, get filePath() { reads++; return s.filePath; } }));
  const name = makeSheetNamer({ register: counted, filePath: 'set.pdf' });
  const made = reads;
  for (let p = 1; p <= 600; p++) name.parts(p);
  assert.ok(reads - made <= 600, `${reads - made} path reads for 600 pages`);
  assert.deepEqual(name.parts(1), { number: 'E-1000', title: 'Plan 0' });
  assert.deepEqual(name.parts(2), { number: '', title: '' }, 'page 2 of the set is in another file');
  // The first sheet the set lists for a page names it, as before.
  const twice = makeSheetNamer({ filePath: 'a.pdf', register: [{ label: 'A-1', title: '', filePath: 'a.pdf', page: 1 }, { label: 'A-9', title: '', filePath: 'a.pdf', page: 1 }] });
  assert.equal(twice(1), 'A-1');
});

test("the drawing's own sheet title follows the page label; a title alone names the page", () => {
  const titles = ['Lighting Plan', 'General Notes', ''];
  assert.equal(sheetNameOf({ labels: ['E-201', '2', '3'], titles, filePath: 'x.pdf', page: 1 }), 'E-201 Lighting Plan');
  assert.equal(sheetNameOf({ labels: ['E-201', '2', '3'], titles, filePath: 'x.pdf', page: 2 }), 'General Notes');
  assert.equal(sheetNameOf({ labels: ['E-201', '2', '3'], titles, filePath: 'x.pdf', page: 3 }), 'Page 3');
  // The drawing set's own name still comes first.
  assert.equal(sheetNameOf({ register, labels: ['X-1'], titles: ['Other'], filePath: 'c:/jobs/set.pdf', page: 1 }), 'E-101 Lighting Plan Level 1');
  assert.equal(makeSheetNamer({ labels: ['E-201'], titles })(1), 'E-201 Lighting Plan');
});
