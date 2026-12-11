// The first hover over a sheet whose snap geometry is not read yet: the move
// starts the read and finds no snap points, so no marker shows. When the
// geometry arrives, the hover is repeated once at the same pointer position
// (tool-dispatcher.js), so the marker appears without another move; only
// while nothing happened since, and never for a finger.
//
// Through the real path: a sheet read by PDF.js into the snap index, its read
// held until the test releases it, the dispatcher's pointer move, the shared
// hover snap (pointer-snap.js paintHoverSnap) and performSnap.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.document.getElementsByClassName ??= () => [];
// Window listeners kept, so a press can be sent through them.
const windowListeners = [];
globalThis.addEventListener = (type, fn) => { windowListeners.push({ type, fn }); };
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const { clearPdfVectorCache, hasSnapGeometryAt, scheduleSnapGeometry } = await import('./pdf-snap-extractor.js');
const { registerTool } = await import('./tool-registry.js');
const { paintHoverSnap } = await import('./pointer-snap.js');
const dispatcher = await import('./tool-dispatcher.js');
const { PDFDocument, rgb } = await import('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

// A sheet with one rectangle of lines; corner O1 at page (100, 100).
const W = 600;
const H = 400;
const O1 = { x: 100, y: 100 };
const pdf = await PDFDocument.create();
const page = pdf.addPage([W, H]);
const ring = [[100, 300], [316, 300], [316, 120], [100, 120]];
for (let i = 0; i < 4; i++) {
  const [a, b] = [ring[i], ring[(i + 1) % 4]];
  page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: 0.7, color: rgb(0, 0, 0) });
}
const task = pdfjs.getDocument({ data: (await pdf.save()).slice(), isEvalSupported: false, verbosity: 0 });
const pdfDoc = await task.promise;
test.after(async () => { clearPdfVectorCache(); state.documents = []; await task.destroy(); });

// The page's operator-list read held until release() (as in snap-grid-sheet.test.mjs).
function heldWholeRead() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const bound = (target, key) => {
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  };
  const pageProxy = (real) => new Proxy(real, {
    get(target, key) {
      if (key !== 'getOperatorList') return bound(target, key);
      return async (...args) => { await gate; return target.getOperatorList(...args); };
    },
  });
  const reader = new Proxy(pdfDoc, {
    get(target, key) {
      if (key !== 'getPage') return bound(target, key);
      return async (pageNum) => pageProxy(await target.getPage(pageNum));
    },
  });
  return { reader, release };
}

// Page 1 of the continuous view at zoom 1, at the client origin: a client
// position is the page position. It keeps its pointerleave listeners.
function makeTarget() {
  const leave = new Set();
  const canvas = { dataset: { page: '1' }, getContext: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }) };
  const pageEl = { dataset: { page: '1' }, querySelector: () => canvas, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }) };
  canvas.closest = () => pageEl;
  return {
    closest: (sel) => (sel === '.canvas-container-cont' ? pageEl : null),
    addEventListener: (type, fn) => { if (type === 'pointerleave') leave.add(fn); },
    removeEventListener: (type, fn) => { if (type === 'pointerleave') leave.delete(fn); },
    leave: () => { for (const fn of [...leave]) fn({ type: 'pointerleave' }); },
    leaveListeners: () => leave.size,
  };
}

// A click-to-place tool whose hover is the shared hover snap, as the
// measurement, line, polyline and shape tools do it; it counts its hovers.
const hovers = [];
registerTool('hoverProbe', {
  onPointerMove(ctx) {
    hovers.push({ x: ctx.x, y: ctx.y });
    paintHoverSnap(ctx, ctx.x, ctx.y);
  },
});
// Another tool, without a hover snap; it counts its moves.
const others = [];
registerTool('otherProbe', { onPointerMove(ctx) { others.push({ x: ctx.x, y: ctx.y }); } });

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** A fresh sheet whose geometry is not read; its read is held. */
function freshSheet() {
  clearPdfVectorCache();
  const held = heldWholeRead();
  const doc = { id: 'sheet', filePath: null, pdfDoc: held.reader, currentPage: 1, scale: 1, viewMode: 'continuous',
    annotations: [], selectedAnnotations: [], pageRotations: {}, textEdits: [], undoStack: [], redoStack: [] };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, enableObjectSnap: true, snapToPdfContent: true,
    enableGridSnap: false, enableAngleSnap: false, snapToEndpoints: true, snapToIntersections: true,
    snapToMidpoints: true, snapToCenters: true, snapToEdges: false };
  state.currentTool = 'hoverProbe';
  for (const k of ['isDrawing', 'isDragging', 'isResizing', 'isPanning', 'isRubberBanding', '_cursor2DDragging']) state[k] = false;
  state.lastSnapResult = null;
  hovers.length = 0;
  others.length = 0;
  return { doc, held, target: makeTarget() };
}

/** One pointer move, handled in its frame. */
async function move(target, x, y, extra = {}) {
  dispatcher.handlePointerMove({ clientX: x, clientY: y, target, pointerType: 'mouse', buttons: 0, ...extra });
  await settle(5);
}

/** Let the held read go and wait until the geometry is kept, then a few frames. */
async function land(held) {
  held.release();
  for (let i = 0; i < 400 && !hasSnapGeometryAt(1, O1.x, O1.y, 1); i++) await settle(5);
  assert.equal(hasSnapGeometryAt(1, O1.x, O1.y, 1), true, 'the geometry arrived');
  await settle(40);
}

const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

test('a pointer that stays still gets its marker when the geometry arrives, once', async () => {
  const { held, target } = freshSheet();
  await move(target, O1.x + 3, O1.y + 3);
  assert.equal(hovers.length, 1);
  assert.equal(state.lastSnapResult, null, 'no geometry yet: no marker');
  await land(held);
  const snap = state.lastSnapResult;
  assert.ok(snap && snap.snapped, `the marker shows without another move: ${JSON.stringify(snap)}`);
  assert.ok(near(snap, O1) < 1e-9, `on the corner: ${JSON.stringify(snap)}`);
  assert.equal(hovers.length, 2, 'the hover ran once more');
  assert.deepEqual(hovers[1], hovers[0], 'at the same position');
  await settle(80);
  assert.equal(hovers.length, 2, 'no repaint loop');
  assert.equal(target.leaveListeners(), 0, 'nothing left listening');
  // A move now finds the geometry: nothing to wait for.
  await move(target, O1.x + 2, O1.y + 2);
  assert.equal(target.leaveListeners(), 0);
  assert.ok(near(state.lastSnapResult, O1) < 1e-9);
});

test('a later move takes over: only the last position snaps, and only once', async () => {
  const { held, target } = freshSheet();
  await move(target, 250, 250);
  await move(target, O1.x + 3, O1.y + 3);
  await land(held);
  assert.equal(hovers.length, 3);
  assert.deepEqual(hovers[2], hovers[1]);
  assert.ok(near(state.lastSnapResult, O1) < 1e-9);
});

for (const [what, act] of [
  ['a press anywhere', () => { for (const l of windowListeners) if (l.type === 'pointerdown') l.fn({ type: 'pointerdown' }); }],
  ['the pointer leaving the page', ({ target }) => target.leave()],
  ['Escape', () => { for (const l of windowListeners) if (l.type === 'keydown') l.fn({ type: 'keydown', key: 'Escape' }); }],
  ['a tool switch', () => { state.currentTool = 'otherProbe'; }],
  ['another page shown', ({ doc }) => { doc.viewMode = 'single'; doc.currentPage = 2; }],
  ['another document', ({ doc }) => { state.documents = [{ ...doc, id: 'other' }]; }],
  ['a zoom (the pointer is over another spot)', ({ doc }) => { doc.scale = 1.25; }],
  ['a stroke running', () => { state.isDrawing = true; }],
]) {
  test(`no marker is added after ${what}`, async () => {
    const sheet = freshSheet();
    await move(sheet.target, O1.x + 3, O1.y + 3);
    act(sheet);
    await land(sheet.held);
    assert.equal(hovers.length, 1, 'the hover is not repeated');
    assert.equal(others.length, 0, 'nor is any other move');
    assert.equal(state.lastSnapResult, null);
    state.isDrawing = false;
  });
}

test('a finger has no hover: a touch leaves no marker behind', async () => {
  const { held, target } = freshSheet();
  // A finger's moves come with the contact down; the dispatcher may still
  // see a lift-off move without buttons.
  await move(target, O1.x + 3, O1.y + 3, { pointerType: 'touch', buttons: 1 });
  await move(target, O1.x + 3, O1.y + 3, { pointerType: 'touch', buttons: 0 });
  await land(held);
  assert.equal(hovers.length, 2);
  assert.equal(state.lastSnapResult, null);
});

test('a finger drag never arms a repeat and never repeats a move', async () => {
  const { held, target } = freshSheet();
  const finger = (x, y, buttons) => ({ clientX: x, clientY: y, target, pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0, buttons });
  dispatcher.handlePointerDown(finger(250, 250, 1));
  for (const [x, y] of [[240, 240], [200, 200], [150, 150], [O1.x + 3, O1.y + 3]]) {
    await move(target, x, y, { pointerType: 'touch', pointerId: 7, buttons: 1 });
    assert.equal(target.leaveListeners(), 0, 'nothing armed during the drag');
  }
  dispatcher.handlePointerUp(finger(O1.x + 3, O1.y + 3, 0));
  assert.equal(hovers.length, 4, 'the drag reached the tool');
  assert.equal(hasSnapGeometryAt(1, O1.x, O1.y, 1), false, 'the geometry was held through the drag');
  await land(held);
  await settle(80);
  assert.equal(hovers.length, 4, 'no move repeated after the geometry arrived');
  assert.equal(state.lastSnapResult, null, 'no marker left behind');
  assert.equal(target.leaveListeners(), 0);
});

test('a hovering pen gets the marker as the mouse does; a button held does not', async () => {
  let { held, target } = freshSheet();
  await move(target, O1.x + 3, O1.y + 3, { pointerType: 'pen', buttons: 0 });
  await land(held);
  assert.equal(hovers.length, 2);
  assert.ok(near(state.lastSnapResult, O1) < 1e-9);

  ({ held, target } = freshSheet());
  await move(target, O1.x + 3, O1.y + 3, { pointerType: 'mouse', buttons: 1 });
  await land(held);
  assert.equal(hovers.length, 1);
  assert.equal(state.lastSnapResult, null);
});

test('a tool without the shared hover snap is not repeated', async () => {
  const { held, target } = freshSheet();
  state.currentTool = 'otherProbe';
  scheduleSnapGeometry(1); // the sheet is being read all the same
  await move(target, O1.x + 3, O1.y + 3);
  await land(held);
  assert.equal(others.length, 1);
  assert.equal(target.leaveListeners(), 0);
});

// The app's own tools whose hover is the shared hover snap.
const { registerAllTools } = await import('./tools/index.js');
for (const tool of ['measureArea', 'measureDistance', 'measurePerimeter', 'measureAngle', 'line', 'polyline']) {
  test(`the ${tool} tool shows the marker on the first hover once the geometry arrives`, async () => {
    registerAllTools();
    const { held, target } = freshSheet();
    state.currentTool = tool;
    await move(target, O1.x + 3, O1.y + 3);
    assert.equal(state.lastSnapResult, null);
    await land(held);
    assert.ok(state.lastSnapResult?.snapped && near(state.lastSnapResult, O1) < 1e-9, JSON.stringify(state.lastSnapResult));
  });
}
