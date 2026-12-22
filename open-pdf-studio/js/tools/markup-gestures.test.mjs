import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url, { data: { stubs: ['/js/ui/chrome/status-bar.js'] } });
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
globalThis.requestAnimationFrame = fn => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
globalThis.innerWidth = 1024;
globalThis.innerHeight = 768;
document.getElementsByClassName = () => [];
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const { undo, redo } = await import('../core/undo-manager.js');
const { registerTool } = await import('./tool-registry.js');
const { handlePointerMove, handleDblClick, cancelPointerGesture } = await import('./tool-dispatcher.js');
const { pointsInProgress, undoLastPoint } = await import('./keyboard-handlers.js');
const { cloneAnnotation } = await import('../annotations/factory.js');
const { joinSelection, explodeSelection } = await import('../annotations/segment-ops.js');
const { textStampSize } = await import('../annotations/stamp-defaults.js');
const { splitTool, breakTool } = await import('./tools/split-tool.js');
const { trimTool } = await import('./tools/trim-tool.js');
const { extendTool } = await import('./tools/extend-tool.js');
const { lengthenTool } = await import('./tools/lengthen-tool.js');
const { arrayTool } = await import('./tools/array-tool.js');
const { selectTool } = await import('./tools/select-tool.js');
const { armFormatPainter, formatPainterTool } = await import('./tools/format-painter-tool.js');

const bounds = () => ({ left: 0, top: 0, width: 800, height: 600 });
const canvas = { dataset: { page: '1' }, getContext: () => null, getBoundingClientRect: bounds, closest: () => sheet };
const sheet = { dataset: canvas.dataset, getBoundingClientRect: bounds, querySelector: () => canvas };
const pointer = (clientX, clientY) => ({ clientX, clientY, pointerType: 'mouse', button: 0, target: canvas });
const line = (id, fields) => ({ id, type: 'line', page: 1, startX: 10, startY: 100, endX: 190, endY: 100, ...fields });

function drawing(...annotations) {
  state.documents = [{ id: 'review', pdfDoc: { numPages: 2 }, currentPage: 1, scale: 1, viewMode: 'continuous',
    annotations, selectedAnnotations: [], selectedAnnotation: null, undoStack: [], redoStack: [], modified: false }];
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  state.preferences = { ...DEFAULT_PREFERENCES, enableObjectSnap: false, enableGridSnap: false };
  state.isPanning = state.isDrawing = state.isDragging = state.isResizing = state.isRubberBanding = false;
  return state.documents[0];
}

for (const n of [1, 2]) {
  test('cancel a provisional Ctrl-drag of ' + n + ' restores the originals without history', async () => {
    const doc = drawing(...[line('a'), line('b')].slice(0, n));
    const originals = [...doc.annotations];
    doc.selectedAnnotations = [...originals];
    doc.selectedAnnotation = originals[n - 1];
    state.isDragging = state._ctrlDragCopy = state._ctrlClickOpGeselecteerd = true;
    state._ctrlCopiesCreated = false;
    state.originalAnnotation = n === 1 ? cloneAnnotation(originals[0]) : null;
    state.originalAnnotations = originals.map(a => cloneAnnotation(a));
    state.dragStartX = 40;
    state.dragStartY = 100;
    handlePointerMove({ ...pointer(70, 110), buttons: 1, ctrlKey: true });
    await new Promise(requestAnimationFrame);
    assert.equal(doc.annotations.length, 2 * n);
    assert.equal(doc.selectedAnnotation.startX, 40);
    assert.equal(cancelPointerGesture(), true);
    assert.deepEqual([...doc.annotations], originals);
    assert.deepEqual([...doc.selectedAnnotations], originals);
    assert.equal(doc.selectedAnnotation, originals[n - 1]);
    assert.equal(doc.selectedAnnotation.startX, 10);
    assert.equal(doc.undoStack.length, 0);
    assert.equal(state._ctrlClickOpGeselecteerd, false);
    assert.equal(state.isDragging, false);
  });
}

test('double-click completes a path without a phantom stroke or extra placement', () => {
  drawing();
  const received = [];
  for (const name of ['draw', 'eraser', 'box', 'count', 'stamp', 'arc', 'split', 'polyline', 'cloudPolyline', 'spline']) {
    state.currentTool = name;
    registerTool(name, { onPointerDown(ctx, e) { received.push([name, e.detail]); } });
    handleDblClick(pointer(30, 50));
  }
  assert.deepEqual(received, [['polyline', 2], ['cloudPolyline', 2], ['spline', 2]]);
});

test('Undo point removes only the last Cloud+ point and releases the last unfinished path', () => {
  drawing();
  state.currentTool = 'cloudPolyline';
  state.isDrawingCloudPolyline = true;
  state.cloudPolylinePoints = [{ x: 1, y: 1 }, { x: 2, y: 1 }];
  state.polylinePoints = [];
  assert.equal(pointsInProgress(), 2);
  assert.equal(undoLastPoint(), true);
  assert.deepEqual([...state.cloudPolylinePoints], [{ x: 1, y: 1 }]);
  assert.equal(undoLastPoint(), true);
  assert.equal(state.isDrawingCloudPolyline, false);
  assert.equal(pointsInProgress(), 0);
  assert.equal(undoLastPoint(), false);
});

const pick = (tool, hit, x = 50, y = 100, pageNum = 1) => tool.onPointerDown({
  state, x, y, pageNum, scale: 1, findAnnotationAt: () => hit, redraw() {},
}, { button: 0 });

for (const tool of [splitTool, breakTool, lengthenTool, trimTool, extendTool]) {
  test(tool.name + ' leaves a locked line and the undo stack untouched', () => {
    const doc = drawing(line('a', { locked: true }), line('b', { startX: 220, endX: 220, startY: 40, endY: 160 }));
    const before = JSON.stringify(doc.annotations);
    const [a, b] = doc.annotations;
    if (tool === extendTool || tool === trimTool) pick(tool, b, 220, 130);
    pick(tool, a);
    if (tool === breakTool || tool === lengthenTool) pick(tool, a, 140);
    tool.onDeactivate();
    assert.equal(JSON.stringify(doc.annotations), before);
    assert.equal(doc.undoStack.length, 0);
  });
}

test('a second pick cannot edit a different sheet, a removed line or another line', () => {
  const doc = drawing(line('a'), line('b', { startY: 180, endY: 180 }));
  const [a, b] = doc.annotations;
  pick(breakTool, a);
  pick(breakTool, b, 120, 180);
  pick(lengthenTool, a);
  doc.currentPage = 2;
  pick(lengthenTool, null, 130, 100, 2);
  doc.currentPage = 1;
  pick(lengthenTool, a);
  doc.annotations = [b];
  pick(lengthenTool, null, 130);
  assert.equal(doc.undoStack.length, 0);
  assert.equal(a.startX, 10);
  assert.equal(a.endX, 190);
});

test('extending through a crossing must not shorten a line', () => {
  const doc = drawing(line('a'), line('b', { startX: 130, endX: 130, startY: 40, endY: 160 }));
  pick(extendTool, doc.annotations[1], 130, 130);
  pick(extendTool, doc.annotations[0]);
  assert.equal(doc.annotations[0].endX, 190);
  assert.equal(doc.undoStack.length, 0);
});

test('joining respects page boundaries, layer ownership and undo through explode', () => {
  const doc = drawing(line('a', { layer: 'cable' }), line('b', { startX: 190, endX: 300, page: 2 }));
  doc.selectedAnnotations = [...doc.annotations];
  assert.equal(joinSelection(), 0);
  doc.annotations[1].page = 1;
  assert.equal(joinSelection(), 2);
  assert.equal(doc.annotations[0].layer, 'cable');
  assert.equal(explodeSelection(), 1);
  assert.equal(doc.annotations.length, 2);
  assert.ok(doc.annotations.every(a => a.layer === 'cable'));
  undo();
  assert.equal(doc.annotations.length, 1);
  undo();
  assert.deepEqual(doc.annotations.map(a => a.id).sort(), ['a', 'b']);
  redo();
  assert.equal(doc.annotations.length, 1);
});

test('an array base point expires when the selection changes', () => {
  const doc = drawing(line('a'), line('b'));
  doc.selectedAnnotations = [doc.annotations[0]];
  pick(arrayTool, null, 75);
  doc.selectedAnnotations = [doc.annotations[1]];
  pick(arrayTool, null, 135);
  assert.equal(doc.annotations.length, 2);
  assert.equal(doc.undoStack.length, 0);
});

test('the actual lift direction determines crossing selection and a second toggle removes the hit', () => {
  const doc = drawing(line('a'), line('b', { hidden: true }));
  const ctx = { state, pageNum: 1, x: 50, y: 90, scale: 1, redraw() {}, showProperties() {}, hideProperties() {},
    getAnnotationBounds: () => ({ x: 10, y: 100, width: 180, height: 1 }) };
  for (const count of [1, 0]) {
    Object.assign(state, { isRubberBanding: true, rubberBandPage: 1, rubberBandStartX: 90, rubberBandStartY: 110,
      rubberBandMode: 'window', rubberBandModifier: 'toggle' });
    selectTool.onPointerUp(ctx, { button: 0 });
    assert.equal(doc.selectedAnnotations.length, count);
    if (count) assert.equal(doc.selectedAnnotation, doc.annotations[0]);
  }
});

test('repeated Format Painter clicks on the same style make one undo step', () => {
  const doc = drawing(line('a', { lineWidth: 7 }), line('b', { lineWidth: 1 }));
  armFormatPainter([doc.annotations[0]]);
  const ctx = { findAnnotationAt: () => doc.annotations[1], redraw() {}, cloneAnnotation,
    recordModify() { doc.undoStack.push('paint'); } };
  for (let i = 0; i < 2; i++) formatPainterTool.onPointerDown(ctx, { button: 0 });
  assert.equal(doc.annotations[1].lineWidth, 7);
  assert.equal(doc.undoStack.length, 1);
  formatPainterTool.onDeactivate();
});

test('new text stamps fit both page orientations without stretching', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const size = textStampSize({ breedte: 612, hoogte: 792 }, rotation);
    assert.equal(size.width, (rotation % 180 ? 792 : 612) / 4);
    assert.equal(size.width / size.height, 3.2);
  }
});

test('a group hit by marquee cannot pick hidden or off-sheet members', async () => {
  const { addLayer } = await import('../annotations/annotatie-lagen.js');
  const doc = drawing(line('a'), line('b', { page: 2 }), line('c', { hidden: true }), line('d'));
  for (const a of doc.annotations) a.groupId = 'rack';
  doc.annotations[3].layer = addLayer(doc, { name: 'Protected', locked: true }).layer.id;
  const ctx = { state, pageNum: 1, x: 200, y: 150, scale: 1, redraw() {}, showProperties() {}, showMultiSelectionProperties() {},
    getAnnotationBounds: () => ({ x: 10, y: 100, width: 180, height: 1 }) };
  Object.assign(state, { isRubberBanding: true, rubberBandPage: 1, rubberBandStartX: 0, rubberBandStartY: 50,
    rubberBandModifier: 'replace' });
  selectTool.onPointerUp(ctx, { button: 0 });
  assert.deepEqual(doc.selectedAnnotations.map(a => a.id), ['a']);
});
