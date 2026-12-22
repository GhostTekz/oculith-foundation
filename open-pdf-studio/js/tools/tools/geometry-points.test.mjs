import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
register('../../pdf/saver-test-hooks.mjs', import.meta.url, { data: { stub: ['js/tools/manager.js'] } });
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../../core/state.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { polylineTool, cloudPolylineTool } = await import('./polyline-tool.js');
const { splineTool } = await import('./spline-tool.js');
const { splineArrowTool } = await import('./spline-arrow-tool.js');
const { arcTool } = await import('./arc-tool.js');
const { lineTool } = await import('./line-tool.js');
const { drawTool } = await import('./draw-tool.js');
const { shapeTool } = await import('./shape-tool.js');

function harness(tool, name = tool.name) {
  const document = id => ({ id, pdfDoc: { numPages: 2 }, annotations: [], currentPage: 1, scale: 1, viewMode: 'single' });
  state.documents = [document('A'), document('B')];
  state.activeDocumentIndex = 0;
  state.currentTool = name;
  state.isDrawing = false;
  state._suppressNextContextmenu = false;
  const made = [];
  const ctx = {
    state, x: 0, y: 0, scale: 1, pageNum: 1, createAnnotation,
    redraw() {}, recordAdd: a => made.push(a), buildCloudPolylinePath() {},
    canvasCtx: { save() {}, restore() {}, setTransform() {}, beginPath() {}, moveTo() {}, lineTo() {},
      bezierCurveTo() {}, stroke() {} },
    createAnnotationFromTool: type => type === 'draw' && state.currentPath.length < 2 ? null
      : { type, page: ctx.pageNum, path: state.currentPath },
    snap: () => ({ snapped: false }), snapToGrid: n => n,
  };
  tool.onDeactivate?.(ctx);
  const down = (x, y, extra = {}) => {
    ctx.x = state.startX = x;
    ctx.y = state.startY = y;
    tool.onPointerDown(ctx, { button: 0, detail: 0, ...extra });
  };
  const up = (x, y) => {
    ctx.x = x;
    ctx.y = y;
    tool.onPointerUp?.(ctx, { button: 0 });
  };
  const nextPage = () => { state.documents[state.activeDocumentIndex].currentPage = ctx.pageNum = 2; };
  return { ctx, made, down, up, nextPage };
}

for (const tool of [polylineTool, cloudPolylineTool, splineTool, splineArrowTool]) {
  test(`${tool.name} keeps the last double-click point exactly once`, () => {
    const { down, made } = harness(tool);
    down(10, 20); down(60, 5); down(110, 85);
    // Chromium delivers two pointerdowns before the dblclick callback.
    down(110, 85); down(110, 85, { detail: 2 });
    assert.equal(made.length, 1);
    assert.deepEqual(made[0].points || made[0].controlPoints,
      [{ x: 10, y: 20 }, { x: 60, y: 5 }, { x: 110, y: 85 }]);
  });
  test(`${tool.name} starts a fresh path on another page and consumes the finish click`, () => {
    const { down, nextPage, made } = harness(tool);
    down(10, 20); down(60, 5); nextPage();
    down(35, 29); down(35.001, 29); down(120, 90); down(120, 90, { button: 2 });
    assert.equal(made.length, 1);
    assert.equal(made[0].page, 2);
    assert.deepEqual(made[0].points || made[0].controlPoints,
      [{ x: 35, y: 29 }, { x: 35.001, y: 29 }, { x: 120, y: 90 }]);
    assert.equal(state._suppressNextContextmenu, true);
  });
  test(`${tool.name} cannot commit a pending path on another document via Escape`, () => {
    const { ctx, down, made } = harness(tool);
    down(10, 20); down(60, 5); down(125, 50);
    state.activeDocumentIndex = 1;
    tool.onEscape(ctx);
    assert.deepEqual(made, []);
  });
}

test('three-point arcs do not borrow clicks from another drawing at the same page number', () => {
  const { ctx, down, made } = harness(arcTool);
  down(10, 20); down(60, 5);
  state.activeDocumentIndex = 1;
  down(120, 95);
  assert.equal(made.length, 0);
  down(55, 10); down(10, 50);
  assert.equal(made.length, 1);
  assert.equal(state.documents[0].annotations.length, 0);
  assert.equal(state.documents[1].annotations.length, 1);
  arcTool.onDeactivate(ctx);
});

test('line placement restarts after a page change', () => {
  const { down, up, nextPage, made } = harness(lineTool);
  down(10, 20); up(10, 20); nextPage();
  down(50, 10); up(50, 10);
  assert.equal(made.length, 0);
  down(120, 30); up(120, 30);
  assert.equal(made.length, 1);
});

test('a quick pen lift captures its last point, a stationary tap and right click do not place ink', () => {
  const { down, up, made } = harness(drawTool);
  down(10, 20); up(10, 20);
  assert.equal(made.length, 0);
  down(10, 20, { button: 2 });
  assert.equal(state.isDrawing, false);
  down(10, 20); up(17, 30);
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].path, [{ x: 10, y: 20 }, { x: 17, y: 30 }]);
});

for (const [tool, name] of [[drawTool, 'draw'], [shapeTool, 'box']]) {
  test(`${name} ignores a release on a different page`, () => {
    const { down, up, nextPage, made } = harness(tool, name);
    down(10, 20);
    if (name === 'draw') state.currentPath.push({ x: 17, y: 20 });
    nextPage();
    up(100, 30);
    assert.deepEqual(made, []);
    assert.equal(state.isDrawing, false);
  });
}

test('pointer capture on the old canvas cannot target a newly active sheet or replacement PDF', () => {
  for (const replace of [false, true]) {
    const { down, up, made } = harness(shapeTool, 'box');
    down(10, 30);
    if (replace) state.documents[0].pdfDoc = { numPages: 2 };
    else state.documents[0].currentPage = 2;
    up(80, 90);
    assert.deepEqual(made, []);
  }
});

test('a cancelled polyline close hint cannot consume the first click of a new path', () => {
  const { ctx, down } = harness(polylineTool);
  down(30, 10); down(50, 40); down(10, 80);
  state._closeContourPending = true;
  polylineTool.onDeactivate(ctx);
  down(120, 160);
  assert.deepEqual(state.polylinePoints.map(({ x, y }) => ({ x, y })), [{ x: 120, y: 160 }]);
  polylineTool.onDeactivate(ctx);
});

for (const pointerType of ['pen', 'touch']) {
  test(`a cancelled ${pointerType} point cannot contribute to or finish an arc`, () => {
    const { ctx, down, up, made } = harness(arcTool);
    const press = (x, y) => down(x, y, { pointerType });
    const tap = (x, y) => { press(x, y); up(x, y); };
    const cancel = () => arcTool.onPointerCancel?.(ctx);
    press(5, 60); cancel();
    tap(10, 20);
    press(50, 55); cancel();
    tap(60, 5);
    assert.equal(made.length, 0);
    press(120, 65);
    assert.equal(made.length, 0);
    cancel();
    assert.equal(made.length, 0);
    tap(125, 75);
    assert.equal(made.length, 1);
    for (const [x, y] of [[10, 20], [60, 5], [125, 75]]) {
      const { centerX, centerY, radius } = made[0];
      assert.ok(Math.abs(Math.hypot(x - centerX, y - centerY) - radius) < 1e-7);
    }
    arcTool.onDeactivate(ctx);
  });
}

test('a final pen contact for an arc cannot land on another sheet', () => {
  const { ctx, down, up, nextPage, made } = harness(arcTool);
  down(10, 20); up(10, 20);
  down(60, 5); up(60, 5);
  down(125, 75, { pointerType: 'pen' }); nextPage(); up(125, 75);
  assert.deepEqual(made, []);
  arcTool.onDeactivate(ctx);
});
