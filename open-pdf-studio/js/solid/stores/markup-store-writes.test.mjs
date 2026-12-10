// Writes to a markup land, whichever store reads it first.
//
// Solid keeps a store's proxy for an object on the object itself, shared by
// every store: if a read-only store (createStore) read a markup, or one of its
// objects, before the document state did, every later write through the
// document state was dropped ("Cannot mutate a Store directly"). A markup now
// gets its writable proxy as it is added (core/markup-proxy.js), and the
// Properties panel holds copies of a markup's objects (propertiesStore.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();

const { createRoot } = await import('solid-js');
const { createStore, $RAW } = await import('solid-js/store');
const { state } = await import('../../core/state.js');
const { recordAdd, recordDelete, undo } = await import('../../core/undo-manager.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { voegAnnotatiesToe } = await import('../../pdf/loader/annotaties-toevoegen.js');
const props = await import('./propertiesStore.js');

function openDocument(annotations = []) {
  state.documents = [{
    id: `writes-${Math.random().toString(36).slice(2, 8)}`, filePath: 'C:/p/in.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations,
    selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, measureScale: null,
    _annotationPagesReady: new Set([1]),
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

const stored = (doc, id) => doc.annotations[$RAW].find((a) => a.id === id);
const live = (doc, id) => doc.annotations.find((a) => a.id === id);

// A read-only store that is handed the markup and reads it, and its points,
// before anything reads them through the document state.
function readFirstReadOnly(markup) {
  createRoot((dispose) => {
    const [store, set] = createStore({ markup: null });
    set('markup', markup);
    void store.markup.text; void store.markup.points?.[0]?.x;
    dispose();
  });
}

const polyline = (id) => createAnnotation({
  id, type: 'polyline', page: 1, text: 'start',
  points: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 40 }],
});

test('a drawn markup read first by a read-only store still takes writes through the document state', () => {
  const doc = openDocument();
  const markup = polyline('drawn');
  doc.annotations.push(markup);
  recordAdd(markup);
  readFirstReadOnly(markup);
  live(doc, 'drawn').text = 'typed';
  live(doc, 'drawn').points[0].x = 12.5;
  assert.equal(stored(doc, 'drawn').text, 'typed');
  assert.equal(stored(doc, 'drawn').points[0].x, 12.5);
});

test('a loaded markup read first by a read-only store still takes writes through the document state', () => {
  const doc = openDocument();
  const markup = polyline('loaded');
  voegAnnotatiesToe(doc, [markup]);
  readFirstReadOnly(markup);
  live(doc, 'loaded').text = 'renamed';
  live(doc, 'loaded').points[2].y = 41.25;
  assert.equal(stored(doc, 'loaded').text, 'renamed');
  assert.equal(stored(doc, 'loaded').points[2].y, 41.25);
});

test('a markup restored by undo, read first by a read-only store, still takes writes', async () => {
  const doc = openDocument([polyline('restored')]);
  const index = 0;
  recordDelete(stored(doc, 'restored'), index);
  doc.annotations.splice(index, 1);
  await undo();
  readFirstReadOnly(stored(doc, 'restored'));
  live(doc, 'restored').text = 'after undo';
  assert.equal(stored(doc, 'restored').text, 'after undo');
});

const withReplies = (id) => createAnnotation({
  id, type: 'comment', page: 1, x: 20, y: 20, width: 20, height: 20, text: 'note',
  replies: [{ id: 'r1', author: 'A', text: 'first', createdAt: '2026-12-01T00:00:00.000Z' }],
});

// What a paste does: the plain markup goes in, and the panel shows it.
function pasteAndShow(doc, markup) {
  doc.annotations.push(markup);
  recordAdd(markup);
  doc.selectedAnnotation = markup;
  props.storeShowProperties(markup);
}

test('a reply added after the panel showed the replies is kept', () => {
  const doc = openDocument();
  pasteAndShow(doc, withReplies('pasted-note'));
  // The Replies section lists them (RepliesSection.jsx).
  assert.equal(props.annotProps.replies.length, 1);
  void props.annotProps.replies[0].text;
  // Clicked again later: the panel now edits the markup through the state.
  props.storeShowProperties(live(doc, 'pasted-note'));
  props.addReply('second');
  assert.deepEqual(stored(doc, 'pasted-note').replies.map((r) => r.text), ['first', 'second']);
  assert.deepEqual(props.annotProps.replies.map((r) => r.text), ['first', 'second']);
  props.deleteReply(0);
  assert.deepEqual(stored(doc, 'pasted-note').replies.map((r) => r.text), ['second']);
  live(doc, 'pasted-note').replies[0].text = 'second, edited';
  assert.equal(stored(doc, 'pasted-note').replies[0].text, 'second, edited');
});

test('a symbol\'s list parameter shown in the panel still takes writes through the document state', () => {
  const doc = openDocument();
  const symbol = createAnnotation({
    id: 'counter', type: 'parametricSymbol', symbolId: 'aanrecht', page: 1,
    x: 100, y: 100, width: 300, height: 60,
    params: { lengte: 3000, onderdelen: [{ soort: 'kast', vanaf: 0, breedte: 600 }] },
  });
  pasteAndShow(doc, symbol);
  assert.equal(props.annotProps.params.onderdelen[0].breedte, 600);
  live(doc, 'counter').params.onderdelen[0].breedte = 900;
  assert.equal(stored(doc, 'counter').params.onderdelen[0].breedte, 900);
  // The panel's own edit (ParametricSymbolSection.setParam) replaces params.
  props.storeShowProperties(live(doc, 'counter'));
  const next = { ...JSON.parse(JSON.stringify(props.annotProps.params)), lengte: 3600 };
  props.updateAnnotProp('params', next);
  assert.equal(stored(doc, 'counter').params.lengte, 3600);
  assert.equal(props.annotProps.params.lengte, 3600);
});

test('a run\'s slope shown in the panel still takes writes through the document state', () => {
  const doc = openDocument();
  const run = createAnnotation({
    id: 'drain', type: 'measureDistance', measureKind: 'raceway', page: 1,
    startX: 10, startY: 10, endX: 200, endY: 10,
    raceway: { kind: 'pipe', service: 'SAN', material: 'PVC', size: '4', slope: { value: 0.25, unit: 'inft' } },
  });
  pasteAndShow(doc, run);
  assert.equal(props.annotProps.raceway.slope.value, 0.25);
  live(doc, 'drain').raceway.slope.value = 0.125;
  assert.equal(stored(doc, 'drain').raceway.slope.value, 0.125);
});
