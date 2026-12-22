import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
register('../../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../../core/state.js');
const { undo, redo } = await import('../../core/undo-manager.js');
const { undoDepth } = await import('../../core/undo-stacks.js');
const { addLayer } = await import('../../annotations/annotatie-lagen.js');
const { eraserTool } = await import('./eraser-tool.js');

const ink = (id, x, other = {}) => ({ type: 'draw', page: 1, id, lineWidth: 1,
  path: [{ x, y: 10 }, { x, y: 50 }], ...other });
const drawing = id => ({
  id, filePath: id + '.pdf', pdfDoc: { numPages: 2 }, currentPage: 1, scale: 1, viewMode: 'single',
  annotations: [], selectedAnnotations: [], selectedAnnotation: null, undoStack: [], redoStack: [],
  savedUndoStackLength: 0, pageRotations: {}, _annotationPagesReady: new Set([1, 2]), textEdits: [],
});
const at = (x, pageNum = 1, scale = 1) => ({ x, y: 25, scale, pageNum, redraw() {} });
const ids = doc => doc.annotations.map(a => a.id);
function open() {
  eraserTool.onDeactivate();
  state.documents = [drawing('first'), drawing('second')];
  state.activeDocumentIndex = 0;
  state.currentTool = 'eraser';
  return state.documents[0];
}

test('eraser touches only visible editable ink and clears erased selections', async () => {
  const doc = open();
  const hidden = addLayer(doc, { name: 'Hidden', visible: false }).layer;
  const locked = addLayer(doc, { name: 'Locked', locked: true }).layer;
  doc.annotations = [ink('hidden', 30, { hidden: true }), ink('visible', 30), ink('locked', 30, { locked: true }),
    ink('off', 30, { layer: hidden.id }), ink('protected', 30, { layer: locked.id }), ink('other', 30, { page: 2 }),
    ink('other tool', 30, { type: 'polyline' })];
  const before = ids(doc);
  doc.selectedAnnotation = doc.annotations[1];
  doc.selectedAnnotations = [doc.selectedAnnotation];
  eraserTool.onPointerDown(at(30), { button: 0 });
  eraserTool.onPointerUp(at(30), { button: 0 });
  assert.deepEqual(ids(doc), before.filter(id => id !== 'visible'));
  assert.equal(doc.selectedAnnotation, null);
  assert.equal(doc.selectedAnnotations.length, 0);
  assert.equal(undoDepth(doc), 1);
  await undo();
  assert.deepEqual(ids(doc), before);
  await redo();
  assert.deepEqual(ids(doc), before.filter(id => id !== 'visible'));
});

test('a last short sweep on lift finishes the gesture and one undo restores the paint order', async () => {
  const doc = open();
  doc.annotations = [ink('B', 60), ink('C', 110), ink('A', 20), ink('D', 145)];
  const before = ids(doc);
  eraserTool.onPointerDown(at(20), { button: 0 });
  eraserTool.onPointerMove(at(65), { buttons: 1 });
  eraserTool.onPointerUp(at(122), { button: 0 });
  assert.deepEqual(ids(doc), ['D']);
  assert.equal(undoDepth(doc), 1);
  await undo();
  assert.deepEqual(ids(doc), before);
});

test('a tab change stops the sweep and records the deletion on the original tab only', async () => {
  const doc = open(), other = state.documents[1];
  doc.annotations = [ink('A', 20), ink('B', 60)];
  other.annotations = [ink('C', 60)];
  eraserTool.onPointerDown(at(20), { button: 0 });
  state.activeDocumentIndex = 1;
  eraserTool.onPointerMove(at(65), { buttons: 1 });
  eraserTool.onPointerUp(at(65), { button: 0 });
  assert.deepEqual(ids(other), ['C']);
  assert.equal(undoDepth(other), 0);
  assert.deepEqual(ids(doc), ['B']);
  assert.equal(undoDepth(doc), 1);
  state.activeDocumentIndex = 0;
  await undo();
  assert.deepEqual(ids(doc), ['A', 'B']);
});

test('a page crossing starts a new segment and pointer cancellation keeps the sweep undoable', async () => {
  const doc = open();
  doc.annotations = [ink('A', 20), ink('B', 60, { page: 2 }), ink('C', 120, { page: 2 })];
  eraserTool.onPointerDown(at(20), { button: 0 });
  eraserTool.onPointerMove(at(120, 2), { buttons: 1 });
  eraserTool.onPointerCancel(at(120, 2));
  assert.deepEqual(ids(doc), ['B']);
  assert.equal(undoDepth(doc), 1);
  await undo();
  assert.deepEqual(ids(doc), ['A', 'B', 'C']);
});

test('at high zoom the eraser keeps the onscreen eight-pixel radius plus half the stroke', () => {
  const doc = open();
  doc.annotations = [ink('near', 20.62), ink('far', 21.5)];
  eraserTool.onPointerDown(at(20, 1, 64), { button: 0 });
  eraserTool.onPointerUp(at(20, 1, 64), { button: 0 });
  assert.deepEqual(ids(doc), ['far']);
});

test('a touch turning into a pinch restores live ink, order and selection without touching history', async () => {
  const doc = open();
  doc.annotations = [ink('B', 60), ink('C', 110), ink('A', 20), ink('D', 145)];
  const before = [...doc.annotations];
  doc.selectedAnnotations = [before[0], before[2]];
  doc.selectedAnnotation = before[2];
  eraserTool.onPointerDown(at(20), { button: 0, pointerType: 'touch' });
  eraserTool.onPointerMove(at(65), { buttons: 1, pointerType: 'touch' });
  assert.deepEqual(ids(doc), ['C', 'D'], 'a single finger still gets live feedback');
  const other = ink('other', 180, { page: 2 });
  doc.annotations.push(other); // a page loaded in the meantime
  eraserTool.onPointerCancel(at(65));
  assert.deepEqual(ids(doc), ['B', 'C', 'A', 'D', 'other']);
  assert.equal(doc.selectedAnnotation, doc.annotations[2]);
  assert.equal(doc.selectedAnnotations.length, 2);
  assert.equal(doc.selectedAnnotations[0], doc.annotations[0]);
  assert.equal(doc.selectedAnnotations[1], doc.annotations[2]);
  assert.equal(undoDepth(doc), 0);
  eraserTool.onPointerDown(at(20), { button: 0, pointerType: 'touch' });
  eraserTool.onPointerUp(at(65), { button: 0, pointerType: 'touch' });
  assert.deepEqual(ids(doc), ['C', 'D', 'other']);
  assert.equal(undoDepth(doc), 1);
  await undo();
  assert.deepEqual(ids(doc), ['B', 'C', 'A', 'D', 'other']);
});
