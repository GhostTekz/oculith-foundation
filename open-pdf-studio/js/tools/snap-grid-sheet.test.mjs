// A finger on a column grid, through the real path: a synthetic sheet (a
// grid of long lines, each its own path, over 10,000 short lines of room
// detail) read by PDF.js into the snap index, then performSnap as the
// tablet calls it. A finger aimed within 20 px of a grid crossing lands on
// the crossing within 0.01 pt, also on a grid drawn dash by dash; and the
// time of the extraction and of a pointer move stays bounded.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const { performSnap, setSnapPointer } = await import('./snap-engine.js');
const { ensurePdfVectorGeometry, clearPdfVectorCache, ensureSnapGeometryNear, extractPageGeometry, hasSnapGeometryAt } = await import('./pdf-snap-extractor.js');
const { PDFDocument, rgb } = await import('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const W = 3370; // A0 landscape, points
const H = 2384;
// The grid lines run on 150 pt or more past the outer crossings, so their
// ends are out of a finger's reach of any crossing at the zooms tested.
const X0 = 250;
const Y0 = 250;
const BAY = 360;
const COLS = 9;
const ROWS = 6;
const gridX = Array.from({ length: COLS }, (_, i) => X0 + i * BAY);
const gridY = Array.from({ length: ROWS }, (_, i) => Y0 + i * BAY);

/**
 * Detail inside each bay, 95 pt clear of the grid lines (beyond a finger's
 * reach of a crossing at half zoom): 12,160 short lines.
 */
function drawDetail(page) {
  let n = 0;
  for (let c = 0; c < COLS - 1; c++) {
    for (let r = 0; r < ROWS - 1; r++) {
      const bx = gridX[c] + 95;
      const by = gridY[r] + 95;
      for (let k = 0; k < 304; k++) {
        const x = bx + (k % 16) * 9.6;
        const y = by + Math.floor(k / 16) * 8;
        page.drawLine({ start: { x, y }, end: { x: x + 6.3, y: y + (k % 3) * 2.2 }, thickness: 0.25, color: rgb(0.4, 0.4, 0.4) });
        n++;
      }
    }
  }
  return n;
}

// PDF y runs up; the editor's page space (and the snap index) runs down.
const pageY = (pdfY) => H - pdfY;

async function makeSheet() {
  const pdf = await PDFDocument.create();
  // Page 1: solid grid lines, one path per line.
  const p1 = pdf.addPage([W, H]);
  const detail = drawDetail(p1);
  for (const x of gridX) p1.drawLine({ start: { x, y: 60 }, end: { x, y: H - 60 }, thickness: 0.7, color: rgb(0, 0, 0) });
  for (const y of gridY) p1.drawLine({ start: { x: 60, y }, end: { x: W - 60, y }, thickness: 0.7, color: rgb(0, 0, 0) });
  // Page 2: the same grid written out dash by dash (each dash its own
  // path), with every crossing in a gap of 8 pt.
  const p2 = pdf.addPage([W, H]);
  drawDetail(p2);
  const dashes = (from, to, cuts) => {
    // Pieces of 30 pt with 6 pt gaps, but a gap of 8 pt centred on each cut.
    const out = [];
    let t = from;
    while (t < to) {
      let end = Math.min(t + 30, to);
      const cut = cuts.find((c) => c - 4 < end && c + 4 > t);
      if (cut != null) {
        if (cut - 4 > t) out.push([t, cut - 4]);
        t = cut + 4;
        continue;
      }
      out.push([t, end]);
      t = end + 6;
    }
    return out;
  };
  for (const x of gridX) for (const [a, b] of dashes(60, H - 60, gridY)) p2.drawLine({ start: { x, y: a }, end: { x, y: b }, thickness: 0.7, color: rgb(0, 0, 0) });
  for (const y of gridY) for (const [a, b] of dashes(60, W - 60, gridX)) p2.drawLine({ start: { x: a, y }, end: { x: b, y }, thickness: 0.7, color: rgb(0, 0, 0) });
  return { bytes: await pdf.save(), detail };
}

function prefs() {
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, snapToPdfContent: true,
    enableGridSnap: false, enableAngleSnap: false, snapToIntersections: true, snapToEndpoints: true,
    snapToMidpoints: true, snapToCenters: true, snapToEdges: false };
}

const sheet = await makeSheet();
const task = pdfjs.getDocument({ data: sheet.bytes.slice(), isEvalSupported: false, verbosity: 0 });
const pdfDoc = await task.promise;
test.after(async () => { clearPdfVectorCache(); state.documents = []; await task.destroy(); });

function openDoc(page, reader = pdfDoc) {
  state.documents = [{ id: 'grid-sheet', filePath: null, pdfDoc: reader, currentPage: page, annotations: [], pageRotations: {}, textEdits: [] }];
  state.activeDocumentIndex = 0;
}

// The test document, with its first operator-list read (the whole-sheet read
// a tap starts) held until release(): on a fast machine the whole read could
// otherwise finish before the read of the surroundings it should not wait for.
function heldWholeRead() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let held = false;
  const bound = (target, key) => {
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  };
  const page = (real) => new Proxy(real, {
    get(target, key) {
      if (key !== 'getOperatorList' || held) return bound(target, key);
      held = true;
      return async (...args) => { await gate; return target.getOperatorList(...args); };
    },
  });
  const reader = new Proxy(pdfDoc, {
    get(target, key) {
      if (key !== 'getPage') return bound(target, key);
      return async (pageNum) => page(await target.getPage(pageNum));
    },
  });
  return { reader, release };
}

const percentile = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];

for (const [page, what] of [[1, 'solid grid lines'], [2, 'a grid drawn dash by dash']]) {
  test(`a finger within 20 px of a crossing lands on it within 0.01 pt (${what})`, async () => {
    prefs();
    openDoc(page);
    const t0 = performance.now();
    const geo = await ensurePdfVectorGeometry(page);
    const extractMs = performance.now() - t0;
    assert.ok(geo && geo.edges.length >= sheet.detail, `edges ${geo?.edges.length}`);
    setSnapPointer('touch');
    const times = [];
    let worst = 0;
    let hits = 0;
    // Two zooms: the whole sheet (0.5) and zoomed in (2). 20 CSS px is
    // 20/scale page points.
    for (const scale of [0.5, 1, 2]) {
      for (const gx of gridX) {
        for (const gy of gridY) {
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * 2 * Math.PI + 0.3;
            const dist = (k % 2 ? 20 : 12) / scale;
            const cx = gx + dist * Math.cos(a);
            const cy = pageY(gy) + dist * Math.sin(a);
            const s0 = performance.now();
            const r = performSnap(cx, cy, [], page, scale, null, null);
            times.push(performance.now() - s0);
            assert.equal(r.snapped, true, `no snap at ${gx},${gy} scale ${scale}`);
            const err = Math.hypot(r.x - gx, r.y - pageY(gy));
            worst = Math.max(worst, err);
            assert.ok(err <= 0.01, `crossing ${gx},${pageY(gy)} scale ${scale}: landed ${r.x},${r.y} (${r.type}) ${err} pt off`);
            hits++;
          }
        }
      }
    }
    setSnapPointer('mouse');
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(`[grid-sheet ${what}] ${geo.edges.length} edges, ${geo.points.length} points; extraction ${extractMs.toFixed(0)} ms; `
      + `${hits} finger placements, worst ${worst.toExponential(2)} pt; per move mean ${mean.toFixed(3)} ms, `
      + `p95 ${percentile(times, 0.95).toFixed(3)} ms, max ${Math.max(...times).toFixed(3)} ms`);
    assert.ok(percentile(times, 0.95) < 4, 'a pointer move stays well inside a frame');
  });
}

const DETAIL_P95_MS = 8;

test('in the dense detail, a pointer move stays bounded', async () => {
  prefs();
  openDoc(1);
  await ensurePdfVectorGeometry(1);
  setSnapPointer('touch');
  // The same moves up to five times, until a round is inside the limit:
  // another job on a shared machine can slow one round, while slow code is
  // slow in every round.
  let p95 = Infinity;
  for (let round = 1; round <= 5 && p95 >= DETAIL_P95_MS; round++) {
    const times = [];
    for (let i = 0; i < 2000; i++) {
      const x = gridX[0] + 95 + (i * 7.31) % (BAY * (COLS - 1));
      const y = pageY(gridY[0] + 95 + (i * 3.17) % (BAY * (ROWS - 1)));
      const s0 = performance.now();
      performSnap(x, y, [], 1, 0.25, null, null); // zoomed out: the widest reach
      times.push(performance.now() - s0);
    }
    p95 = percentile(times, 0.95);
    console.log(`[grid-sheet detail] round ${round}, per move at scale 0.25: mean ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(3)} ms, `
      + `p95 ${p95.toFixed(3)} ms, max ${Math.max(...times).toFixed(3)} ms`);
  }
  setSnapPointer('mouse');
  assert.ok(p95 < DETAIL_P95_MS, `p95 ${p95} ms`);
});

test('a tap right after the sheet is shown waits for the geometry around it, then lands on the crossing', { timeout: 60000 }, async () => {
  prefs();
  for (const [page, budgetMs] of [[1, 0], [2, 0], [1, 10000]]) {
    clearPdfVectorCache();
    const held = budgetMs === 0 ? heldWholeRead() : null;
    openDoc(page, held?.reader);
    setSnapPointer('touch');
    const scale = 1;
    const gx = gridX[3];
    const gy = pageY(gridY[2]);
    const cx = gx + 14 / scale;
    const cy = gy - 14 / scale;
    const r = 24 / scale;
    // Nothing read yet: the tap would land where the finger is.
    assert.equal(hasSnapGeometryAt(page, cx, cy, 2 * r), false);
    assert.equal(performSnap(cx, cy, [], page, scale, null, null).snapped, false);
    const t0 = performance.now();
    let how;
    try {
      how = await ensureSnapGeometryNear(page, cx, cy, 4 * r, { budgetMs });
    } finally {
      held?.release();
    }
    const waitMs = performance.now() - t0;
    assert.ok(how === 'region' || how === 'page', how);
    if (budgetMs === 0) assert.equal(how, 'region', 'the surroundings come first when the whole read may not wait');
    assert.equal(hasSnapGeometryAt(page, cx, cy, 2 * r), true);
    const hit = performSnap(cx, cy, [], page, scale, null, null);
    setSnapPointer('mouse');
    assert.ok(hit.snapped && Math.hypot(hit.x - gx, hit.y - gy) <= 0.01, `page ${page}: ${JSON.stringify(hit)}`);
    console.log(`[grid-sheet first tap] page ${page}, budget ${budgetMs} ms: ${how} geometry in ${waitMs.toFixed(0)} ms, landed ${Math.hypot(hit.x - gx, hit.y - gy).toExponential(2)} pt off`);
    // The whole sheet's geometry still arrives and takes over.
    await ensurePdfVectorGeometry(page);
    assert.equal(hasSnapGeometryAt(page, 0, 0, 1), true);
  }
});

test('reading only the region around a point keeps the geometry that reaches it', async () => {
  openDoc(1);
  const gx = gridX[3];
  const gy = pageY(gridY[2]);
  const box = { minX: gx - 96, minY: gy - 96, maxX: gx + 96, maxY: gy + 96 };
  const t0 = performance.now();
  const part = await extractPageGeometry(1, { region: box });
  const ms = performance.now() - t0;
  const meets = (e) => !(Math.max(e.x1, e.x2) < box.minX || Math.min(e.x1, e.x2) > box.maxX || Math.max(e.y1, e.y2) < box.minY || Math.min(e.y1, e.y2) > box.maxY);
  assert.ok(part.edges.length > 0 && part.edges.length < 200, `${part.edges.length} edges`);
  assert.ok(part.edges.every(meets));
  // Both grid lines through the crossing are in it, whole.
  assert.ok(part.edges.some((e) => e.x1 === gx && e.x2 === gx));
  assert.ok(part.edges.some((e) => e.y1 === gy && e.y2 === gy));
  console.log(`[grid-sheet region read] ${part.edges.length} edges, ${part.points.length} points in ${ms.toFixed(0)} ms`);
});
