// Drive the editor's real dispatcher and creation pipeline. The continuous
// page is an empty canvas with a 1:1 map from screen to page coordinates.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url, { data: { stubs: ['/js/tools/manager.js'] } });
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
document.getElementsByClassName ??= () => [];
const keyboard = new EventTarget();
globalThis.addEventListener = keyboard.addEventListener.bind(keyboard);
globalThis.removeEventListener = keyboard.removeEventListener.bind(keyboard);
let frame = 0;
const frames = new Map();
globalThis.requestAnimationFrame = fn => { frames.set(++frame, fn); return frame; };
globalThis.cancelAnimationFrame = id => frames.delete(id);
function paint() {
  for (const [id, fn] of [...frames]) { frames.delete(id); fn(performance.now()); }
}
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const { registerTool } = await import('./tool-registry.js');
const { shapeTool } = await import('./tools/shape-tool.js');
const { lineTool } = await import('./tools/line-tool.js');
const { buildAnnotationProps } = await import('./annotation-creators.js');
const { consumeKey } = await import('./type-length-input.js');
const { handlePointerDown, handlePointerMove, handlePointerUp } = await import('./tool-dispatcher.js');

const page = { dataset: { page: '2' }, getBoundingClientRect: () => ({ left: 0, top: 0 }), querySelector: () => canvas };
let previews, paints;
const context = { save() { paints++; }, restore() {}, setTransform() {}, strokeRect() {}, fillRect() {},
  measureText() { return { width: 20 }; }, fillText() {} };
const canvas = { dataset: page.dataset, getBoundingClientRect: page.getBoundingClientRect, closest: () => page, getContext: () => context };
context.canvas = canvas;
const event = (clientX, clientY, shiftKey = false) => ({ clientX, clientY, shiftKey, target: canvas, button: 0, pointerType: 'mouse' });
const shift = down => keyboard.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { key: 'Shift' }));
function sheet(tool, prefs = {}, annotations = []) {
  state.preferences = { ...DEFAULT_PREFERENCES, enableObjectSnap: false, snapToPdfContent: false,
    enableGridSnap: false, lineContinue: false, circleOpacity: 72, ...prefs };
  state.documents = [{ id: 'shapes', pdfDoc: { numPages: 2 }, filePath: null, currentPage: 1, viewMode: 'continuous',
    scale: 1, annotations, selectedAnnotations: [], pageRotations: {}, undoStack: [], redoStack: [], textEdits: [] }];
  state.activeDocumentIndex = 0;
  state.toolOverrides = {};
  state.currentTool = tool;
  state.isDrawing = false;
  previews = [];
  paints = 0;
  const handler = tool === 'line' || tool === 'arrow' ? lineTool : shapeTool;
  registerTool(tool, { ...handler, onPointerMove(ctx, e) {
    const preview = ctx.drawShapePreview;
    ctx.drawShapePreview = (x, y, event) => {
      previews.push(buildAnnotationProps(tool, state.startX, state.startY, x, y, event));
      preview(x, y, event);
    };
    handler.onPointerMove(ctx, e);
  } });
  return state.documents[0].annotations;
}

test.afterEach(() => {
  lineTool.onDeactivate({ redraw() {} });
  keyboard.dispatchEvent(new Event('blur'));
  frames.clear();
});

test('Shift without pointer motion redraws the ellipse as a circle on its own continuous page', () => {
  const marks = sheet('ellipse');
  handlePointerDown(event(150, 160));
  handlePointerMove(event(90, 184));
  paint();
  assert.deepEqual([previews[0].width, previews[0].height], [60, 24]);
  shift(true);
  paint();
  assert.deepEqual([previews[1].width, previews[1].height], [60, 60]);
  shift(false);
  paint();
  assert.deepEqual([previews[2].width, previews[2].height], [60, 24]);
  assert.equal(paints, 3);
  shift(true);
  handlePointerUp(event(90, 184)); // queued preview and lift both lack the modifier bit
  assert.equal(marks.length, 1);
  const { type, width, height, x, y, opacity, page } = marks[0];
  assert.deepEqual({ type, width, height, x, y, opacity, page },
    { type: 'circle', width: 60, height: 60, x: 90, y: 160, opacity: 0.72, page: 2 });
});

test('a free oval, a circle, and a Shift rectangle retain their respective proportions and anchor', () => {
  for (const [tool, held, w] of [['ellipse', false, 30], ['circle', false, 70], ['box', true, 70], ['box', false, 30]]) {
    const marks = sheet(tool);
    handlePointerDown(event(144, 116));
    handlePointerMove(event(114, 46, held));
    handlePointerUp(event(114, 46, held));
    for (const ann of [previews[0], marks[0]]) {
      assert.deepEqual([ann.x, ann.y, ann.width, ann.height], [144 - w, 46, w, 70]);
      if (tool !== 'box') assert.equal(ann.opacity, 0.72);
    }
  }
  // Programmatic placement of an oval still takes explicit bounds.
  const oval = buildAnnotationProps('circle', 1, 2, 31, 72, null);
  assert.deepEqual([oval.width, oval.height], [30, 70]);
});

test('off-axis snaps leave the Shift preview and placement on the ray, while ordinary snaps still work', () => {
  for (const [tool, held] of [['line', false], ['line', true], ['arrow', true], ['ellipse', true]]) {
    const marks = sheet(tool, { enableObjectSnap: true, snapToMarkup: true, snapToEndpoints: true, objectSnapRadius: 10 },
      [{ id: 'target', page: 2, type: 'line', startX: 203, startY: 119, endX: 340, endY: 210 }]);
    handlePointerDown(event(100, 100));
    handlePointerMove(event(200, 115, held));
    paint();
    assert.equal(!!state.lastSnapResult, !held);
    handlePointerUp(event(200, 115, held));
    for (const ann of [previews[0], marks[1]]) {
      if (tool === 'ellipse') assert.deepEqual([ann.width, ann.height], [100, 100]);
      else if (!held) assert.deepEqual([ann.endX, ann.endY], [203, 119]);
      else assert.deepEqual([ann.endX, ann.endY], [100 + Math.hypot(100, 15), 100]);
    }
  }
});

test('lift position and modifier supersede the previous line preview, even with no move', () => {
  const marks = sheet('arrow');
  handlePointerDown(event(100, 100));
  handlePointerMove(event(190, 120, true));
  handlePointerUp(event(221, 137));
  assert.deepEqual([marks[0].endX, marks[0].endY], [221, 137]);
  handlePointerDown(event(100, 100));
  handlePointerUp(event(86, 20, true));
  assert.equal(marks[1].endX, 100);
  assert.ok(marks[1].endY < 20);
});

test('click-click and continued segments use the identical constrained endpoint', () => {
  const marks = sheet('line', { lineContinue: true });
  handlePointerDown(event(220, 120));
  handlePointerUp(event(220, 120));
  shift(true);
  handlePointerMove(event(120, 101));
  handlePointerDown(event(120, 101));
  handlePointerUp(event(120, 101));
  assert.equal(marks[0].endY, 120);
  assert.equal(previews[0].endX, marks[0].endX);
  handlePointerDown(event(106, 42));
  assert.deepEqual([marks[1].startX, marks[1].startY, marks[1].endX], [marks[0].endX, 120, marks[0].endX]);
});

test('explicit typing wins over the Shift state at the first click', () => {
  const marks = sheet('line');
  handlePointerDown(event(100, 100, true));
  handlePointerUp(event(100, 100, true));
  for (const key of '90,12') assert.ok(consumeKey(key).handled);
  state._typeLengthCommit();
  assert.deepEqual([marks[0].endX, marks[0].endY], [190, 112]);
});

test('disabled, custom and absent angle preferences remain usable', () => {
  const diagonal = 100 + 100 / Math.SQRT2;
  for (const [prefs, expected] of [[{ enableAngleSnap: false }, [180, 160]],
    [{ angleSnapDegrees: 90 }, [200, 100]],
    [{ enableAngleSnap: undefined, angleSnapDegrees: undefined }, [diagonal, diagonal]],
    [{ angleSnapDegrees: 0 }, [diagonal, diagonal]]]) {
    const marks = sheet('line', prefs);
    handlePointerDown(event(100, 100));
    handlePointerUp(event(180, 160, true));
    assert.ok(Math.abs(marks[0].endX - expected[0]) < 1e-10);
    assert.ok(Math.abs(marks[0].endY - expected[1]) < 1e-10);
  }
});

test('the grid captures the anchor while Shift uses the pointer for the opposite corner', () => {
  const marks = sheet('box', { enableGridSnap: true, gridSize: 20, measureScale: null });
  handlePointerDown(event(104, 105));
  const move = event(166, 146, true);
  handlePointerMove(move);
  move.shiftKey = false; // a reused event loses its bit before the scheduled redraw
  paint();
  handlePointerUp(event(166, 146, true));
  for (const ann of [previews[0], marks[0]]) {
    assert.deepEqual([ann.x, ann.y, ann.width, ann.height], [100, 100, 66, 66]);
  }
});

test('Shift released before the queued frame restores the free preview immediately', () => {
  const marks = sheet('line');
  handlePointerDown(event(40, 60));
  shift(true);
  handlePointerMove(event(160, 84, true));
  shift(false);
  paint();
  handlePointerUp(event(160, 84));
  for (const ann of [previews[0], marks[0]]) assert.deepEqual([ann.endX, ann.endY], [160, 84]);
});
