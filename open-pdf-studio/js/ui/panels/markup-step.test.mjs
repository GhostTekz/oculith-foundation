// The page selection and the Markups List: one selection (the document's),
// shown on the rows; Previous/Next step through the rows in list order.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../../core/state.js');
const { list, store, showList } = await import('./annotations-list.testhulp.mjs');
const { stepMarkupRowIndex, isMarkupRow, nextMarkupPage } = await import('./markup-step.js');

const rows = [
  { isHeader: true, groupKey: 'p1' },
  { id: 'a', page: 1, groupKey: 'p1' },
  { id: 'b', page: 1, groupKey: 'p1' },
  { id: 'r', isReply: true },
  { isHeader: true, groupKey: 'p2' },
  { isMarkupGroup: true, mgId: 'g' },
  { id: 'c', page: 2, groupKey: 'p2' },
];

test('Next and Previous step over headers, groups and replies in list order', () => {
  assert.equal(stepMarkupRowIndex(rows, 'a', 1), 2);
  assert.equal(stepMarkupRowIndex(rows, 'b', 1), 6);
  assert.equal(stepMarkupRowIndex(rows, 'c', -1), 2);
  assert.equal(stepMarkupRowIndex(rows, 'b', -1), 1);
});

test('the ends of the list stop the step', () => {
  assert.equal(stepMarkupRowIndex(rows, 'c', 1), -1);
  assert.equal(stepMarkupRowIndex(rows, 'a', -1), -1);
});

test('with nothing selected, Next starts at the first markup and Previous at the last', () => {
  assert.equal(stepMarkupRowIndex(rows, null, 1), 1);
  assert.equal(stepMarkupRowIndex(rows, null, -1), 6);
  assert.equal(stepMarkupRowIndex(rows, 'gone', 1), 1);
  assert.equal(stepMarkupRowIndex([], null, 1), -1);
  assert.equal(stepMarkupRowIndex([{ isHeader: true }], null, 1), -1);
});

test('only markup rows count', () => {
  assert.equal(isMarkupRow({ id: 'a' }), true);
  for (const r of rows.filter((x) => !x.id || x.isReply)) assert.equal(isMarkupRow(r), false);
});

function openDoc() {
  const mk = (id, page) => ({ id, type: 'box', page, x: 10, y: 10, width: 20, height: 20,
    author: 'A', subject: 'Rectangle', createdAt: `2026-10-01T00:00:0${page}Z` });
  const doc = { id: `step-${Math.random()}`, filePath: null, currentPage: 1, viewMode: 'single',
    annotations: [mk('a', 1), mk('b', 1), mk('c', 2)], selectedAnnotations: [], selectedAnnotation: null,
    undoStack: [], redoStack: [], savedUndoStackLength: 0, pdfDoc: { numPages: 2 }, pageRotations: {}, textEdits: [] };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  showList(); // the list on screen, every sheet (the default shows the sheet on screen)
  return doc;
}
const listed = () => store.items().filter((it) => isMarkupRow(it));

test('a markup selected on the page highlights its row; a multi-selection all of them; none clears them', () => {
  const doc = openDoc();
  list.updateAnnotationsList();
  assert.deepEqual(listed().filter((r) => r.selected).map((r) => r.id), []);
  doc.selectedAnnotation = doc.annotations[1];
  doc.selectedAnnotations = [doc.annotations[1]];
  list.updateAnnotationsList();
  assert.deepEqual(listed().filter((r) => r.selected).map((r) => r.id), ['b']);
  doc.selectedAnnotations = [doc.annotations[0], doc.annotations[2]];
  doc.selectedAnnotation = doc.annotations[2];
  list.updateAnnotationsList();
  assert.deepEqual(listed().filter((r) => r.selected).map((r) => r.id).sort(), ['a', 'c']);
  assert.equal(list.revealPlan(store.items(), ['a', 'c'], 'c').rowId, 'c', 'the row of the markup clicked last is the one scrolled to');
  doc.selectedAnnotations = [];
  doc.selectedAnnotation = null;
  list.updateAnnotationsList();
  assert.deepEqual(listed().filter((r) => r.selected).map((r) => r.id), []);
});

test('a row tap selects that markup on the page (the document selection)', async () => {
  const doc = openDoc();
  list.updateAnnotationsList();
  await list.selectAnnotationItem('c', 2);
  assert.equal(doc.selectedAnnotation?.id, 'c');
  assert.deepEqual(doc.selectedAnnotations.map((a) => a.id), ['c']);
  assert.deepEqual(listed().filter((r) => r.selected).map((r) => r.id), ['c']);
});

test('stepping from the selection goes through the markups of both pages in list order', async () => {
  const doc = openDoc();
  list.updateAnnotationsList();
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const rowsNow = store.items();
    const at = stepMarkupRowIndex(rowsNow, doc.selectedAnnotation?.id ?? null, 1);
    await list.selectAnnotationItem(rowsNow[at].id, rowsNow[at].page);
    seen.push(doc.selectedAnnotation.id);
  }
  assert.deepEqual(seen, listed().map((r) => r.id));
  assert.equal(stepMarkupRowIndex(store.items(), doc.selectedAnnotation.id, 1), -1);
});

test('the sheet-on-screen filter lists one page: its end is where Next goes on to the next page', () => {
  openDoc();
  store.setFilterMode('current');
  list.updateAnnotationsList();
  assert.deepEqual(listed().map((r) => r.id), ['a', 'b']);
  assert.equal(stepMarkupRowIndex(store.items(), 'b', 1), -1);
  assert.equal(nextMarkupPage([{ page: 1 }, { page: 3 }, { page: 2 }], 1, 1), 2);
  assert.equal(nextMarkupPage([{ page: 1 }, { page: 3 }, { page: 2 }], 3, -1), 2);
  assert.equal(nextMarkupPage([{ page: 1 }, { page: 3 }], 3, 1), null);
  assert.equal(nextMarkupPage([{ page: 2, hidden: true }, { page: 3 }], 1, 1), 3, 'a hidden markup does not stop the step');
  store.setFilterMode('all');
});
