// The measuring snap through the tool dispatcher, with a real sheet (pdf-lib,
// read by PDF.js into the snap index) and the mouse:
// - C2 (the usability pass): the Length tool, clicked a few pixels off each
//   end of a dimension nearest the midpoint of its terminator tick, measures
//   the dimension (its ends), not the ticks' midpoints.
// - Dragging an end of a Length, or a vertex of an area, snaps as the tool
//   that made it: the dimension's end, not the tick's midpoint, and not the
//   end of a markup farther than the drawing's point under the pointer.
// - A grip of a markup that is no measurement (a line) and a run (raceway)
//   still takes the nearest point.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.document.getElementsByClassName ??= () => [];
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
globalThis.requestAnimationFrame ??= (fn) => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const { cloneAnnotation } = await import('../annotations/factory.js');
const { setSnapPointer } = await import('./snap-engine.js');
const { ensurePdfVectorGeometry, clearPdfVectorCache } = await import('./pdf-snap-extractor.js');
const { resolvePointerCoords } = await import('./tool-context.js');
const dispatcher = await import('./tool-dispatcher.js');
const { registerAllTools } = await import('./tools/index.js');
const { createArcMeasurement, createRadius3Measurement, createPolylengthMeasurement, createVolumeMeasurement } =
  await import('./measure-extra-creators.js');
const { createMeasurePerimeterAnnotation, createMeasureAreaAnnotation } = await import('./annotation-creators.js');
registerAllTools();
const { PDFDocument, rgb } = await import('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const W = 612;
const H = 792;
const pageY = (y) => H - y;
// A dimension D0-D1 with an oblique tick at each end that starts at the end:
// the tick's midpoint lies 1.5 pt off the dimension end.
const D0 = { x: 100, y: 650 };
const D1 = { x: 300, y: 650 };
const T = 2.16;
const TICK0 = { x: D0.x - T / 2, y: D0.y - T / 2 };
const TICK1 = { x: D1.x + T / 2, y: D1.y + T / 2 };
// 0.68 pt from the tick's midpoint, 1.08 pt from the dimension end.
const TAP0 = { x: D0.x - 1, y: D0.y - 0.4 };
const TAP1 = { x: D1.x + 1, y: D1.y + 0.4 };
// Two grid lines with their midpoints at y 329.85 (the gate case).
const GRID_X = [60, 460];

async function makeSheet() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([W, H]);
  const line = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: pageY(y1) }, end: { x: x2, y: pageY(y2) },
    thickness: 0.5, color: rgb(0, 0, 0) });
  line(D0.x, D0.y, D1.x, D1.y);
  line(D0.x, D0.y, TICK0.x * 2 - D0.x, TICK0.y * 2 - D0.y);
  line(D1.x, D1.y, TICK1.x * 2 - D1.x, TICK1.y * 2 - D1.y);
  for (const x of GRID_X) line(x, 129.85, x, 529.85);
  return pdf.save();
}

const bytes = await makeSheet();
const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
const pdfDoc = await task.promise;
test.after(async () => { clearPdfVectorCache(); state.documents = []; setSnapPointer('mouse'); await task.destroy(); });

// The page of the continuous view the pointer lands on (as lift-position.test.mjs).
// A 2D context that draws nothing (previews and snap markers).
const ctx2d = new Proxy({}, { get: (o, k) => (k in o ? o[k] : () => ({ width: 0 })), set: (o, k, v) => { o[k] = v; return true; } });
const canvas = { dataset: { page: '1' }, getContext: () => ctx2d, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }), closest: () => pageEl };
const pageEl = { dataset: { page: '1' }, querySelector: () => canvas, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }) };
const target = { id: 'page', closest: (sel) => (sel === '.canvas-container-cont' ? pageEl : null) };

async function openSheet(annotations) {
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, enableObjectSnap: true, snapToPdfContent: true,
    snapToMarkup: true, enableGridSnap: false, enableAngleSnap: false, snapToIntersections: true,
    snapToEndpoints: true, snapToMidpoints: true, snapToCenters: true, snapToEdges: false, objectSnapRadius: 12 };
  const doc = { id: 'measuring-dispatch', filePath: null, pdfDoc, annotations, selectedAnnotations: [], selectedAnnotation: null,
    currentPage: 1, scale: 1, viewMode: 'continuous', undoStack: [], redoStack: [], pageRotations: {}, textEdits: [] };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.isPanning = false;
  state.isDrawing = false;
  state.isDragging = false;
  state.isResizing = false;
  state.activeHandle = null;
  setSnapPointer('mouse');
  await ensurePdfVectorGeometry(1);
  // The client position of a page point: the view here maps 1:1.
  const p = resolvePointerCoords({ clientX: 123, clientY: 456, target });
  assert.deepEqual([p.x, p.y, p.pageNum], [123, 456, 1]);
  return doc;
}

const ev = (p, extra = {}) => ({ clientX: p.x, clientY: p.y, target, pointerType: 'mouse', button: 0, buttons: 1, ...extra });
const tick = () => new Promise((r) => setTimeout(r, 5));
const near = (a, b) => Math.abs(a - b) < 1e-3;

/** Drag grip `handle` of `ann` from where it is to `to`, as the select tool does. */
async function dragGrip(ann, handle, from, to) {
  state.currentTool = 'select';
  const doc = state.documents[0];
  doc.selectedAnnotations = [ann];
  doc.selectedAnnotation = ann;
  state.isResizing = true;
  state.activeHandle = handle;
  state.dragStartX = from.x;
  state.dragStartY = from.y;
  state._dragExitedDeadzone = true;
  state.originalAnnotation = cloneAnnotation(ann);
  state.originalAnnotations = [cloneAnnotation(ann)];
  dispatcher.handlePointerMove(ev(to));
  await tick();
  state.isResizing = false;
  state.activeHandle = null;
  state.originalAnnotation = null;
}

test('C2: the Length tool with the mouse measures the dimension, not its ticks\' midpoints', async () => {
  const doc = await openSheet([]);
  state.currentTool = 'measureDistance';
  for (const [i, p] of [TAP0, TAP1, { x: 200, y: 670 }].entries()) {
    dispatcher.handlePointerMove(ev(p, { buttons: 0 }));
    await tick();
    dispatcher.handlePointerDown(ev(p));
    dispatcher.handlePointerUp(ev(p, { buttons: 0 }));
    await tick();
    if (i === 0) assert.ok(state.dimPoints?.length === 1, `first click: ${JSON.stringify(state.dimPoints)}`);
  }
  const made = doc.annotations.filter((a) => a.type === 'measureDistance');
  assert.equal(made.length, 1, JSON.stringify(doc.annotations.map((a) => a.type)));
  const [m] = made;
  // The measured points are the extension lines' tips; the third click set
  // the dimension line's side.
  assert.ok(near(m.leaderStartX, D0.x) && near(m.leaderStartY, D0.y), `start ${m.leaderStartX},${m.leaderStartY}`);
  assert.ok(near(m.leaderEndX, D1.x) && near(m.leaderEndY, D1.y), `end ${m.leaderEndX},${m.leaderEndY}`);
  assert.ok(Math.abs(m.measurePixels - 200) < 1e-3, `measured ${m.measurePixels}`);
  state.currentTool = 'select';
});

test('dragging a Length\'s end snaps as the Length tool: the dimension end, not the tick\'s midpoint', async () => {
  const len = { id: 'len', type: 'measureDistance', page: 1, startX: D0.x, startY: D0.y, endX: 280, endY: 650 };
  await openSheet([len]);
  await dragGrip(len, 'line_end', { x: 280, y: 650 }, TAP1);
  assert.ok(near(len.endX, D1.x) && near(len.endY, D1.y), `end ${len.endX},${len.endY}`);
  assert.ok(near(len.startX, D0.x) && near(len.startY, D0.y));
});

test('dragging the measured end of a Length with extension lines: the dimension end', async () => {
  const len = { id: 'len', type: 'measureDistance', page: 1, startX: D0.x, startY: 668, endX: 280, endY: 668,
    leaderStartX: D0.x, leaderStartY: D0.y, leaderEndX: 280, leaderEndY: 650, dimExtension: true };
  await openSheet([len]);
  await dragGrip(len, 'leader_end', { x: 280, y: 650 }, TAP1);
  assert.ok(near(len.leaderEndX, D1.x) && near(len.leaderEndY, D1.y), `end ${len.leaderEndX},${len.leaderEndY}`);
});

test('dragging an area\'s vertex snaps as the area tool: the drawing\'s point, not a farther markup end', async () => {
  // The gate case on a grip: a "Length by a drag" beside the grid line, its
  // end 9.96 pt from the pointer; the grid line's midpoint 2.4 pt.
  const beside = { id: 'len1', type: 'measureDistance', page: 1, startX: 59.799, startY: 317.493, endX: 459.456, endY: 317.493 };
  const area = { id: 'a1', type: 'measureArea', page: 1, points: [{ x: 30, y: 300 }, { x: 30, y: 400 }, { x: 10, y: 400 }] };
  await openSheet([beside, area]);
  await dragGrip(area, 'polyline_node_0', { x: 30, y: 300 }, { x: 60, y: 327.45 });
  assert.ok(near(area.points[0].x, 60) && near(area.points[0].y, 329.85), `vertex ${JSON.stringify(area.points[0])}`);
  // And beside a dimension end: the end, not the tick's midpoint.
  await dragGrip(area, 'polyline_node_1', { x: 30, y: 400 }, TAP1);
  assert.ok(near(area.points[1].x, D1.x) && near(area.points[1].y, D1.y), `vertex ${JSON.stringify(area.points[1])}`);
});

test('a grip of a line and of a run takes the nearest point, as before', async () => {
  const line = { id: 'l1', type: 'line', page: 1, startX: D0.x, startY: D0.y, endX: 280, endY: 650 };
  await openSheet([line]);
  await dragGrip(line, 'line_end', { x: 280, y: 650 }, TAP1);
  assert.ok(near(line.endX, TICK1.x) && near(line.endY, TICK1.y), `line end ${line.endX},${line.endY}`);
  const run = { id: 'r1', type: 'measurePerimeter', measureKind: 'raceway', page: 1, points: [{ x: 280, y: 650 }, { x: 280, y: 700 }] };
  await openSheet([run]);
  await dragGrip(run, 'polyline_node_0', { x: 280, y: 650 }, TAP1);
  assert.ok(near(run.points[0].x, TICK1.x) && near(run.points[0].y, TICK1.y), `run vertex ${JSON.stringify(run.points[0])}`);
});

// Every measured markup the measuring tools make (snap-aim.js), by the grip
// that moves a measured point. Radius and diameter (dimension-radius-tool.js)
// and the three-point radius are Lengths without extension lines; a
// dimension chain's links (dimChainAdd) are Lengths with them; polylength
// and arc are perimeters, volume is an area, a hole is an area's ring; the
// scale-measure pick makes no markup. Each grip, dragged 0.68 pt from a tick's
// midpoint and 1.08 pt from the dimension end, lands on the end.
test('every measured markup type: its measured-point grip lands on the dimension end, not the tick\'s midpoint', async () => {
  const P = { x: 280, y: 650 };
  const cases = [
    ['radius (radius tool)', () => ({ id: 'r', type: 'measureDistance', page: 1, startX: 200, startY: 600, endX: P.x, endY: P.y,
      startHead: 'none', endHead: 'closed', dimExtension: false }), 'line_end', (a) => [a.endX, a.endY]],
    ['diameter (diameter tool)', () => ({ id: 'd', type: 'measureDistance', page: 1, startX: P.x, startY: P.y, endX: 200, endY: 600,
      startHead: 'closed', endHead: 'closed', dimExtension: false }), 'line_start', (a) => [a.startX, a.startY]],
    ['three-point radius', () => createRadius3Measurement({ x: 240, y: 610 }, { x: 200, y: 650 }, { x: 240, y: 690 }), 'line_end',
      (a) => [a.endX, a.endY]],
    ['dimension chain link', () => ({ id: 'c', type: 'measureDistance', page: 1, startX: 120, startY: 668, endX: P.x, endY: 668,
      leaderStartX: 120, leaderStartY: 650, leaderEndX: P.x, leaderEndY: P.y, dimExtension: true, opsKettingId: 'k1' }), 'leader_end',
      (a) => [a.leaderEndX, a.leaderEndY]],
    ['perimeter', () => createMeasurePerimeterAnnotation([{ x: 200, y: 700 }, { x: 240, y: 700 }, P]), 'polyline_node_2',
      (a) => [a.points[2].x, a.points[2].y]],
    ['polylength', () => createPolylengthMeasurement([{ x: 200, y: 700 }, P]), 'polyline_node_1', (a) => [a.points[1].x, a.points[1].y]],
    ['arc', () => createArcMeasurement({ x: 200, y: 700 }, { x: 240, y: 690 }, P), 'polyline_node_last', (a) => {
      const q = a.points[a.points.length - 1]; return [q.x, q.y];
    }],
    ['area', () => createMeasureAreaAnnotation([{ x: 200, y: 700 }, { x: 240, y: 700 }, P]), 'polyline_node_2',
      (a) => [a.points[2].x, a.points[2].y]],
    ['volume', () => createVolumeMeasurement([{ x: 200, y: 700 }, { x: 240, y: 700 }, P]), 'polyline_node_2',
      (a) => [a.points[2].x, a.points[2].y]],
    ['hole of an area', () => ({ ...createMeasureAreaAnnotation([{ x: 150, y: 600 }, { x: 350, y: 600 }, { x: 350, y: 760 }, { x: 150, y: 760 }]),
      holes: [[{ x: 250, y: 700 }, { x: 260, y: 720 }, P]] }), 'polyline_node_hole_0_2', (a) => [a.holes[0][2].x, a.holes[0][2].y]],
    ['angle', () => ({ id: 'g', type: 'measureAngle', page: 1, point1: { x: 200, y: 700 }, vertex: { x: 240, y: 700 }, point2: { ...P } }),
      'polyline_node_2', (a) => [a.point2.x, a.point2.y]],
  ];
  for (const [name, make, grip, moved] of cases) {
    const ann = make();
    assert.ok(ann, name);
    ann.page = 1;
    const handle = grip === 'polyline_node_last' ? `polyline_node_${ann.points.length - 1}` : grip;
    const from = moved(ann);
    // On a sheet with only the drawing, and with the mouse.
    await openSheet([ann]);
    await dragGrip(ann, handle, { x: from[0], y: from[1] }, TAP1);
    const [x, y] = moved(ann);
    assert.ok(near(x, D1.x) && near(y, D1.y), `${name} (${ann.type}${ann.measureKind ? ` ${ann.measureKind}` : ''}, ${handle}): ${x},${y}`);
  }
});
