// Calibrate on a sheet that already carries markups, through the real path: a
// sheet with two grid lines 400 pt apart read by PDF.js into the snap index,
// a length markup drawn earlier whose ends sit 0.2 pt and 0.5 pt off those
// lines, and performSnap as a pick calls it. Calibrate (and the scale check)
// takes the grid lines' own points, so the picked length is the drawing's
// 400 pt and not the markup's 399.657 pt (a scale 0.085 % off). Every other
// tool but the measuring ones snaps on this sheet exactly as before.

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
const { AIM_AT_ENDS, CALIBRATION_PICK, snapOptionsForTool } = await import('./snap-aim.js');
const { PDFDocument, rgb } = await import('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const W = 612;
const H = 792;
// PDF y runs up; the editor's page space (and the snap index) runs down.
const pageY = (pdfY) => H - pdfY;
// Two vertical grid lines, page space y 129.85 to 529.85: midpoints at y 329.85.
const GRID_X = [60, 460];
const TOP = 129.85;
const BOTTOM = 529.85;

async function makeSheet() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([W, H]);
  for (const x of GRID_X) {
    page.drawLine({ start: { x, y: pageY(TOP) }, end: { x, y: pageY(BOTTOM) }, thickness: 0.7, color: rgb(0, 0, 0) });
  }
  return pdf.save();
}

const bytes = await makeSheet();
const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
const pdfDoc = await task.promise;
test.after(async () => { clearPdfVectorCache(); state.documents = []; setSnapPointer('mouse'); await task.destroy(); });

// The "Length by a drag" drawn before the calibration.
const markup = { id: 'len1', type: 'measureDistance', page: 1, startX: 59.799, startY: 317.493, endX: 459.456, endY: 317.493 };

function openSheet() {
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, enableObjectSnap: true, snapToPdfContent: true,
    snapToMarkup: true, enableGridSnap: false, enableAngleSnap: false, snapToIntersections: true,
    snapToEndpoints: true, snapToMidpoints: true, snapToCenters: true, snapToEdges: false, objectSnapRadius: 12 };
  state.documents = [{ id: 'calibration-sheet', filePath: null, pdfDoc, currentPage: 1, annotations: [markup],
    pageRotations: {}, textEdits: [] }];
  state.activeDocumentIndex = 0;
}

// The pen taps on the two grid lines, 2.4 pt from their midpoints and about
// 10 pt from the markup's ends.
const TAPS = [[60, 327.45], [460, 327.45]];
const snapAt = ([x, y], options) => performSnap(x, y, [markup], 1, 1, undefined, undefined, options);

test('Calibrate takes the grid lines\' points, not the ends of a markup beside them: exactly 400 pt', async () => {
  openSheet();
  const geo = await ensurePdfVectorGeometry(1);
  assert.ok(geo && geo.edges.length >= 2, `edges ${geo?.edges.length}`);
  for (const pointer of ['pen', 'mouse', 'touch']) {
    setSnapPointer(pointer);
    const [a, b] = TAPS.map((tap) => snapAt(tap, CALIBRATION_PICK));
    for (const [i, r] of [a, b].entries()) {
      assert.equal(r.snapped, true, `${pointer} tap ${i}`);
      assert.equal(r.x, GRID_X[i], `${pointer} tap ${i}: on the grid line, got ${r.x},${r.y} (${r.type})`);
      assert.ok(Math.abs(r.y - 329.85) < 1e-3, `${pointer} tap ${i}: the grid line's midpoint, got ${r.y}`);
    }
    assert.equal(b.y, a.y, pointer);
    assert.equal(Math.hypot(b.x - a.x, b.y - a.y), 400, pointer);
  }
});

test('Calibrate still snaps to a markup end when the drawing has no point in reach', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  setSnapPointer('pen');
  // 30 pt left of the grid line, 4 pt off a markup-only spot: a second length
  // ending in open space.
  const lonely = { ...markup, id: 'len2', startX: 20, startY: 600, endX: 30, endY: 600 };
  const r = performSnap(21, 603, [lonely], 1, 1, undefined, undefined, CALIBRATION_PICK);
  assert.deepEqual(r, { x: 20, y: 600, type: 'endpoint', snapped: true });
});

test('every other tool on the same sheet: the snap is the one it was, and a measuring tool takes the grid line', async () => {
  openSheet();
  await ensurePdfVectorGeometry(1);
  // The values main gave before calibration picks took the drawing first,
  // but for the measuring tools (aim): they no longer take a markup's end
  // over the nearer point of the drawing (snap-measuring-drawing.test.mjs),
  // so they too measure the grid lines here.
  const expected = {
    // The mouse and the pen without options: the nearest point, the grid line's midpoint.
    mouse: { undefined: 'grid', aim: 'grid' },
    pen: { undefined: 'grid', aim: 'grid' },
    // A finger in a drawing tool: ends first, so the markup's end.
    touch: { undefined: 'markup', aim: 'grid' },
  };
  for (const pointer of ['mouse', 'pen', 'touch']) {
    setSnapPointer(pointer);
    for (const [key, options] of [['undefined', undefined], ['aim', AIM_AT_ENDS], ['aim', snapOptionsForTool('measureDistance')]]) {
      for (const [i, tap] of TAPS.entries()) {
        const r = snapAt(tap, options);
        assert.equal(r.snapped, true);
        if (expected[pointer][key] === 'grid') {
          assert.equal(r.x, GRID_X[i], `${pointer} ${key} tap ${i}: ${r.x},${r.y} (${r.type})`);
          assert.ok(Math.abs(r.y - 329.85) < 1e-3, `${pointer} ${key} tap ${i}: ${r.y}`);
          assert.equal(r.type, 'midpoint');
        } else {
          const end = i === 0 ? [markup.startX, markup.startY] : [markup.endX, markup.endY];
          assert.deepEqual([r.x, r.y, r.type], [...end, 'endpoint'], `${pointer} ${key} tap ${i}`);
        }
      }
    }
  }
});
