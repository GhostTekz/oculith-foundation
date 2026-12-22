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
const { findAnnotationAt } = await import('../annotations/geometry.js');
const { hitsDistanceLabel, distanceLabelBox } = await import('../annotations/distance-label-hit.js');
const { distanceLabelEdit } = await import('../annotations/distance-label-edit.js');
const { commitDistanceLabelEdit } = await import('./distance-label-editor.js');
const { handlePointerDown, handlePointerMove, handlePointerUp, handleDblClick, cancelPointerGesture } = await import('./tool-dispatcher.js');
const { registerTool } = await import('./tool-registry.js');
const { selectTool } = await import('./tools/select-tool.js');
registerTool('select', selectTool);

// The real select tool, with a 1:1 continuous sheet and only the inline
// form's DOM stubbed. History and measurement calculations run as in the app.
let editor;
class Element extends EventTarget {
  constructor(tag) { super(); this.tagName = tag; this.children = []; this.style = {}; }
  append(...items) { this.children.push(...items); }
  contains(node) { return this.children.includes(node); }
  setAttribute(k, v) { this[k] = v; }
  removeAttribute(k) { delete this[k]; }
  remove() { if (editor === this) editor = null; }
  getBoundingClientRect() { return { width: 280, height: 80 }; }
  select() { this.selected = true; }
  focus() { document.activeElement = this; }
}
document.createElement = tag => new Element(tag);
document.body = { append(form) { editor = form; } };
const bounds = () => ({ left: 0, top: 0, width: 800, height: 600 });
const canvas = { dataset: { page: '1' }, getContext: () => null, getBoundingClientRect: bounds, closest: () => sheet };
const sheet = { dataset: canvas.dataset, getBoundingClientRect: bounds, querySelector: () => canvas };
document.querySelector = s => s.includes('.canvas-container-cont') ? sheet : null;
const pointer = (x, y, extra) => ({ clientX: x, clientY: y, pointerType: 'mouse', button: 0, target: canvas, ...extra });
const enter = () => editor.dispatchEvent(new Event('submit', { cancelable: true }));
function drawing(changes = {}, calibrated = true) {
  const ann = { type: 'measureDistance', id: 'dim', page: 1, startX: 100, startY: 150, endX: 220.04, endY: 150,
    leaderStartX: 100, leaderStartY: 220, leaderEndX: 220.04, leaderEndY: 220, fontSize: 16,
    measureUnit: 'ft', measurePixels: 120.04, measureValue: 120.04 / 12, measureDisplayUnit: 'ft',
    measureText: '10 ft', ...changes };
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, measureDisplayUnit: 'auto', measureDualUnits: false,
    enableObjectSnap: false, enableGridSnap: false };
  state.documents = [{ id: 'sheet', currentPage: 1, pdfDoc: { numPages: 1 }, pageRotations: {}, textEdits: [],
    pageDims: { 1: { widthPt: 800, heightPt: 600 } }, pageScales: calibrated ? { 1: { unit: 'ft', pixelsPerUnit: 12 } } : {},
    annotations: [ann], selectedAnnotations: [], selectedAnnotation: null, scale: 1, viewMode: 'continuous',
    undoStack: [], redoStack: [], modified: false, savedUndoStackLength: 0 }];
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  state.armedMarquee = false;
  return state.documents[0];
}
function tap(doc, extra) {
  const { x, y } = distanceLabelBox(doc.annotations[0]);
  handlePointerDown(pointer(x, y, extra));
  handlePointerUp(pointer(x, y, extra));
  return editor?.children[0].children[0];
}
test.afterEach(() => {
  events.dispatchEvent(new Event('blur'));
  document.activeElement = null;
});

test('a tap edits the caption on the first click, with one undo step covering the far endpoint and extension', async () => {
  const doc = drawing();
  const initial = JSON.stringify(doc.annotations[0]);
  const input = tap(doc);
  assert.equal(document.activeElement, input);
  assert.equal(input.selected, true);
  assert.equal(doc.undoStack.length, 0);
  assert.equal(JSON.stringify(doc.annotations[0]), initial);
  input.value = '15';
  enter();
  assert.equal(editor, null);
  assert.equal(doc.modified, true);
  assert.equal(doc.undoStack.length, 1);
  const after = doc.annotations[0];
  assert.deepEqual([after.startX, after.endX, after.leaderStartX, after.leaderEndX, after.measureValue], [100, 280, 100, 280, 15]);
  await undo();
  assert.equal(doc.annotations[0].endX, 220.04);
  assert.equal(doc.annotations[0].leaderEndX, 220.04);
  assert.equal(doc.modified, false);
  await redo();
  assert.equal(doc.annotations[0].endX, 280);
  assert.equal(doc.annotations[0].leaderEndX, 280);
});

test('rounded initial value, Escape and blur do not change the geometry or create history', () => {
  const doc = drawing();
  const before = JSON.stringify(doc.annotations);
  tap(doc);
  enter();
  assert.equal(editor, null);
  tap(doc).value = '19';
  editor.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(editor, null);
  tap(doc).value = '21';
  editor.dispatchEvent(new Event('focusout'));
  assert.equal(editor, null);
  assert.equal(JSON.stringify(doc.annotations), before);
  assert.equal(doc.undoStack.length, 0);
});

test('failed input stays editable and a scale change prevents a stale commit', () => {
  const doc = drawing();
  const input = tap(doc);
  input.value = 'wrong';
  enter();
  assert.equal(input['aria-invalid'], 'true');
  assert.match(editor.children[3].textContent, /length/i);
  input.value = '18';
  doc.pageScales[1].pixelsPerUnit = 15;
  enter();
  assert.match(editor.children[3].textContent, /changed/i);
  assert.equal(doc.undoStack.length, 0);
  assert.equal(doc.annotations[0].endX, 220.04);
});

test('a drag moves only the label and leaves editing closed', () => {
  const doc = drawing();
  const ann = doc.annotations[0];
  const { x, y } = distanceLabelBox(ann);
  handlePointerDown(pointer(x, y));
  handlePointerMove(pointer(x + 30, y - 23));
  handlePointerUp(pointer(x + 30, y - 23));
  assert.ok(!editor);
  assert.deepEqual([ann.startX, ann.endX, ann.textOffsetX, ann.textOffsetY], [100, 220.04, 30, -23]);
  assert.equal(doc.undoStack.length, 1);
  assert.ok(tap(doc));
});

test('a calculated radius can be selected by touch and moved from its caption without editing the reading', async () => {
  const { createRadius3Measurement } = await import('./measure-extra-creators.js');
  for (const pointerType of ['pen', 'touch']) {
    const doc = drawing();
    doc.pageScales[1] = { unit: 'mm', pixelsPerUnit: 72 / 2540 };
    doc.annotations = [createRadius3Measurement({ x: 441.5, y: 140 }, { x: 480, y: 80 }, { x: 518.5, y: 140 })];
    const a = doc.annotations[0];
    const xy = () => {
      const ann = doc.annotations[0];
      return [ann.startX, ann.startY, ann.endX, ann.endY];
    };
    const start = xy();
    const value = a.measureValue;
    assert.ok(value > 0);
    assert.equal(distanceLabelEdit(a, doc).reason, 'unsupported');
    const box = distanceLabelBox(a);
    const x = Math.round(box.x), y = Math.round(box.y);
    assert.ok(hitsDistanceLabel(a, x, y));
    assert.equal(tap(doc, { pointerType: 'touch' }), undefined);
    assert.equal(doc.selectedAnnotation.id, a.id);
    handlePointerDown(pointer(x, y, { pointerType }));
    handlePointerMove(pointer(x + 15, y + 12, { pointerType }));
    handlePointerUp(pointer(x + 15, y + 12, { pointerType }));
    const moved = start.map((n, i) => n + (i % 2 === 0 ? 15 : 12));
    assert.deepEqual(xy(), moved);
    assert.ok(!editor);
    assert.equal(doc.undoStack.length, 1);
    assert.equal(doc.annotations[0].measureValue, value);
    await undo();
    assert.deepEqual(xy(), start);
    await redo();
    assert.deepEqual(xy(), moved);
    assert.equal(doc.annotations[0].measureValue, value);
  }
});

test('a click after arming the marquee still edits the value, modifier clicks preserve ordinary selection', () => {
  const doc = drawing();
  state.armedMarquee = true;
  assert.ok(tap(doc));
  events.dispatchEvent(new Event('blur'));
  tap(doc, { shiftKey: true });
  assert.ok(!editor);
  assert.equal(doc.undoStack.length, 0);
});

test('locked, uncalibrated and hidden captions do not edit', () => {
  for (const [over, scaled] of [[{ locked: true }, true], [{ readOnly: true }, true], [{}, false]]) {
    const doc = drawing(over, scaled);
    const before = JSON.stringify(doc.annotations);
    tap(doc);
    assert.ok(!editor);
    const { x, y } = distanceLabelBox(doc.annotations[0]);
    handlePointerDown(pointer(x, y));
    handlePointerMove(pointer(x + 20, y + 25));
    handlePointerUp(pointer(x + 20, y + 25));
    assert.ok(!editor);
    assert.equal(JSON.stringify(doc.annotations), before);
    assert.equal(doc.undoStack.length, 0);
  }
  assert.equal(distanceLabelBox(drawing({ measureShowLabel: false }).annotations[0]), null);
});

test('the visible rotated number is hittable, including a short inline caption moved off the line', () => {
  const doc = drawing({ startX: 200, startY: 100, endX: 200, endY: 220, textOffsetX: 25, textOffsetY: -20 });
  const ann = doc.annotations[0];
  assert.ok(hitsDistanceLabel(ann, 211, 140));
  assert.ok(!hitsDistanceLabel(ann, 225, 140));
  ann.dimTextPosition = 'inline';
  ann.endY = 107;
  ann.textOffsetX = 114;
  ann.textOffsetY = 83;
  for (let i = 0; i < 350; i++) doc.annotations.push({ id: 'box-' + i, type: 'box', x: 20, y: 12, width: 4, height: 4, page: 1 });
  const point = distanceLabelBox(ann);
  assert.ok(point.x > 280);
  assert.equal(findAnnotationAt(point.x, point.y, 1)?.id, ann.id);
  assert.ok(hitsDistanceLabel(ann, point.x, point.y));
});

test('switching documents cannot apply a pending edit to a replacement with the same id', () => {
  const doc = drawing();
  tap(doc);
  const initial = distanceLabelEdit(doc.annotations[0], doc);
  const replacement = drawing();
  assert.equal(commitDistanceLabelEdit(doc.annotations[0], '22', doc, initial).ok, false);
  assert.equal(replacement.annotations[0].endX, 220.04);
  assert.equal(replacement.undoStack.length, 0);
  assert.ok(!editor);
});

test('a drag back to its starting point and a release away without a move are not label taps', async () => {
  const doc = drawing();
  const { x, y } = distanceLabelBox(doc.annotations[0]);
  handlePointerDown(pointer(x, y));
  handlePointerMove(pointer(x + 20, y - 10));
  await new Promise(resolve => setTimeout(resolve, 5));
  handlePointerUp(pointer(x, y));
  assert.ok(!editor);
  handlePointerDown(pointer(x, y));
  handlePointerUp(pointer(x + 25, y + 20));
  assert.ok(!editor);
});

test('a cancelled drag leaves no new label offset or pending edit', async () => {
  const doc = drawing();
  const ann = doc.annotations[0];
  const { x, y } = distanceLabelBox(ann);
  handlePointerDown(pointer(x, y));
  handlePointerMove(pointer(x + 42, y - 32));
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(ann.textOffsetX, 42);
  cancelPointerGesture();
  assert.equal(ann.textOffsetX, undefined);
  assert.equal(ann.textOffsetY, undefined);
  assert.ok(!editor);
  assert.equal(doc.undoStack.length, 0);
});

test('a repeated touch tap does not reselect the measurement after opening its field', () => {
  const doc = drawing();
  tap(doc);
  events.dispatchEvent(new Event('blur'));
  const input = tap(doc, { pointerType: 'touch' });
  const { x, y } = distanceLabelBox(doc.annotations[0]);
  let prevented = false;
  handleDblClick(pointer(x, y, { detail: 2, preventDefault() { prevented = true; } }));
  assert.equal(prevented, true);
  assert.equal(document.activeElement, input);
  assert.equal(state._distanceLabelPress, null);
  assert.equal(state.isResizing, false);
});
