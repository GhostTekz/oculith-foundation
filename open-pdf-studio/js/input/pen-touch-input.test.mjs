// Event-level tests of pen-touch-input.js: pointer events go to the window
// listeners installPenTouchInput adds, and the test records what reaches the
// tools after them. The snap geometry is read on the test's word
// (ensureSnapGeometryNear returns a promise the test settles), so a pen or a
// finger held for it (holdForGeometry) lands when the test says.
//
// The other modules pen-touch-input.js imports are stubs
// (pen-touch-input-test-hooks.mjs); the pointer rules (pointer-policy.js),
// palm rejection and the gesture recognizer are real.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./pen-touch-input-test-hooks.mjs', import.meta.url);

// ── A small browser ─────────────────────────────────────────────────────────
const listeners = new Map(); // type -> [{ fn, capture }]
globalThis.window = globalThis;
globalThis.addEventListener = (type, fn, opts) => {
  const capture = opts === true || !!opts?.capture;
  if (!listeners.has(type)) listeners.set(type, []);
  listeners.get(type).push({ fn, capture });
};
globalThis.removeEventListener = () => {};

class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, init);
    this.type = type;
    this.timeStamp = init.timeStamp ?? performance.now();
    this.isTrusted = false;
    this.stopped = false;
    this.defaultPrevented = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = true; }
}
globalThis.PointerEvent = class PointerEvent extends FakeEvent {};
globalThis.MouseEvent = class MouseEvent extends FakeEvent {};

/** What reached the tools, as 'down 1@10,10', 'move 1@12,10', 'up 1@12,10'. */
const tools = [];
// The same events with their place as numbers (the view tests compare them).
const landed = [];
// The points a point tool has placed (keyboard-handlers pointsInProgress):
// one per pointerdown or per pointerup that reaches it, as placeOn says.
let placeOn = null;
let points = 0;
let pointsTakenBack = 0;

function propagate(ev) {
  for (const l of listeners.get(ev.type) || []) {
    if (!l.capture) continue;
    l.fn(ev);
    if (ev.stopped) return;
  }
  if (ev.type.startsWith('pointer')) {
    tools.push(`${ev.type.slice('pointer'.length)} ${ev.pointerId}@${ev.clientX},${ev.clientY}`);
    landed.push({ type: ev.type.slice('pointer'.length), id: ev.pointerId, x: ev.clientX, y: ev.clientY });
    if (placeOn && ev.type === `pointer${placeOn}`) points += 1;
  }
}

const surface = {
  closest: (sel) => (sel === '#pdf-container' ? surface : null),
  dispatchEvent(ev) { ev.target ??= surface; propagate(ev); return true; },
};

globalThis.document = {
  documentElement: { classList: { add() {}, remove() {}, contains: () => false } },
  elementFromPoint: () => surface,
  elementsFromPoint: () => [surface],
  getElementById: () => null,
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = (t) => clearTimeout(t);

/** A pointer event from the device, on the drawing surface. */
function fire(type, id, pointerType, x, y) {
  const ev = new FakeEvent(`pointer${type}`, {
    pointerId: id, pointerType, isPrimary: true, clientX: x, clientY: y, screenX: x, screenY: y,
    target: surface, cancelable: true, pressure: type === 'up' ? 0 : 0.5, width: 1, height: 1,
    button: type === 'move' ? -1 : 0, buttons: type === 'up' ? 0 : 1,
  });
  propagate(ev);
  return ev;
}
const finger = (type, id, x, y) => fire(type, id, 'touch', x, y);
const pen = (type, id, x, y) => fire(type, id, 'pen', x, y);
const mouse = (type, id, x, y) => fire(type, id, 'mouse', x, y);

// ── The snap geometry, read on the test's word ─────────────────────────────
// Left of x = 40 the drawing's geometry is not read yet; from 40 on it is.
const READ_FROM_X = 40;
const reads = []; // { x, y, done }: ensureSnapGeometryNear calls waiting

function readGeometryAt(x, y) {
  const i = reads.findIndex((r) => r.x === x && r.y === y);
  assert.ok(i >= 0, `a read of the geometry at ${x},${y} was asked`);
  reads.splice(i, 1)[0].done();
}
const settle = () => new Promise((r) => setImmediate(r));

// ── The app around it ───────────────────────────────────────────────────────
const PDF = {};
const doc = { pdfDoc: PDF, scale: 1, selectedAnnotations: [] };
// The drawing shown and the page under the pointer: a test that switches tab
// or turns the page changes these.
let shown = doc;
let pageShown = 1;
// The view: a page point p is on the screen at offset + zoom * turned(p),
// turned a quarter (x, y) -> (PAGE_H - y, x). `mapped` false: the page point
// under a pointer cannot be told (no page canvas there).
const PAGE_H = 800;
const view = { zoom: 1, ox: 0, oy: 0, quarter: false, mapped: true };
function toPage(cx, cy) {
  if (view.zoom === 1 && !view.ox && !view.oy && !view.quarter) return { x: cx, y: cy };
  const u = (cx - view.ox) / view.zoom, v = (cy - view.oy) / view.zoom;
  return view.quarter ? { x: v, y: PAGE_H - u } : { x: u, y: v };
}
const state = {
  currentTool: 'line',
  preferences: { snapToPdfContent: true, fingerDraw: 'always', penSeen: true, touchUndoGestures: false },
  isDrawing: false,
};
const navigation = [];
let gesturesCancelled = 0;

globalThis.__penTouchStubs = {
  state,
  getActiveDocument: () => shown,
  getAnnotationBounds: () => null,
  resolvePointerCoords: (e) => ({ canvas: view.mapped ? {} : null, ...toPage(e.clientX, e.clientY), pageNum: pageShown }),
  isTabletLayout: () => false,
  createPenButton: () => ({ stroke() {}, button() {} }),
  createPenLinkTap: () => ({ cancel() {}, down() {}, move() {}, up: () => null }),
  snapRadiusPx: () => 10,
  hasSnapGeometryAt: (page, x) => x >= READ_FROM_X,
  ensureSnapGeometryNear: (page, x, y) => new Promise((done) => { reads.push({ x, y, done }); }),
  cancelPointerGesture: () => { gesturesCancelled += 1; },
  pinchStart: () => navigation.push('pinch-start'),
  pinchEnd: () => navigation.push('pinch-end'),
  panStart: () => navigation.push('pan-start'),
  panEnd: () => navigation.push('pan-end'),
  pointsInProgress: () => points,
  undoLastPoint: () => { points -= 1; pointsTakenBack += 1; },
  typingNote: () => null,
  selectMoreMode: () => false,
  wantsPenSelectMore: () => false,
};

const { installPenTouchInput, cancelActiveStroke } = await import('./pen-touch-input.js');
installPenTouchInput();

// Each test starts clean: what an earlier (failed) test left waiting lands
// now, before the record is cleared.
async function fresh(tool = 'line') {
  while (reads.length) reads.shift().done();
  await settle();
  await settle();
  tools.length = 0;
  landed.length = 0;
  Object.assign(view, { zoom: 1, ox: 0, oy: 0, quarter: false, mapped: true });
  doc.scale = 1;
  navigation.length = 0;
  gesturesCancelled = 0;
  state.currentTool = tool;
  shown = doc;
  pageShown = 1;
  doc.pdfDoc = PDF;
  placeOn = null;
  points = 0;
  pointsTakenBack = 0;
}

// Touch first: after a pen, palm rejection ignores fingers for a while.

test('pinching cannot leave a dimension, arc, volume or cutout point behind', async () => {
  for (const tool of ['radius', 'diameter', 'measureRadius3', 'measureArc', 'measureVolume', 'addHole']) {
    await fresh(tool);
    finger('down', 50, 80, 60);
    finger('down', 51, 140, 60);
    finger('move', 50, 50, 60);
    finger('move', 51, 170, 60);
    finger('up', 51, 170, 60);
    finger('up', 50, 50, 60);
    assert.deepEqual(tools, [], tool);
    finger('down', 52, 80, 60);
    finger('up', 52, 83, 61);
    assert.deepEqual(tools, ['down 52@83,61', 'up 52@83,61'], tool);
  }
});

test('a deferred point cannot land as a different tool after a switch', async () => {
  await fresh('measureArea');
  finger('down', 55, 80, 60);
  state.currentTool = 'count';
  finger('up', 55, 80, 60);
  assert.deepEqual(tools, []);
});

test('a second touch awaiting the first line end stays provisional when snap data arrives', async () => {
  await fresh('line');
  finger('down', 57, 10, 10);
  finger('up', 57, 10, 10);
  finger('down', 58, 80, 60);
  // The first tap starts the line as its geometry comes in. Finger 58
  // is still down and has yet to become a pinch with finger 59.
  state.isDrawing = true;
  try {
    readGeometryAt(10, 10);
    await settle();
    finger('down', 59, 140, 60);
    finger('move', 58, 50, 60);
    finger('move', 59, 170, 60);
    finger('up', 59, 170, 60);
    finger('up', 58, 50, 60);
    assert.deepEqual(tools, ['down 57@10,10', 'up 57@10,10']);
    assert.equal(gesturesCancelled, 0, 'the previous endpoint stays active');
  } finally {
    state.isDrawing = false;
  }
});

test('a finger held for the geometry and lifted, then a finger that needs none: the held one lands first', async () => {
  await fresh();
  finger('down', 1, 10, 10);
  finger('move', 1, 20, 10);
  finger('up', 1, 20, 10);
  // The second finger lands where the geometry is read: it waits its turn.
  finger('down', 2, 50, 50);
  finger('move', 2, 60, 50);
  finger('up', 2, 60, 50);
  await settle();
  assert.deepEqual(tools, [], 'nothing lands before the first finger has its geometry');
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, [
    'down 1@10,10', 'move 1@20,10', 'up 1@20,10',
    'down 2@50,50', 'move 2@60,50', 'up 2@60,50',
  ]);
});

test('a finger held and lifted before the geometry arrives is replayed once, in order', async () => {
  await fresh();
  finger('down', 3, 10, 10);
  finger('move', 3, 15, 12);
  finger('move', 3, 20, 14);
  finger('up', 3, 20, 14);
  assert.deepEqual(tools, []);
  readGeometryAt(10, 10);
  await settle();
  await settle();
  assert.deepEqual(tools, ['down 3@10,10', 'move 3@15,12', 'move 3@20,14', 'up 3@20,14']);
  // The next stroke, where the geometry is read, goes straight to the tool.
  finger('down', 4, 50, 50);
  finger('up', 4, 50, 50);
  await settle();
  assert.deepEqual(tools.slice(4), ['down 4@50,50', 'up 4@50,50']);
});

test('a pinch with two fingers puts nothing into the drawing tool, also after the geometry arrives', async () => {
  await fresh();
  finger('down', 5, 10, 10); // held for the geometry
  finger('down', 6, 100, 100); // the second finger: a pinch
  for (let i = 1; i <= 5; i++) {
    finger('move', 5, 10 - 4 * i, 10 - 4 * i);
    finger('move', 6, 100 + 4 * i, 100 + 4 * i);
  }
  finger('up', 5, -10, -10);
  finger('up', 6, 120, 120);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, [], 'neither finger reaches the line tool');
  assert.ok(navigation.includes('pinch-start'), 'both fingers pinch (the held finger moves the pinch too)');
});

test('a held finger cannot place a point on a new sheet, and the old canvas is released', async () => {
  const { beforeLeavingSheet } = await import('../core/document-lifecycle.js');
  await fresh('measureArea');
  state.activeContinuousCanvas = surface;
  state.activeContinuousPage = 1;
  finger('down', 73, 50, 50);
  beforeLeavingSheet(doc);
  finger('up', 73, 50, 50);
  await settle();
  assert.deepEqual(tools, []);
  assert.equal(state.activeContinuousCanvas, null);
  assert.equal(state.activeContinuousPage, null);
});

test('finger points of a point tool land in the order they were tapped', async () => {
  await fresh('measureArea');
  finger('down', 7, 10, 10);
  finger('up', 7, 10, 10); // its point waits for the geometry here
  finger('down', 8, 50, 50);
  finger('up', 8, 50, 50); // the geometry here is read
  await settle();
  assert.deepEqual(tools, [], 'the second point does not land before the first');
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 7@10,10', 'up 7@10,10', 'down 8@50,50', 'up 8@50,50']);
});

test('the pen wins over a finger held for the geometry: the finger never lands', async () => {
  await fresh();
  finger('down', 9, 10, 10); // held
  finger('move', 9, 15, 10);
  pen('down', 20, 50, 50); // where the geometry is read: straight to the tool
  pen('move', 20, 60, 50);
  finger('move', 9, 20, 10);
  finger('up', 9, 20, 10);
  pen('up', 20, 60, 50);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 20@50,50', 'move 20@60,50', 'up 20@60,50']);
});

test('a second pen tap on the same pointer id, the first still held: both land, first tap first', async () => {
  await fresh();
  pen('down', 21, 10, 10);
  pen('up', 21, 10, 10);
  pen('down', 21, 50, 50); // the same pen again, where the geometry is read
  pen('move', 21, 55, 50);
  pen('up', 21, 55, 50);
  await settle();
  assert.deepEqual(tools, []);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 21@10,10', 'up 21@10,10', 'down 21@50,50', 'move 21@55,50', 'up 21@55,50']);
});

test('two pen taps held for the geometry: neither is dropped, and they land in order', async () => {
  await fresh();
  pen('down', 21, 10, 10);
  pen('up', 21, 10, 10);
  pen('down', 21, 20, 20);
  pen('up', 21, 20, 20);
  // The second tap's geometry comes first: it still waits for the first.
  readGeometryAt(20, 20);
  await settle();
  assert.deepEqual(tools, []);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 21@10,10', 'up 21@10,10', 'down 21@20,20', 'up 21@20,20']);
});

test('a palm on the screen while the pen is held does not drop the pen', async () => {
  await fresh();
  pen('down', 22, 10, 10); // held
  finger('down', 30, 200, 200); // the palm
  pen('move', 22, 14, 10);
  finger('move', 30, 205, 200);
  finger('up', 30, 205, 200);
  pen('up', 22, 14, 10);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 22@10,10', 'move 22@14,10', 'up 22@14,10']);
});

test('the system cancels a held pen down after an earlier tap landed: that point is not taken back', async () => {
  await fresh('measureArea');
  placeOn = 'down';
  pen('down', 24, 10, 10);
  pen('up', 24, 10, 10);
  pen('down', 24, 20, 20); // held behind the first tap
  readGeometryAt(10, 10);
  await settle();
  assert.equal(points, 1, 'the first tap placed its point');
  pen('cancel', 24, 20, 20); // the second down never reached the tool
  readGeometryAt(20, 20);
  await settle();
  assert.equal(pointsTakenBack, 0);
  assert.equal(points, 1);
  assert.deepEqual(tools, ['down 24@10,10', 'up 24@10,10']);
});

test('a held pen down replayed after an earlier tap landed counts its own points only', async () => {
  await fresh('measureArea');
  placeOn = 'up'; // this tool places its point when the pen lifts
  pen('down', 25, 10, 10);
  pen('up', 25, 10, 10);
  pen('down', 25, 20, 20);
  readGeometryAt(10, 10);
  await settle();
  readGeometryAt(20, 20); // the second down reaches the tool, still down
  await settle();
  assert.equal(points, 1);
  pen('cancel', 25, 20, 20); // its down placed nothing: nothing to take back
  assert.equal(pointsTakenBack, 0);
  assert.equal(points, 1);
});

test('Escape drops the taps still waiting for the geometry, not only the pen that is down', async () => {
  await fresh();
  pen('down', 26, 10, 10);
  pen('up', 26, 10, 10);
  pen('down', 26, 20, 20); // held, still down
  assert.equal(cancelActiveStroke(), true);
  pen('up', 26, 20, 20);
  readGeometryAt(10, 10);
  readGeometryAt(20, 20);
  await settle();
  assert.deepEqual(tools, []);
});

test('a pen tap held under one tool does not land after a change of tool', async () => {
  await fresh();
  pen('down', 27, 10, 10);
  pen('up', 27, 10, 10);
  state.currentTool = 'select';
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, []);
});

test('a mouse click while a pen tap is held drops the tap: it never lands after the click', async () => {
  await fresh();
  pen('down', 23, 10, 10);
  pen('up', 23, 10, 10);
  mouse('down', 1, 50, 50);
  mouse('up', 1, 50, 50);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 1@50,50', 'up 1@50,50']);
  assert.equal(gesturesCancelled, 0);
});

// A held tap is replayed at its place on the screen: it lands only on the
// sheet it went down on.

test('a tap held for the geometry does not land in another drawing after a switch of tab', async () => {
  await fresh();
  pen('down', 40, 10, 10);
  pen('up', 40, 10, 10);
  pen('down', 41, 12, 12);
  pen('up', 41, 12, 12);
  shown = { pdfDoc: {}, scale: 1, selectedAnnotations: [] }; // the other tab
  readGeometryAt(10, 10);
  readGeometryAt(12, 12);
  await settle();
  assert.deepEqual(tools, [], 'neither tap lands in the drawing now shown');
  // Back on the first drawing they do not land late either, and a new tap does.
  shown = doc;
  await settle();
  assert.deepEqual(tools, []);
  pen('down', 42, 50, 50);
  pen('up', 42, 50, 50);
  await settle();
  assert.deepEqual(tools, ['down 42@50,50', 'up 42@50,50']);
});

test('a tap held for the geometry does not land after the drawing was loaded again in its tab', async () => {
  await fresh();
  pen('down', 43, 10, 10);
  pen('up', 43, 10, 10);
  doc.pdfDoc = {}; // the same tab, another PDF in it
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, []);
});

test('a tap held for the geometry does not land on another page after the page is turned', async () => {
  await fresh();
  pen('down', 44, 10, 10);
  pen('up', 44, 10, 10);
  // A tap made after the turn, where the geometry is read, is on the new page.
  pageShown = 2;
  pen('down', 45, 50, 50);
  pen('up', 45, 50, 50);
  await settle();
  assert.deepEqual(tools, [], 'the later tap still waits its turn');
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 45@50,50', 'up 45@50,50'], 'the tap of page 1 is dropped, the tap of page 2 lands');
});

test('taps held for the geometry land in order when the drawing and the page stay as they were', async () => {
  await fresh();
  pageShown = 3;
  pen('down', 46, 10, 10);
  pen('up', 46, 10, 10);
  pen('down', 47, 20, 10);
  pen('up', 47, 20, 10);
  pen('down', 48, 50, 50);
  pen('up', 48, 50, 50);
  readGeometryAt(20, 10); // the second tap's geometry comes first
  await settle();
  assert.deepEqual(tools, []);
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 46@10,10', 'up 46@10,10', 'down 47@20,10', 'up 47@20,10', 'down 48@50,50', 'up 48@50,50']);
});

// A held tap lands on the spot of the drawing it touched: where its page
// point is on the screen when its turn comes.

const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-9, `${what}: ${a} is ${b}`);
/** The landed events as page points, through the view as it is now. */
const landedOnPage = () => landed.map((l) => ({ type: l.type, id: l.id, ...toPage(l.x, l.y) }));

async function heldStrokeLandsAfter(change, id) {
  await fresh();
  pen('down', id, 10, 10);
  pen('move', id, 20, 14);
  pen('up', id, 30, 18);
  const made = [{ x: 10, y: 10 }, { x: 20, y: 14 }, { x: 30, y: 18 }]; // page points: the view was 1:1
  change();
  readGeometryAt(10, 10);
  await settle();
  const got = landedOnPage();
  assert.deepEqual(got.map((g) => `${g.type} ${g.id}`), [`down ${id}`, `move ${id}`, `up ${id}`]);
  for (const [i, g] of got.entries()) {
    near(g.x, made[i].x, `${g.type} x`);
    near(g.y, made[i].y, `${g.type} y`);
  }
  return landed.slice();
}

test('a held tap lands on the same page point after a pan', async () => {
  const at = await heldStrokeLandsAfter(() => { view.ox = 37.5; view.oy = -112.25; }, 50);
  near(at[0].x, 47.5, 'the down moved with the sheet, x');
  near(at[0].y, -102.25, 'the down moved with the sheet, y');
});

test('a held tap lands on the same page point after a zoom in', async () => {
  const at = await heldStrokeLandsAfter(() => { view.zoom = 3.7; view.ox = -55.3; view.oy = 12.9; }, 51);
  near(at[0].x, -55.3 + 3.7 * 10, 'the down, x');
  near(at[0].y, 12.9 + 3.7 * 10, 'the down, y');
});

test('a held tap lands on the same page point after a zoom out', async () => {
  await heldStrokeLandsAfter(() => { view.zoom = 0.23; view.ox = 301.7; view.oy = 96.1; }, 52);
});

test('a held tap lands on the same page point after the view is turned', async () => {
  const at = await heldStrokeLandsAfter(() => { view.quarter = true; view.zoom = 1.5; view.ox = 20; view.oy = 40; }, 53);
  // Page (10, 10) turned a quarter is (PAGE_H - 10, 10) in the view.
  near(at[0].x, 20 + 1.5 * (PAGE_H - 10), 'the down, x');
  near(at[0].y, 40 + 1.5 * 10, 'the down, y');
});

test('with the view as it was, a held tap goes to the tool exactly as it came in', async () => {
  await fresh();
  pen('down', 54, 10.125, 10.3);
  pen('move', 54, 20.7, 14.1);
  pen('up', 54, 30.9, 18.6);
  readGeometryAt(10.125, 10.3);
  await settle();
  assert.deepEqual(landed, [
    { type: 'down', id: 54, x: 10.125, y: 10.3 }, { type: 'move', id: 54, x: 20.7, y: 14.1 }, { type: 'up', id: 54, x: 30.9, y: 18.6 },
  ]);
});

test('a pen still down when the view moved under it does not land, and what it does next reaches no tool', async () => {
  await fresh();
  pen('down', 55, 10, 10);
  view.ox = 40;
  readGeometryAt(10, 10);
  await settle();
  pen('move', 55, 12, 10);
  pen('up', 55, 12, 10);
  await settle();
  assert.deepEqual(tools, []);
});

test('a held tap whose page point could not be told lands only while the view is as it was', async () => {
  await fresh();
  pen('down', 56, 10, 10);
  pen('up', 56, 10, 10);
  view.mapped = false; // the next tap: no page point to keep
  pen('down', 57, 60, 60);
  pen('up', 57, 60, 60);
  view.mapped = true;
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(tools, ['down 56@10,10', 'up 56@10,10', 'down 57@60,60', 'up 57@60,60'], 'the view is as it was: both land');

  await fresh();
  pen('down', 58, 10, 10);
  pen('up', 58, 10, 10);
  view.mapped = false;
  pen('down', 59, 60, 60);
  pen('up', 59, 60, 60);
  view.mapped = true;
  doc.scale = 2; // zoomed meanwhile
  view.zoom = 2;
  readGeometryAt(10, 10);
  await settle();
  assert.deepEqual(landed.map((l) => `${l.type} ${l.id}`), ['down 58', 'up 58'], 'the tap without a page point is dropped');
  near(landed[0].x, 20, 'the other lands on its page point, x');
  near(landed[0].y, 20, 'the other lands on its page point, y');
});

test('leaving a sheet cancels pending pen taps before the next sheet can receive the release', async () => {
  const { beforeLeavingSheet } = await import('../core/document-lifecycle.js');
  await fresh();
  pen('down', 72, 10, 10);
  pen('up', 72, 10, 10);
  pen('down', 72, 20, 20);
  beforeLeavingSheet(doc);
  pen('up', 72, 20, 20);
  readGeometryAt(10, 10);
  readGeometryAt(20, 20);
  await settle();
  assert.deepEqual(tools, []);
});
