// The measuring tools on a sheet that already carries markups, through the
// real path: a sheet drawn with pdf-lib, read by PDF.js into the snap index,
// and performSnap with the options each tool snaps with (snapOptionsForTool,
// as the tool context and the dispatcher pass them), for the mouse, a pen
// and a finger.
//
// - The gate case: a pen on two grid lines 400 pt apart, 2.4 pt from their
//   midpoints, about 10 pt from the ends of a "Length by a drag" drawn
//   earlier. Every measuring tool takes the grid lines (400 pt), not the
//   markup's ends (399.657 pt).
// - C2 (the usability pass): a Length picked with the mouse a few pixels
//   off a dimension end nearest the midpoint of its terminator tick takes
//   the dimension end (since the measuring tools aim at ends), also with a
//   markup ending beside it.
// - Continuing or joining a run: a markup's end the pointer is nearest to,
//   and a placed vertex (closing an area), still snap.
// - Drawing tools snap as they did.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const { performSnap, setSnapPointer } = await import('./snap-engine.js');
const { ensurePdfVectorGeometry, clearPdfVectorCache } = await import('./pdf-snap-extractor.js');
const { snapOptionsForTool } = await import('./snap-aim.js');
const { PDFDocument, rgb } = await import('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const W = 612;
const H = 792;
const pageY = (y) => H - y;
// The tools that measure (snap-aim.js); the calibration pick passes its own options.
const MEASURING = ['measureDistance', 'measurePolylength', 'measurePerimeter', 'measureArea', 'measureVolume',
  'addHole', 'measureAngle', 'measureArc', 'measureRadius3', 'radius', 'diameter', 'scaleMeasure', 'dimChainAdd'];
const DRAWING_TOOLS = ['line', 'polyline', 'count', 'raceway', 'select', undefined];
const POINTERS = ['mouse', 'pen', 'touch'];

// Two vertical grid lines (the gate case).
const GRID_X = [60, 460];
const GRID_TOP = 129.85;
const GRID_BOTTOM = 529.85;
const GRID_MID_Y = 329.85;
// A dimension line D0-D1 with an oblique tick at each end that starts at the
// end: the tick's midpoint lies 1.5 pt off the dimension end.
const D0 = { x: 100, y: 650 };
const D1 = { x: 300, y: 650 };
const T = 2.16;
// A wall line, for joining and closing.
const WALL = { x1: 150, y1: 723, x2: 260, y2: 723 };

async function makeSheet() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([W, H]);
  const line = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: pageY(y1) }, end: { x: x2, y: pageY(y2) },
    thickness: 0.5, color: rgb(0, 0, 0) });
  for (const x of GRID_X) line(x, GRID_TOP, x, GRID_BOTTOM);
  line(D0.x, D0.y, D1.x, D1.y);
  line(D0.x, D0.y, D0.x - T, D0.y - T);
  line(D1.x, D1.y, D1.x + T, D1.y + T);
  line(WALL.x1, WALL.y1, WALL.x2, WALL.y2);
  return pdf.save();
}

const bytes = await makeSheet();
const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
const pdfDoc = await task.promise;
test.after(async () => { clearPdfVectorCache(); state.documents = []; setSnapPointer('mouse'); await task.destroy(); });

// Markups drawn earlier: the "Length by a drag" beside the grid lines, a
// length that ends 2.65 pt beside the dimension's left end, and a run that
// ends in the open 3 pt above the wall line.
const beside = { id: 'len1', type: 'measureDistance', page: 1, startX: 59.799, startY: 317.493, endX: 459.456, endY: 317.493 };
const nearTick = { id: 'len2', type: 'measureDistance', page: 1, startX: 40, startY: 650.4, endX: 97.38, endY: 650.4 };
const run = { id: 'len3', type: 'measureDistance', page: 1, startX: 120, startY: 760, endX: 200, endY: 720 };
const MARKUPS = [beside, nearTick, run];

function openSheet() {
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, enableObjectSnap: true, snapToPdfContent: true,
    snapToMarkup: true, enableGridSnap: false, enableAngleSnap: false, snapToIntersections: true,
    snapToEndpoints: true, snapToMidpoints: true, snapToCenters: true, snapToEdges: false, objectSnapRadius: 12 };
  state.documents = [{ id: 'measuring-sheet', filePath: null, pdfDoc, currentPage: 1, annotations: MARKUPS,
    pageRotations: {}, textEdits: [] }];
  state.activeDocumentIndex = 0;
}

const snapAt = ([x, y], tool, inProgress) => performSnap(x, y, MARKUPS, 1, 1, undefined, inProgress, snapOptionsForTool(tool));
// PDF.js hands the drawing's coordinates over as 32-bit floats.
const near = (a, b) => Math.abs(a - b) < 1e-3;
const isAt = (r, p) => r.snapped && near(r.x, p.x) && near(r.y, p.y);
const at = (r) => `${r.x},${r.y} (${r.type})`;

test('the sheet is read: the grid lines, the dimension and its ticks, the wall', async () => {
  openSheet();
  const geo = await ensurePdfVectorGeometry(1);
  assert.ok(geo && geo.edges.length >= 6, `edges ${geo?.edges.length}`);
});

test('the gate case: every measuring tool takes the grid lines, not the ends of the markup beside them: 400 pt', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  const taps = [[60, 327.45], [460, 327.45]];
  for (const pointer of POINTERS) {
    setSnapPointer(pointer);
    for (const tool of MEASURING) {
      const [a, b] = taps.map((tap) => snapAt(tap, tool));
      for (const [i, r] of [a, b].entries()) {
        assert.ok(isAt(r, { x: GRID_X[i], y: GRID_MID_Y }), `${pointer} ${tool} tap ${i}: ${at(r)}`);
        assert.equal(r.type, 'midpoint');
      }
      assert.equal(Math.hypot(b.x - a.x, b.y - a.y), 400, `${pointer} ${tool}`);
      // A run being drawn: its own earlier vertex 9 pt off does not pull the
      // pick off the grid line either.
      const r = snapAt(taps[0], tool, [{ x: 65, y: 335 }, { x: 120, y: 400 }]);
      assert.ok(isAt(r, { x: 60, y: GRID_MID_Y }), `${pointer} ${tool} with a placed vertex: ${at(r)}`);
    }
  }
});

test('C2: a Length a few pixels off a dimension end takes the end, not its tick\'s midpoint, with every pointer', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  // 0.68 pt from each tick's midpoint, 1.08 pt from the dimension end, 2.1 pt
  // from the tick's other end; the markup ending beside the left end is
  // 1.8 pt off.
  const taps = [[D0.x - 1, D0.y - 0.4], [D1.x + 1, D1.y + 0.4]];
  for (const pointer of POINTERS) {
    setSnapPointer(pointer);
    for (const tool of MEASURING) {
      const [a, b] = taps.map((tap) => snapAt(tap, tool));
      assert.ok(isAt(a, D0), `${pointer} ${tool}: ${at(a)}`);
      assert.ok(isAt(b, D1), `${pointer} ${tool}: ${at(b)}`);
      assert.ok(Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - 200) < 1e-3, `${pointer} ${tool}`);
    }
  }
  // The trap is real on this sheet: the nearest point is the tick's
  // midpoint, which a drawing tool takes with the mouse or a pen.
  for (const pointer of ['mouse', 'pen']) {
    setSnapPointer(pointer);
    const [a, b] = taps.map((tap) => snapAt(tap, 'line'));
    assert.ok(isAt(a, { x: D0.x - T / 2, y: D0.y - T / 2 }), `${pointer} line: ${at(a)}`);
    assert.ok(isAt(b, { x: D1.x + T / 2, y: D1.y + T / 2 }), `${pointer} line: ${at(b)}`);
    assert.ok(Math.hypot(b.x - a.x, b.y - a.y) > 202, pointer);
  }
});

test('continuing or joining a run: the end of a markup the pointer is nearest to', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  for (const pointer of POINTERS) {
    setSnapPointer(pointer);
    for (const tool of [...MEASURING, ...DRAWING_TOOLS]) {
      // 0.7 pt from the run's end, 5.1 pt from the wall line's midpoint.
      const r = snapAt([200.5, 720.5], tool);
      assert.deepEqual([r.x, r.y, r.type], [200, 720, 'endpoint'], `${pointer} ${tool}`);
    }
    // 1.6 pt from the wall's midpoint, 4.3 pt from the run's end: a
    // measuring tool takes the wall, the drawing's point under the pointer.
    for (const tool of MEASURING) {
      const r = snapAt([203.5, 722.5], tool);
      assert.ok(isAt(r, { x: 205, y: 723 }), `${pointer} ${tool}: ${at(r)}`);
    }
  }
});

test('closing an area on its first vertex, on the drawing or free', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  for (const pointer of POINTERS) {
    setSnapPointer(pointer);
    for (const tool of ['measureArea', 'measurePerimeter', 'measurePolylength', 'measureVolume', 'addHole']) {
      // The first vertex on the wall's end: the end, exactly.
      const onWall = snapAt([259, 724], tool, [{ x: WALL.x2, y: WALL.y2 }, { x: 300, y: 760 }, { x: 240, y: 780 }]);
      assert.ok(isAt(onWall, { x: WALL.x2, y: WALL.y2 }), `${pointer} ${tool}: ${at(onWall)}`);
      assert.equal(onWall.type, 'endpoint');
      // A free first vertex, no point of the drawing in reach: closes on it.
      const free = snapAt([231, 701], tool, [{ x: 230, y: 700 }, { x: 300, y: 600 }, { x: 330, y: 700 }]);
      assert.deepEqual([free.x, free.y, free.type], [230, 700, 'endpoint'], `${pointer} ${tool}`);
    }
  }
});

test('drawing tools on this sheet snap as they did: the nearest point, a finger ends first', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  for (const tool of DRAWING_TOOLS) {
    for (const pointer of ['mouse', 'pen']) {
      setSnapPointer(pointer);
      assert.ok(isAt(snapAt([60, 327.45], tool), { x: 60, y: GRID_MID_Y }), `${pointer} ${tool}`);
      assert.ok(isAt(snapAt([203.5, 722.5], tool), { x: 205, y: 723 }), `${pointer} ${tool}`);
    }
    // A finger in a drawing tool ranks ends first among every point, the
    // markups' too, as before.
    setSnapPointer('touch');
    const r = snapAt([60, 327.45], tool);
    assert.deepEqual([r.x, r.y, r.type], [beside.startX, beside.startY, 'endpoint'], `touch ${tool}`);
    const j = snapAt([203.5, 722.5], tool);
    assert.deepEqual([j.x, j.y, j.type], [200, 720, 'endpoint'], `touch ${tool}`);
  }
});
