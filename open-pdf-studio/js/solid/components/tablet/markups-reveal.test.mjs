// The tablet Markups list shows the row of a markup selected on the drawing
// (markups-reveal.js): with several selected, in a folded sheet group, and
// when the list is opened after the selection.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../../core/app-test-hooks.mjs', import.meta.url);
const { createRoot, createSignal, createMemo } = await import('solid-js');
const { revealRow, revealSelectionRow, selectionKey } = await import('./markups-reveal.js');

const GROUPS = [
  { page: 1, rows: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
  { page: 2, rows: [{ id: 'd' }, { id: 7 }] },
];

test('the row of the picked markup, else the first selected one listed, in a folded group too', () => {
  assert.deepEqual(revealRow(GROUPS, ['b']), { id: 'b', page: 1 });
  assert.deepEqual(revealRow(GROUPS, ['b', 'd'], 'd'), { id: 'd', page: 2 }, 'the tap picked d');
  assert.deepEqual(revealRow(GROUPS, ['d', 'b'], 'zz'), { id: 'b', page: 1 }, 'picked not selected: first in list order');
  assert.deepEqual(revealRow(GROUPS, ['x', 'd'], 'x'), { id: 'd', page: 2 }, 'picked one filtered out');
  assert.deepEqual(revealRow(GROUPS, [7]), { id: '7', page: 2 }, 'ids compare as text');
  assert.equal(revealRow(GROUPS, ['x']), null, 'filtered out: no row');
  assert.equal(revealRow(GROUPS, []), null);
});

test('the key changes with the selection and the pick, not with the order', () => {
  assert.equal(selectionKey([]), '');
  assert.equal(selectionKey(['b', 'a'], 'a'), selectionKey(['a', 'b'], 'a'));
  assert.notEqual(selectionKey(['a', 'b'], 'a'), selectionKey(['a', 'b'], 'b'));
  assert.notEqual(selectionKey(['a']), selectionKey(['a', 'b']));
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness({ open = true } = {}) {
  const [ids, setIds] = createSignal([]);
  const [picked, setPicked] = createSignal(null);
  const [shown, setShown] = createSignal(open);
  const [groups, setGroups] = createSignal(GROUPS);
  const [folded, setFolded] = createSignal(new Set());
  const scrolled = [];
  const unfolded = [];
  const dispose = createRoot((done) => {
    revealSelectionRow({
      key: createMemo(() => selectionKey(ids(), picked())),
      shown,
      target: () => revealRow(groups(), ids(), picked()),
      folded,
      unfold: (page) => { unfolded.push(page); setFolded((s) => { const n = new Set(s); n.delete(page); return n; }); },
      scrollTo: (id) => scrolled.push(id),
    });
    return done;
  });
  // As the drawing does: the selected markups, then the picked one, then
  // the list follows a moment later.
  const select = async (list, pick = list[list.length - 1] ?? null) => { setIds(list); setPicked(pick); await settle(); };
  return { select, setShown, setGroups, setFolded, folded, scrolled, unfolded, dispose };
}

test('one markup selected on the drawing: its row is shown', async () => {
  const h = harness();
  await h.select(['c']);
  assert.deepEqual(h.scrolled, ['c']);
  await h.select(['d']);
  assert.deepEqual(h.scrolled, ['c', 'd']);
  h.dispose();
});

test('several selected: the row of the markup the tap added is shown', async () => {
  const h = harness();
  await h.select(['a']);
  await h.select(['a', 'd'], 'd');
  await h.select(['a', 'd', 'b'], 'b');
  assert.deepEqual(h.scrolled, ['a', 'd', 'b']);
  h.dispose();
});

test('a folded sheet group opens for the selected markup', async () => {
  const h = harness();
  h.setFolded(new Set([1, 2]));
  await h.select(['d']);
  assert.deepEqual(h.unfolded, [2]);
  assert.deepEqual([...h.folded()], [1], 'only its own group opens');
  assert.deepEqual(h.scrolled, ['d']);
  h.dispose();
});

test('the markup the tap picked decides, once the drawing has set both', async () => {
  const h = harness();
  h.setFolded(new Set([1, 2]));
  await h.select(['b', 'd'], 'd');
  assert.deepEqual(h.unfolded, [2], 'no stop at the first listed row on the way');
  assert.deepEqual(h.scrolled, ['d']);
  h.dispose();
});

test('the list opened after the selection shows its row; a closed list is left closed', async () => {
  const h = harness({ open: false });
  await h.select(['b']);
  assert.deepEqual(h.scrolled, [], 'nothing while the list is closed');
  h.setShown(true);
  await settle();
  assert.deepEqual(h.scrolled, ['b']);
  h.dispose();
});

test('a rebuilt list or a filtered-out markup does not move the list', async () => {
  const h = harness();
  await h.select(['b']);
  h.setGroups(GROUPS.map((g) => ({ ...g, rows: [...g.rows] })));
  await settle();
  assert.deepEqual(h.scrolled, ['b'], 'same selection, new rows: no second scroll');
  await h.select(['x']);
  assert.deepEqual(h.scrolled, ['b'], 'no row for it');
  await h.select([]);
  assert.deepEqual(h.scrolled, ['b']);
  h.dispose();
});
