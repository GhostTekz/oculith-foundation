// The snap point does not depend on the order the candidates arrive in.
//
// Candidates come out of an R-tree in the tree's order. That order is not
// the same for an index loaded at once and one loaded in slices of 8,000
// (pdf-snap-geometry.js INDEX_LOAD_CHUNK), nor for the index of a region and
// of the whole page. The chooser used to keep the first of two candidates
// with the same tier and score, so two endpoints equally far from the
// pointer could swap when the index under the pointer changed. These tests
// first show that with the chooser as it was (fixtures/snap-intersections-
// v53.mjs holds it unchanged), then that the present chooser gives one
// answer, and that nothing changes where there is no tie.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { pdfSnapIndex, pdfSnapIndexInSlices, searchPdfSnapIndex, extractPageGeometry } = await import('./pdf-snap-extractor.js');
const { PackedGeometryBuilder, indexPackedGeometry, INDEX_LOAD_CHUNK, POINT_ENDPOINT, POINT_MIDPOINT } = await import('./pdf-snap-geometry.js');
const now = await import('./snap-intersections.js');
const before = await import('./fixtures/snap-intersections-v53.mjs');
const { state } = await import('../core/state.js');

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(list, rnd) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// `n` points on even whole coordinates of an 800 x 600 sheet, in no spatial
// order, and n short edges. A pointer on an odd x between two points is at
// exactly the same distance from both. One point in sixteen lies on the
// spot of another (a shared vertex), so multiplicity counts.
function sheet(n, seed) {
  const rnd = rng(seed);
  const points = [];
  const edges = [];
  const taken = new Set();
  while (points.length < n) {
    const again = points.length > 0 && points.length % 16 === 0;
    const src = again ? points[Math.floor(rnd() * points.length)] : null;
    const x = src ? src.x : Math.floor(rnd() * 400) * 2;
    const y = src ? src.y : Math.floor(rnd() * 300) * 2;
    if (!src && taken.has(`${x},${y}`)) continue;
    taken.add(`${x},${y}`);
    const id = points.length;
    points.push({ id, x, y, type: id % 5 === 0 ? 'midpoint' : 'endpoint', annotation: null });
    // Every 500th edge runs across the sheet.
    edges.push(id % 500 === 0
      ? { id, x1: 0, y1: y, x2: 800, y2: (y * 7) % 600 }
      : { id, x1: x, y1: y, x2: x + (id % 9), y2: y + (id % 4) });
  }
  return { points, edges };
}

async function packedIndex({ points, edges }) {
  const b = new PackedGeometryBuilder();
  for (const p of points) b.addPoint(p.x, p.y, p.type === 'midpoint' ? POINT_MIDPOINT : POINT_ENDPOINT);
  for (const e of edges) b.addEdge(e.x1, e.y1, e.x2, e.y2, -1);
  return indexPackedGeometry(b.finish());
}

const pointKey = (p) => `${p.x},${p.y},${p.type}`;
const edgeKey = (e) => `${e.x1},${e.y1},${e.x2},${e.y2}`;
const sortedKeys = (list, key) => list.map(key).sort();
// The direct scan: every item whose box meets the query square, edges included.
function scan({ points, edges }, x, y, r) {
  const box = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
  return {
    points: points.filter((p) => p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY),
    edges: edges.filter((e) => Math.max(e.x1, e.x2) >= box.minX && Math.min(e.x1, e.x2) <= box.maxX
      && Math.max(e.y1, e.y2) >= box.minY && Math.min(e.y1, e.y2) <= box.maxY),
  };
}

const SIZES = [INDEX_LOAD_CHUNK - 1, INDEX_LOAD_CHUNK, INDEX_LOAD_CHUNK + 1, 2 * INDEX_LOAD_CHUNK + 1];

test('the slice size these tests stand on is 8,000', () => {
  assert.equal(INDEX_LOAD_CHUNK, 8000);
  assert.deepEqual(SIZES, [7999, 8000, 8001, 16001]);
});

for (const n of SIZES) {
  test(`${n} items: one load, slices and the packed index each return the direct scan's items, each as often`, async () => {
    const data = sheet(n, n);
    const whole = pdfSnapIndex(data.points, data.edges);
    const sliced = await pdfSnapIndexInSlices(data.points, data.edges);
    const packed = await packedIndex(data);
    const rnd = rng(n + 1);
    const queries = [[0, 0, 0], [800, 600, 0], [400, 300, 0], [0, 0, 1], [799, 599, 1], [401, 300, 1], [401, 301, 2], [400, 300, 40], [400, 300, 2000]];
    // A point of the sheet with radius 0, and with the point on the edge of the square.
    for (let k = 0; k < 40; k++) {
      const p = data.points[Math.floor(rnd() * n)];
      queries.push([p.x, p.y, 0], [p.x + 3, p.y, 3], [p.x, p.y - 5, 5], [p.x + 1, p.y, 3]);
    }
    for (let k = 0; k < 60; k++) queries.push([rnd() * 800, rnd() * 600, rnd() * 12]);
    let hits = 0;
    let repeated = 0;
    for (const [x, y, r] of queries) {
      const want = scan(data, x, y, r);
      const wantPoints = sortedKeys(want.points, pointKey);
      const wantEdges = sortedKeys(want.edges, edgeKey);
      hits += wantPoints.length;
      repeated += wantPoints.length - new Set(wantPoints).size;
      for (const [name, index] of [['one load', whole], ['slices', sliced], ['packed', packed]]) {
        const got = searchPdfSnapIndex(index, x, y, r);
        assert.deepEqual(sortedKeys(got.points, pointKey), wantPoints, `${name}: points at ${x},${y} r ${r}`);
        assert.deepEqual(sortedKeys(got.edges, edgeKey), wantEdges, `${name}: edges at ${x},${y} r ${r}`);
      }
      // The object indexes return the very objects, each once.
      for (const index of [whole, sliced]) {
        const got = searchPdfSnapIndex(index, x, y, r);
        assert.deepEqual(got.points.map((p) => p.id).sort((a, b) => a - b), want.points.map((p) => p.id).sort((a, b) => a - b));
        assert.deepEqual(got.edges.map((e) => e.id).sort((a, b) => a - b), want.edges.map((e) => e.id).sort((a, b) => a - b));
      }
    }
    assert.ok(hits > n, `the queries found points (${hits})`);
    assert.ok(repeated > 0, 'some points share a spot');
  });
}

// Pointers at exactly the same distance from two or more points of the sheet.
function tiedQueries(data) {
  const at = new Set(data.points.map((p) => `${p.x},${p.y}`));
  const out = [];
  for (let x = 1; x < 800; x += 2) {
    for (let y = 0; y < 600; y += 2) {
      // Left and right neighbours at distance 1, nothing on the spot (odd x).
      if (at.has(`${x - 1},${y}`) && at.has(`${x + 1},${y}`)) out.push([x, y]);
    }
  }
  return out;
}
const RADIUS = 3;
const samePick = (a, b) => Object.is(a.x, b.x) && Object.is(a.y, b.y) && a.type === b.type && a.snapped === b.snapped;

for (const n of SIZES) {
  const slicedBuild = n > INDEX_LOAD_CHUNK;
  test(`${n} points, a pointer equally far from two: ${slicedBuild ? 'the old chooser changed its answer with the index, the present one does not' : 'one slice, one order'}`, async () => {
    const data = sheet(n, n);
    const whole = pdfSnapIndex(data.points, data.edges);
    const sliced = await pdfSnapIndexInSlices(data.points, data.edges);
    const queries = tiedQueries(data);
    assert.ok(queries.length > 50, `tied pointers: ${queries.length}`);
    let otherOrder = 0;
    let oldFlips = 0;
    for (const [x, y] of queries) {
      const a = searchPdfSnapIndex(whole, x, y, RADIUS).points;
      const b = searchPdfSnapIndex(sliced, x, y, RADIUS).points;
      assert.deepEqual(a.map((p) => p.id).sort((p, q) => p - q), b.map((p) => p.id).sort((p, q) => p - q));
      if (a.some((p, i) => p !== b[i])) otherOrder++;
      for (const pointer of ['mouse', 'pen', 'touch']) {
        if (!samePick(before.pickSnapCandidate(x, y, a, RADIUS, pointer), before.pickSnapCandidate(x, y, b, RADIUS, pointer))) oldFlips++;
        const pa = now.pickSnapCandidate(x, y, a, RADIUS, pointer);
        const pb = now.pickSnapCandidate(x, y, b, RADIUS, pointer);
        assert.ok(pa.snapped);
        assert.ok(samePick(pa, pb), `(${x}, ${y}) ${pointer}: ${JSON.stringify(pa)} from one load, ${JSON.stringify(pb)} from slices`);
      }
    }
    if (slicedBuild) {
      // The defect, through the chooser as it was: the same sheet, the same
      // pointer, another point.
      assert.ok(otherOrder > 0, 'slices return candidates in another order');
      assert.ok(oldFlips > 0, 'the old chooser followed that order');
    } else {
      assert.equal(otherOrder, 0);
      assert.equal(oldFlips, 0);
    }
  });
}

// The tie rule, said apart from the code: among the candidates of the best
// tier at the least score, the lowest x, then the lowest y, then the kind in
// this order.
const KIND_ORDER = ['endpoint', 'corner', 'intersection', 'center', 'quadrant', 'midpoint', 'apparent'];
const TOUCH_TIER = { endpoint: 0, corner: 0, intersection: 0, apparent: 1, center: 1, quadrant: 1, midpoint: 2 };
function expectedPick(px, py, candidates, radius, pointer) {
  const touch = pointer === 'touch';
  const rows = [];
  for (const c of candidates) {
    const d = Math.hypot(px - c.x, py - c.y);
    if (!(d <= radius)) continue;
    const kind = c.type === 'intersection' && c.apparent ? 'apparent' : c.type;
    rows.push({ c, kind, tier: touch ? TOUCH_TIER[kind] : 0, score: !touch && kind === 'apparent' ? d * 1.25 : d });
  }
  rows.sort((p, q) => p.tier - q.tier || p.score - q.score || p.c.x - q.c.x || p.c.y - q.c.y || KIND_ORDER.indexOf(p.kind) - KIND_ORDER.indexOf(q.kind));
  return rows[0];
}

test('a tie gives one documented winner in any order of the candidates: lowest x, then lowest y, then the kind', () => {
  const rnd = rng(77);
  const kinds = ['endpoint', 'corner', 'intersection', 'center', 'quadrant', 'midpoint'];
  let ties = 0;
  for (let round = 0; round < 400; round++) {
    // Points on a ring of whole offsets around a whole pointer (3-4-5
    // triangles: all exactly 5 away), a few elsewhere, some sharing a spot.
    const px = Math.floor(rnd() * 100);
    const py = Math.floor(rnd() * 100);
    const ring = [[3, 4], [4, 3], [-3, 4], [4, -3], [-4, 3], [3, -4], [-3, -4], [-4, -3], [5, 0], [0, 5], [-5, 0], [0, -5]];
    const candidates = [];
    const count = 2 + Math.floor(rnd() * 8);
    for (let k = 0; k < count; k++) {
      const [dx, dy] = ring[Math.floor(rnd() * ring.length)];
      const type = kinds[Math.floor(rnd() * kinds.length)];
      const c = { x: px + dx, y: py + dy, type };
      if (type === 'intersection' && rnd() < 0.4) c.apparent = true;
      candidates.push(c);
    }
    if (rnd() < 0.5) candidates.push({ x: px + 6 + rnd(), y: py + rnd(), type: 'endpoint' });
    for (const pointer of ['mouse', 'pen', 'touch']) {
      const want = expectedPick(px, py, candidates, 8, pointer);
      const first = now.pickSnapCandidate(px, py, candidates, 8, pointer);
      assert.equal(first.snapped, true);
      // The chosen point's spot. Its type may be that of a stored vertex on
      // the same spot (a vertex wins over a crossing computed there).
      assert.equal(first.x, want.c.x, `x of ${JSON.stringify(first)} for ${JSON.stringify(candidates)}`);
      assert.equal(first.y, want.c.y, `y of ${JSON.stringify(first)} for ${JSON.stringify(candidates)}`);
      const stored = candidates.filter((c) => c.x === want.c.x && c.y === want.c.y && (c.type === 'endpoint' || c.type === 'corner'));
      const wantType = want.c.type === 'endpoint' || want.c.type === 'corner' || !stored.length
        ? want.c.type
        : (stored.some((c) => c.type === 'endpoint') ? 'endpoint' : 'corner');
      assert.equal(first.type, wantType, `type of ${JSON.stringify(first)} for ${JSON.stringify(candidates)}`);
      for (let s = 0; s < 6; s++) {
        const again = now.pickSnapCandidate(px, py, shuffled(candidates, rnd), 8, pointer);
        assert.deepEqual(again, first, `${pointer}: ${JSON.stringify(candidates)}`);
      }
      ties++;
    }
  }
  assert.equal(ties, 1200);
  // The plainest case: two endpoints one unit either side of the pointer.
  const left = { x: 9, y: 20, type: 'endpoint' };
  const right = { x: 11, y: 20, type: 'endpoint' };
  assert.deepEqual(now.pickSnapCandidate(10, 20, [left, right], 3), { x: 9, y: 20, type: 'endpoint', snapped: true });
  assert.deepEqual(now.pickSnapCandidate(10, 20, [right, left], 3), { x: 9, y: 20, type: 'endpoint', snapped: true });
  // As it was: whichever came first.
  assert.equal(before.pickSnapCandidate(10, 20, [left, right], 3).x, 9);
  assert.equal(before.pickSnapCandidate(10, 20, [right, left], 3).x, 11);
});

test('a finger: the ends of a broken line keep their lower place, in any order', () => {
  // Two pieces of a broken line end at (8, 0) and (12, 0); a real endpoint
  // lies as far from the finger on the other side.
  const ends = [{ x: 8, y: 0, type: 'endpoint' }, { x: 12, y: 0, type: 'endpoint' }];
  const real = { x: 10, y: 2, type: 'endpoint' };
  const rnd = rng(5);
  for (let s = 0; s < 12; s++) {
    const got = now.pickSnapCandidate(10, 0, shuffled([...ends, real], rnd), 6, 'touch', ends);
    assert.deepEqual(got, { x: 10, y: 2, type: 'endpoint', snapped: true });
    const only = now.pickSnapCandidate(10, 0, shuffled(ends, rnd), 6, 'touch', ends);
    assert.deepEqual(only, { x: 8, y: 0, type: 'endpoint', snapped: true });
  }
});

test('where no two candidates tie, 60,000 random picks are the old chooser\'s to the last bit', () => {
  const rnd = rng(2026);
  const kinds = ['endpoint', 'endpoint', 'corner', 'intersection', 'intersection', 'center', 'quadrant', 'midpoint', 'nearest'];
  let compared = 0;
  let snapped = 0;
  let tied = 0;
  for (let round = 0; round < 20000; round++) {
    const px = rnd() * 1000;
    const py = rnd() * 1000;
    const radius = 2 + rnd() * 10;
    const candidates = [];
    const count = Math.floor(rnd() * 12);
    for (let k = 0; k < count; k++) {
      const type = kinds[Math.floor(rnd() * kinds.length)];
      const c = { x: px + (rnd() - 0.5) * 3 * radius, y: py + (rnd() - 0.5) * 3 * radius, type };
      if (type === 'intersection' && rnd() < 0.4) c.apparent = true;
      candidates.push(c);
      // Now and then a vertex within COINCIDENT_PT of a crossing.
      if (type === 'intersection' && rnd() < 0.3) candidates.push({ x: c.x + (rnd() - 0.5) * 1e-3, y: c.y + (rnd() - 0.5) * 1e-3, type: rnd() < 0.5 ? 'endpoint' : 'corner' });
    }
    if (rnd() < 0.1) candidates.push(null, { x: NaN, y: 1, type: 'endpoint' });
    const breaks = candidates.filter((c) => c && c.type === 'endpoint' && rnd() < 0.3).map((c) => ({ x: c.x, y: c.y }));
    // An exact tie between two distinct spots is left out; there is none in
    // these inputs, and the count below says so.
    const scores = candidates.filter((c) => c && Number.isFinite(c.x)).map((c) => Math.hypot(px - c.x, py - c.y));
    if (new Set(scores).size !== scores.length) { tied++; continue; }
    for (const pointer of ['mouse', 'pen', 'touch']) {
      const want = before.pickSnapCandidate(px, py, candidates, radius, pointer, breaks);
      const got = now.pickSnapCandidate(px, py, candidates, radius, pointer, breaks);
      assert.deepEqual(got, want);
      assert.ok(Object.is(got.x, want.x) && Object.is(got.y, want.y));
      compared++;
      if (got.snapped) snapped++;
    }
  }
  assert.equal(tied, 0);
  assert.equal(compared, 60000);
  assert.ok(snapped > 30000, `snapped ${snapped}`);
});

// ── A region's index, then the whole page's ─────────────────────────────

// A sheet of 5,400 short lines on whole coordinates, drawn in no spatial
// order: line k of a row runs from x = 6k to 6k + 4, so a pointer at 6k + 5
// is one unit from the end of one line and the start of the next.
async function lineSheet() {
  const { PDFDocument, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([800, 600]);
  const lines = [];
  for (let row = 0; row < 45; row++) for (let k = 0; k < 120; k++) lines.push([6 * k + 10, 12 * row + 30]);
  for (const [x, y] of shuffled(lines, rng(31))) {
    page.drawLine({ start: { x, y }, end: { x: x + 4, y }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  return (await pdf.save()).slice();
}

test('the pointer keeps its snap point when the whole page\'s index replaces the region\'s', async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: await lineSheet(), isEvalSupported: false, verbosity: 0 });
  const pdfDoc = await task.promise;
  try {
    state.documents = [{ id: 'tie-region', filePath: null, pdfDoc, currentPage: 1, annotations: [], pageRotations: {}, textEdits: [] }];
    state.activeDocumentIndex = 0;
    const doc = state.documents[0];
    const whole = await extractPageGeometry(1, { document: doc, withoutAnnotations: true });
    assert.ok(whole.points.length > 2 * INDEX_LOAD_CHUNK, `the page's index is loaded in slices (${whole.points.length} points)`);
    let tiedPointers = 0;
    let otherOrder = 0;
    let oldFlips = 0;
    for (const [cx, cy] of [[200, 300], [403, 150], [90, 480], [650, 90]]) {
      // What a waiting tap reads (ensureSnapGeometryNear): the geometry in a
      // square around it, indexed by itself.
      const box = { minX: cx - 60, minY: cy - 60, maxX: cx + 60, maxY: cy + 60 };
      const part = await extractPageGeometry(1, { document: doc, withoutAnnotations: true, region: box });
      assert.ok(part.points.length > 100 && part.points.length < INDEX_LOAD_CHUNK);
      for (const p of whole.points) {
        if (p.type !== 'endpoint') continue;
        // One unit right of a line's end: the next line starts one unit on.
        const x = p.x + 1;
        const y = p.y;
        if (x - RADIUS < box.minX || x + RADIUS > box.maxX || y - RADIUS < box.minY || y + RADIUS > box.maxY) continue;
        const a = searchPdfSnapIndex(part.index, x, y, RADIUS).points;
        const b = searchPdfSnapIndex(whole.index, x, y, RADIUS).points;
        assert.deepEqual(sortedKeys(a, pointKey), sortedKeys(b, pointKey), `candidates at ${x},${y}`);
        const nearest = a.map((c) => Math.hypot(c.x - x, c.y - y)).sort((p1, p2) => p1 - p2);
        if (!(nearest.length > 1 && nearest[0] === nearest[1])) continue;
        tiedPointers++;
        if (a.some((c, i) => pointKey(c) !== pointKey(b[i]))) otherOrder++;
        for (const pointer of ['mouse', 'touch']) {
          if (!samePick(before.pickSnapCandidate(x, y, a, RADIUS, pointer), before.pickSnapCandidate(x, y, b, RADIUS, pointer))) oldFlips++;
          const pa = now.pickSnapCandidate(x, y, a, RADIUS, pointer);
          const pb = now.pickSnapCandidate(x, y, b, RADIUS, pointer);
          assert.ok(samePick(pa, pb), `(${x}, ${y}) ${pointer}: region ${JSON.stringify(pa)}, page ${JSON.stringify(pb)}`);
          // The documented winner: the point with the lower x.
          assert.equal(pa.x, x - 1);
          assert.equal(pa.type, 'endpoint');
        }
      }
    }
    assert.ok(tiedPointers > 200, `tied pointers: ${tiedPointers}`);
    assert.ok(otherOrder > 0, 'the region and the page return candidates in another order');
    assert.ok(oldFlips > 0, 'the old chooser changed its point when the page arrived');
  } finally {
    state.documents = [];
    await task.destroy();
  }
});

// ── Crossings: more segments in reach than the cap ──────────────────────

// The nearest true crossing (on both segments) within `radius`, by Cramer's
// rule over every pair: no cap, no ordering.
function nearestCrossingOfAll(px, py, segs, radius) {
  let best = null;
  const minSin = Math.sin((now.MIN_CROSSING_ANGLE_DEG * Math.PI) / 180);
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i];
      const b = segs[j];
      const rx = a.x2 - a.x1, ry = a.y2 - a.y1, sx = b.x2 - b.x1, sy = b.y2 - b.y1;
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < minSin * Math.hypot(rx, ry) * Math.hypot(sx, sy)) continue;
      const t = ((b.x1 - a.x1) * sy - (b.y1 - a.y1) * sx) / den;
      const u = ((b.x1 - a.x1) * ry - (b.y1 - a.y1) * rx) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const x = a.x1 + t * rx, y = a.y1 + t * ry;
      const d = Math.hypot(x - px, y - py);
      if (d <= radius && (!best || d < best.d)) best = { x, y, d };
    }
  }
  return best;
}
const inReach = (px, py, segs, reach) => segs.filter((s) => now.distanceToSegment(px, py, s.x1, s.y1, s.x2, s.y2) <= reach).length;
const nearestReal = (list) => list.filter((c) => !c.apparent).reduce((m, c) => (Math.hypot(c.x, c.y) < m.d ? { ...c, d: Math.hypot(c.x, c.y) } : m), { d: Infinity });
// Declared: the capped search and the search of all pairs agree on the
// nearest crossing's distance within 1e-9 page points (both compute the
// same crossing; they differ by rounding only).
const CROSSING_TOL_PT = 1e-9;

test('dense line work, 60 to 420 segments in reach: the nearest crossing is the exhaustive search\'s', () => {
  const radius = 12;
  let scenes = 0;
  let overCap = 0;
  let most = 0;
  for (const n of [150, 200, 400, 1000]) {
    const rnd = rng(n);
    for (let k = 0; k < 60; k++) {
      const segs = [];
      for (let i = 0; i < n; i++) {
        const cx = (rnd() - 0.5) * 4 * radius, cy = (rnd() - 0.5) * 4 * radius, a = rnd() * Math.PI, half = radius * (0.2 + rnd() * 1.5);
        segs.push({ x1: cx - Math.cos(a) * half, y1: cy - Math.sin(a) * half, x2: cx + Math.cos(a) * half, y2: cy + Math.sin(a) * half });
      }
      const reach = inReach(0, 0, segs, radius);
      most = Math.max(most, reach);
      if (reach > now.INTERSECTION_SEGMENT_CAP) overCap++;
      const want = nearestCrossingOfAll(0, 0, segs, radius);
      assert.ok(want, 'a dense scene has a crossing in reach');
      const got = nearestReal(now.crossingCandidates(0, 0, segs, radius));
      assert.ok(Math.abs(got.d - want.d) <= CROSSING_TOL_PT, `n ${n} scene ${k}: ${got.d} vs ${want.d}`);
      assert.ok(Math.hypot(got.x - want.x, got.y - want.y) <= CROSSING_TOL_PT);
      // The failing control: a crossing a hair past the tolerance is not accepted.
      assert.equal(Math.abs(got.d + 2 * CROSSING_TOL_PT - want.d) <= CROSSING_TOL_PT, false);
      scenes++;
    }
  }
  assert.equal(scenes, 240);
  assert.ok(overCap >= 200, `scenes above the cap: ${overCap}`);
  assert.ok(most > 400, `most segments in reach: ${most}`);
});

// The limit of the cap, measured rather than assumed. A crossing at distance
// c from the pointer has both its lines within c, so it is missed only when
// 48 or more other segments pass nearer than its farther line and none of
// their pairs fills the answer first: here 60 short strokes that cross
// nothing, ringed around the pointer, inside two long lines that cross
// 9.4 pt away. Random dense line work above the cap (the test above, and
// 1,800 scenes of 17 to 418 segments in reach when this was measured)
// missed the nearest crossing in no scene. Testing every pair instead cost
// 9 ms a pointer move at 400 segments in reach and 46 to 135 ms at 1,000,
// against 0.1 to 0.3 ms with the cap; a cap of 96 or 192 still misses this
// case with more strokes. So the cap stays, and this is what it costs.
function ringedCrossing(strokes) {
  const radius = 12;
  const segs = [];
  for (let i = 0; i < strokes; i++) {
    const a = (i / strokes) * Math.PI * 2;
    const b = a + 0.9;
    const x = Math.cos(a) * 1.8, y = Math.sin(a) * 1.8;
    segs.push({ x1: x, y1: y, x2: x + Math.cos(b) * 0.54, y2: y + Math.sin(b) * 0.54 });
  }
  segs.push({ x1: -60, y1: 7.2, x2: 60, y2: 7.21 }, { x1: 6, y1: -60, x2: 6.01, y2: 60 });
  return { segs, radius };
}

test('the limit of the cap: a crossing behind 48 or more nearer strokes that cross nothing is not found', () => {
  // Under the cap it is found.
  const few = ringedCrossing(40);
  const wantFew = nearestCrossingOfAll(0, 0, few.segs, few.radius);
  assert.ok(wantFew && Math.abs(wantFew.d - Math.hypot(6, 7.2)) < 0.01);
  assert.ok(Math.abs(nearestReal(now.crossingCandidates(0, 0, few.segs, few.radius)).d - wantFew.d) <= CROSSING_TOL_PT);

  const { segs, radius } = ringedCrossing(60);
  const want = nearestCrossingOfAll(0, 0, segs, radius);
  assert.ok(want && Math.abs(want.d - Math.hypot(6, 7.2)) < 0.01, 'the crossing is there');
  assert.ok(inReach(0, 0, segs, radius) > now.INTERSECTION_SEGMENT_CAP);
  // Missed at the cap of 48: no crossing at all is offered, so the pointer
  // falls back to the nearest point or edge. It is not given a wrong crossing.
  assert.deepEqual(now.crossingCandidates(0, 0, segs, radius), []);
  // The cap is the cause: with room for all 62 segments it is found.
  const all = nearestReal(now.crossingCandidates(0, 0, segs, radius, { cap: 64 }));
  assert.ok(Math.abs(all.d - want.d) <= CROSSING_TOL_PT);
});

test('above the cap the segments tested, and so the snap point, do not follow the order the segments came in', () => {
  // 36 horizontal and 36 vertical lines, symmetric about the pointer: lines
  // at +o and -o are equally far, so the cut at 48 falls among equals, and
  // the four nearest crossings (±0.5, ±0.5) are equally far too. The
  // horizontal lines are longer than the vertical ones, so a crossing's
  // coordinates do not depend on which line is given first.
  const segs = [];
  for (let i = 0; i < 18; i++) {
    const o = 0.5 + i * 0.25;
    segs.push({ x1: -50, y1: o, x2: 50, y2: o }, { x1: -50, y1: -o, x2: 50, y2: -o });
    segs.push({ x1: o, y1: -40, x2: o, y2: 40 }, { x1: -o, y1: -40, x2: -o, y2: 40 });
  }
  assert.ok(inReach(0, 0, segs, 8) > now.INTERSECTION_SEGMENT_CAP);
  const rnd = rng(9);
  const pick = (items, pointer) => now.pickSnapCandidate(0, 0, now.crossingCandidates(0, 0, items, 8), 8, pointer);
  const count = (items) => now.crossingCandidates(0, 0, items, 8).length;
  for (const pointer of ['mouse', 'touch']) {
    const first = pick(segs, pointer);
    assert.deepEqual(first, { x: -0.5, y: -0.5, type: 'intersection', snapped: true });
    for (let s = 0; s < 20; s++) {
      const mixed = shuffled(segs, rnd);
      assert.deepEqual(pick(mixed, pointer), first);
      assert.equal(count(mixed), count(segs));
    }
  }
});

test('known limit: a crossing of two equally long lines is stored to within 1e-12 pt, the last bit following the order they came in', () => {
  // segmentCrossing takes the point from the longer line; of two equally
  // long ones from the first given, and crossingCandidates gives them in
  // the order they arrived. The two answers are the same point to rounding.
  // snap-intersections-v53.test.mjs holds the stored crossing to the last
  // bit of the version before, so this is recorded here, not changed.
  const rnd = rng(3);
  let differ = 0;
  let worst = 0;
  for (let i = 0; i < 20000; i++) {
    const len = Math.round(rnd() * 500) + 10;
    const x = Math.round(rnd() * 100000) / 100, y = Math.round(rnd() * 100000) / 100;
    const ox = rnd() * len, oy = rnd() * len;
    const h = { x1: x - ox, y1: y, x2: x - ox + len, y2: y };
    const v = { x1: x, y1: y - oy, x2: x, y2: y - oy + len };
    const [p] = now.crossingCandidates(x + 0.3, y + 0.2, [h, v], 4);
    const [q] = now.crossingCandidates(x + 0.3, y + 0.2, [v, h], 4);
    assert.ok(p && q);
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d > 0) differ++;
    worst = Math.max(worst, d);
  }
  assert.ok(worst <= 1e-12, `worst ${worst}`);
  assert.ok(differ > 0, 'the last bit does differ for some pairs');
});
