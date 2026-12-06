import assert from 'node:assert/strict';
import test from 'node:test';
import {
  uniqueDurableMarkupId, validDurableMarkupId, derivedDurableMarkupId,
  noteFileMarkupId, fileMarkupIdSource, assignLoadedMarkupIds, markupIdPlan,
} from './durable-markup-id.js';

test('markup IDs accept only bounded inert ASCII', () => {
  for (const value of ['box_17', 'phase-a', '550e8400-e29b-41d4-a716-446655440000', 'ABCDEFGHIJKLMNOP']) {
    assert.equal(validDurableMarkupId(value), true);
  }
  for (const value of ['', '../box', 'box one', 'é', 'x'.repeat(65), '{a}', 'a.b', {}, null]) {
    assert.equal(validDurableMarkupId(value), false);
  }
});

test('a copied or duplicated ID is repaired without changing the first markup', () => {
  const used = new Set(['other-annotation']);
  assert.equal(uniqueDurableMarkupId('box-a', used), 'box-a');
  assert.equal(uniqueDurableMarkupId('box-a', used, () => 'box-b'), 'box-b');
  assert.equal(uniqueDurableMarkupId('../bad', used, () => 'box-c'), 'box-c');
  assert.deepEqual([...used], ['other-annotation', 'box-a', 'box-b', 'box-c']);
});

test('a derived ID is the same for the same file and never takes one in use', () => {
  const used = new Set(['m1', 'm1-p2-1']);
  assert.equal(derivedDurableMarkupId('m1', 2, used), 'm1-p2-2');
  assert.equal(derivedDurableMarkupId('m1', 2, new Set(['m1'])), 'm1-p2-1');
  const long = 'x'.repeat(64);
  const id = derivedDurableMarkupId(long, 12345, new Set());
  assert.equal(validDurableMarkupId(id), true);
});

test('the source of a loaded ID is kept beside the model, never on it', () => {
  const model = { id: 'a' };
  noteFileMarkupId(model, 'key');
  assert.equal(fileMarkupIdSource(model), 'key');
  assert.deepEqual(Object.keys(model), ['id']);
  noteFileMarkupId(model, 'bogus');
  assert.equal(fileMarkupIdSource(model), 'key');
  assert.equal(fileMarkupIdSource({ id: 'b' }), undefined);
});

test('a page read: file IDs first, in order of source and file; duplicates derived; made IDs kept unless taken', () => {
  const from = (id, source) => { const m = { id, page: 3 }; if (source) noteFileMarkupId(m, source); return m; };
  const models = [
    from('made-1'),            // made on load
    from('dup', 'nm'),         // /NM: a later key claims 'dup' first
    from('dup', 'key'),        // /OPS_MarkupIdV1
    from('dup', 'key'),        // the same key again: derived
    from('dup-p3-1', 'key'),   // a key the derived ID must not take
    from('in-doc', 'key'),     // already in the document (another page)
    from('run-7', 'data'),
    from('made-1'),            // a made ID that collides: a fresh one
  ];
  const used = new Set(['in-doc']);
  assignLoadedMarkupIds(models, used, 3);
  const ids = models.map((m) => m.id);
  assert.equal(ids[0], 'made-1');
  assert.equal(ids[2], 'dup', 'the first key keeps it');
  assert.equal(ids[4], 'dup-p3-1', 'a key in the file keeps its own');
  assert.equal(ids[6], 'run-7');
  assert.equal(ids[3], 'dup-p3-2');
  assert.equal(ids[1], 'dup-p3-3', 'an /NM that a key already carries is derived after the keys');
  assert.equal(ids[5], 'in-doc-p3-1');
  assert.notEqual(ids[7], 'made-1');
  assert.equal(new Set(ids).size, ids.length, 'all unique');
  assert.ok(ids.every(validDurableMarkupId));
  // The same file read again gives the same IDs (no random ID for a file ID).
  const again = [from('dup', 'key'), from('dup', 'key'), from('dup', 'nm')];
  assignLoadedMarkupIds(again, new Set(), 1);
  assert.deepEqual(again.map((m) => m.id), ['dup', 'dup-p1-1', 'dup-p1-2']);
});

// ── Who keeps an id that several pages carry: a rule, not the read order ──

// A file as its claims list it: per page a list of [source, id]. `read`
// reads its pages in the given order into one document (a set of used ids),
// each page with the plan of the whole file, and answers { 'page:index': id }.
const RANK = { key: 0, data: 1, nm: 2 };
function fileOf(pages) {
  const claims = pages.map((list) => list.filter(([source]) => source === 'key' || source === 'nm').map(([source, id]) => [RANK[source], id]));
  const read = (order, { plan = markupIdPlan(claims), used = new Set() } = {}) => {
    const out = {};
    for (const page of order) {
      const models = pages[page - 1].map(([source, id]) => { const m = { id, page }; if (source) noteFileMarkupId(m, source); return m; });
      assignLoadedMarkupIds(models, used, page, plan);
      models.forEach((m, i) => { out[`${page}:${i}`] = m.id; });
    }
    return out;
  };
  return { claims, read };
}
const orders = (n) => (n === 2 ? [[1, 2], [2, 1]] : [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]);

test('two pages carry the same /NM: the lower page keeps it, whichever page is read first', () => {
  const file = fileOf([[['nm', 'sq-1'], ['nm', 'ln-1']], [['nm', 'sq-1'], ['nm', 'sq-2']]]);
  const want = { '1:0': 'sq-1', '1:1': 'ln-1', '2:0': 'sq-1-p2-1', '2:1': 'sq-2' };
  for (const order of orders(2)) assert.deepEqual(file.read(order), want, `read ${order.join(' then ')}`);
  // The higher page read alone already has its derived id: nothing is renamed
  // when the lower page is read later.
  assert.deepEqual(file.read([2]), { '2:0': 'sq-1-p2-1', '2:1': 'sq-2' });
});

test('three pages read in every order give the same ids', () => {
  const file = fileOf([
    [['nm', 'a'], ['nm', 'b']],
    [['nm', 'a'], ['key', 'c'], ['nm', 'c']],
    [['nm', 'a'], ['nm', 'a'], ['nm', 'b'], ['key', 'c']],
  ]);
  const want = file.read([1, 2, 3]);
  assert.deepEqual(want, {
    '1:0': 'a', '1:1': 'b',
    '2:0': 'a-p2-1', '2:1': 'c', '2:2': 'c-p2-1',
    '3:0': 'a-p3-1', '3:1': 'a-p3-2', '3:2': 'b-p3-1', '3:3': 'c-p3-1',
  });
  for (const order of orders(3)) assert.deepEqual(file.read(order), want, `read ${order.join(', ')}`);
  assert.equal(new Set(Object.values(want)).size, 9, 'all unique');
});

test('the better source keeps the id before the lower page: a key on page 3 before a /NM on page 1, in every order', () => {
  const file = fileOf([[['nm', 'x']], [['nm', 'x']], [['key', 'x']]]);
  const want = { '1:0': 'x-p1-1', '2:0': 'x-p2-1', '3:0': 'x' };
  for (const order of orders(3)) assert.deepEqual(file.read(order), want, `read ${order.join(', ')}`);
});

test('a derived id never takes an id another page of the file carries, read or not', () => {
  // Page 3 carries 'a-p2-1' as its own id: page 2's duplicate of 'a' steps past it.
  const file = fileOf([[['nm', 'a']], [['nm', 'a']], [['nm', 'a-p2-1']]]);
  const want = { '1:0': 'a', '2:0': 'a-p2-2', '3:0': 'a-p2-1' };
  for (const order of orders(3)) assert.deepEqual(file.read(order), want, `read ${order.join(', ')}`);
});

test('a save in between does not change the answer: the ids one device saved are the ids another reads fresh', () => {
  const before = fileOf([[['nm', 'x']], [['nm', 'x']]]);
  const fresh = before.read([1, 2]);
  // Device 1 read only page 2 and saved: page 2 now carries its id as the key.
  const two = before.read([2]);
  const afterTwo = fileOf([[['nm', 'x']], [['key', two['2:0']]]]);
  for (const order of orders(2)) assert.deepEqual(afterTwo.read(order), fresh, `page 2 saved first, read ${order.join(' then ')}`);
  // Device 1 read only page 1 and saved.
  const one = before.read([1]);
  const afterOne = fileOf([[['key', one['1:0']]], [['nm', 'x']]]);
  for (const order of orders(2)) assert.deepEqual(afterOne.read(order), fresh, `page 1 saved first, read ${order.join(' then ')}`);
});

test('an id a markup made in the editor already has is never taken from it, and a made id is never the plan\'s business', () => {
  const file = fileOf([[['nm', 'x']], [['nm', 'x'], [null, 'made-9']]]);
  // 'x' is in the document already (a markup the user drew and named by an import, say).
  const got = file.read([2, 1], { used: new Set(['x']) });
  assert.equal(got['2:0'], 'x-p2-1');
  assert.equal(got['1:0'], 'x-p1-1', 'the keeper finds its id taken: derived, the holder keeps it');
  assert.equal(got['2:1'], 'made-9');
});

test('an id named by a markup\'s own data is not in the plan: settled in read order, as without a plan', () => {
  const file = fileOf([[['data', 'run-7']], [['data', 'run-7']]]);
  assert.deepEqual(file.read([1, 2]), { '1:0': 'run-7', '2:0': 'run-7-p2-1' });
  assert.deepEqual(file.read([2, 1]), { '2:0': 'run-7', '1:0': 'run-7-p1-1' });
});

test('without a plan the first one read keeps the id, as before', () => {
  const file = fileOf([[['nm', 'x']], [['nm', 'x']]]);
  assert.deepEqual(file.read([2, 1], { plan: null }), { '2:0': 'x', '1:0': 'x-p1-1' });
  assert.deepEqual(file.read([1, 2], { plan: null }), { '1:0': 'x', '2:0': 'x-p2-1' });
});

test('the plan: per id the best source, then the lowest page; every claimed id listed', () => {
  const plan = markupIdPlan([[[2, 'a'], [2, 'b']], [[0, 'a'], [2, 'b']], [[2, 'a']]]);
  assert.deepEqual(plan.keeper.get('a'), { rank: 0, page: 2 });
  assert.deepEqual(plan.keeper.get('b'), { rank: 2, page: 1 });
  assert.deepEqual([...plan.ids].sort(), ['a', 'b']);
  assert.equal(markupIdPlan(null).keeper.size, 0);
});
