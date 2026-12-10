// Crossings as snap points (snap-intersections.js): the geometry, the
// bounded candidate search and the choice between snap points.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  segmentCrossing, segmentEllipseCrossings, crossingCandidates, pickSnapCandidate,
  INTERSECTION_SEGMENT_CAP, COINCIDENT_PT,
} from './snap-intersections.js';

const seg = (x1, y1, x2, y2, group) => ({ x1, y1, x2, y2, ...(group != null ? { group } : {}) });

test('two crossing segments meet at one exact point', () => {
  const c = segmentCrossing(seg(0, 50, 200, 50), seg(120, 0, 120, 300));
  assert.deepEqual(c, { x: 120, y: 50, apparent: false });
  // Oblique, unrounded coordinates.
  const d = segmentCrossing(seg(10.123, 20.456, 410.789, 380.321), seg(15.5, 390.25, 400.75, 5.125));
  assert.ok(d && !d.apparent);
  // The point lies on both lines (cross product ~ 0).
  const onLine = (s, p) => Math.abs((s.x2 - s.x1) * (p.y - s.y1) - (s.y2 - s.y1) * (p.x - s.x1)) / Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
  assert.ok(onLine(seg(10.123, 20.456, 410.789, 380.321), d) < 1e-9);
  assert.ok(onLine(seg(15.5, 390.25, 400.75, 5.125), d) < 1e-9);
});

test('parallel and collinear segments have no crossing', () => {
  assert.equal(segmentCrossing(seg(0, 0, 100, 0), seg(0, 10, 100, 10)), null);
  assert.equal(segmentCrossing(seg(0, 0, 100, 0), seg(50, 0, 150, 0)), null, 'overlapping collinear');
  assert.equal(segmentCrossing(seg(0, 0, 100, 0), seg(120, 0, 200, 0), 50), null, 'collinear with a gap');
  // Nearly parallel (0.1 degrees): no reliable point.
  const a = 0.1 * Math.PI / 180;
  assert.equal(segmentCrossing(seg(0, 0, 1000, 0), seg(0, -1, 1000, -1 + 1000 * Math.tan(a))), null);
  // Zero-length segment.
  assert.equal(segmentCrossing(seg(5, 5, 5, 5), seg(0, 0, 10, 10)), null);
});

test('a line ending exactly on another crosses it (T-junction)', () => {
  const c = segmentCrossing(seg(0, 0, 100, 0), seg(40, 30, 40, 0));
  assert.deepEqual(c, { x: 40, y: 0, apparent: false });
});

test('a near miss crosses only within the gap, and is marked apparent', () => {
  // The vertical stops 3 pt short of the horizontal (a broken grid line).
  const h = seg(0, 100, 200, 100);
  const v = seg(80, 0, 80, 97);
  assert.equal(segmentCrossing(h, v), null);
  assert.equal(segmentCrossing(h, v, 2.9), null);
  assert.deepEqual(segmentCrossing(h, v, 3.1), { x: 80, y: 100, apparent: true });
  // Both broken: the crossing falls in the gap of each dashed line.
  const hd = seg(0, 100, 76, 100);
  const vd = seg(80, 0, 80, 95);
  assert.deepEqual(segmentCrossing(hd, vd, 6), { x: 80, y: 100, apparent: true });
  assert.equal(segmentCrossing(hd, vd, 4.9), null);
});

test('a segment crosses a circle at its exact points', () => {
  const pts = segmentEllipseCrossings(seg(0, 100, 300, 100), { cx: 150, cy: 100, rx: 50, ry: 50 });
  assert.deepEqual(pts.map((p) => [p.x, p.y]), [[100, 100], [200, 100]]);
  const none = segmentEllipseCrossings(seg(0, 0, 300, 0), { cx: 150, cy: 100, rx: 50, ry: 50 });
  assert.deepEqual(none, []);
  // An ellipse, a vertical through its centre.
  const e = segmentEllipseCrossings(seg(150, 0, 150, 300), { cx: 150, cy: 100, rx: 80, ry: 30 });
  assert.deepEqual(e.map((p) => Number(p.y.toFixed(9))), [70, 130]);
});

test('candidates: only crossings within the radius, never within one markup', () => {
  const items = [seg(0, 100, 400, 100, 'a'), seg(200, 0, 200, 400, 'b'), seg(0, 0, 400, 400, 'a')];
  const near = crossingCandidates(205, 104, items, 12);
  assert.deepEqual(near.map((c) => [c.x, c.y]), [[200, 100]]);
  // Markup a's own edges cross at (100, 100): not a candidate.
  assert.deepEqual(crossingCandidates(102, 101, items, 12), []);
  // Without groups (drawing lines) they are.
  const plain = [seg(0, 100, 400, 100), seg(0, 0, 400, 400)];
  assert.deepEqual(crossingCandidates(102, 101, plain, 12).map((c) => [c.x, c.y]), [[100, 100]]);
});

test('candidates stay bounded on a dense sheet', () => {
  // 600 lines through the same small area.
  const items = [];
  for (let i = 0; i < 600; i++) {
    const a = (i / 600) * Math.PI;
    items.push(seg(100 - 300 * Math.cos(a), 100 - 300 * Math.sin(a), 100 + 300 * Math.cos(a), 100 + 300 * Math.sin(a)));
  }
  const t0 = performance.now();
  const out = crossingCandidates(101, 101, items, 12);
  const ms = performance.now() - t0;
  // At most cap*(cap-1)/2 pairs were tested.
  assert.ok(out.length <= (INTERSECTION_SEGMENT_CAP * (INTERSECTION_SEGMENT_CAP - 1)) / 2);
  assert.ok(ms < 50, `${ms} ms`);
});

test('dense hatching near the pointer does not push out the crossing aimed at', () => {
  // 60 short parallel hatch lines within 3 pt of the pointer, more than the
  // cap, and two lines crossing 5 pt away. Parallel lines never cross, so
  // they take none of the pairs tested.
  const items = [];
  for (let k = 0; k < 60; k++) items.push(seg(-20, -3 + k * 0.1, 2, -3 + k * 0.1));
  items.push(seg(4, -10, 6, 10), seg(-5, 5, 15, -5));
  const crossing = segmentCrossing(items[60], items[61]);
  const found = crossingCandidates(0, 0, items, 12);
  assert.ok(found.some((c) => Math.hypot(c.x - crossing.x, c.y - crossing.y) < 1e-9), JSON.stringify(found.slice(0, 4)));
  // As the search with no bound finds it.
  assert.ok(crossingCandidates(0, 0, items, 12, { cap: Infinity }).some((c) => c.x === crossing.x && c.y === crossing.y));
});

test('many crossing pairs stay within the pair budget', () => {
  // A cross-hatch: 600 lines in two directions, every pair across crosses.
  const items = [];
  for (let k = -150; k < 150; k++) {
    const o = k * 0.25;
    items.push(seg(-30, o, 30, o + 30), seg(-30, o + 30, 30, o));
  }
  const out = crossingCandidates(0, 0, items, 12);
  assert.equal(out.length, (INTERSECTION_SEGMENT_CAP * (INTERSECTION_SEGMENT_CAP - 1)) / 2);
});

test('the pieces of a broken line near the pointer are still reported', () => {
  // A dashed line written out dash by dash, among parallel hatching.
  const items = [seg(-10, 0, -1, 0), seg(1, 0, 10, 0)];
  for (let k = 1; k < 80; k++) items.push(seg(-30, k * 0.3, 30, k * 0.3));
  const breaks = [];
  crossingCandidates(0, 0.2, items, 12, { gap: 4, breaks });
  assert.ok(breaks.some((b) => b.x === -1 && b.y === 0) && breaks.some((b) => b.x === 1 && b.y === 0), JSON.stringify(breaks.slice(0, 4)));
});

test('a finger: a crossing wins over a nearer midpoint', () => {
  const candidates = [
    { x: 110, y: 100, type: 'midpoint' },
    { x: 100, y: 100, type: 'intersection' },
  ];
  // 4 px from the midpoint, 14 px from the crossing.
  const finger = pickSnapCandidate(114, 100, candidates, 24, 'touch');
  assert.deepEqual(finger, { x: 100, y: 100, type: 'intersection', snapped: true });
  // The mouse takes the nearest.
  assert.equal(pickSnapCandidate(114, 100, candidates, 24, 'mouse').type, 'midpoint');
});

test('an end and a crossing that coincide: the end wins, at its stored value', () => {
  const end = { x: 120.000000001, y: 50, type: 'endpoint' };
  const crossing = { x: 120, y: 50, type: 'intersection' };
  for (const pointer of ['touch', 'pen', 'mouse']) {
    // The crossing is (very slightly) nearer the pointer.
    const r = pickSnapCandidate(119, 50, [crossing, end], 12, pointer);
    assert.deepEqual(r, { x: 120.000000001, y: 50, type: 'endpoint', snapped: true }, pointer);
  }
  // Not the same point (further apart than COINCIDENT_PT): nearest of the tier.
  const apart = { x: 120 + 10 * COINCIDENT_PT, y: 50, type: 'endpoint' };
  assert.equal(pickSnapCandidate(119, 50, [crossing, apart], 12, 'touch').type, 'intersection');
});

test('an apparent crossing gives way to a real point', () => {
  const real = { x: 100, y: 100, type: 'intersection' };
  const apparent = { x: 108, y: 100, type: 'intersection', apparent: true };
  assert.deepEqual(pickSnapCandidate(105, 100, [real, apparent], 24, 'touch'), { x: 100, y: 100, type: 'intersection', snapped: true });
  // Mouse: apparent at 3 vs real at 5 -> 3.75 vs 5: the apparent one, marked.
  assert.deepEqual(pickSnapCandidate(105, 100, [real, apparent], 24, 'mouse'),
    { x: 108, y: 100, type: 'intersection', snapped: true, apparent: true });
  // Nothing within the radius.
  assert.deepEqual(pickSnapCandidate(0, 0, [real], 24, 'touch'), { x: 0, y: 0, snapped: false });
});

test('a line written out dash by dash: the crossing in a gap wins over the dash ends for a finger', async () => {
  const { brokenLineJoin } = await import('./snap-intersections.js');
  // Horizontal grid line in pieces: ..., [60, 96], [104, 140], ... ; the
  // vertical crosses at x = 100, in the gap. Vertical pieces likewise.
  const h1 = seg(60, 200, 96, 200), h2 = seg(104, 200, 140, 200);
  const v1 = seg(100, 160, 100, 196), v2 = seg(100, 204, 100, 240);
  assert.deepEqual(brokenLineJoin(h1, h2, 24), [{ x: 96, y: 200 }, { x: 104, y: 200 }]);
  assert.equal(brokenLineJoin(h1, seg(104, 201, 140, 201), 24), null, 'parallel but not on the same line');
  assert.equal(brokenLineJoin(h1, seg(130, 200, 160, 200), 24), null, 'gap wider than allowed');
  const breaks = [];
  const crossings = crossingCandidates(112, 212, [h1, h2, v1, v2], 24, { gap: 24, breaks });
  assert.ok(crossings.some((c) => c.x === 100 && c.y === 200 && c.apparent));
  const ends = [96, 104].map((x) => ({ x, y: 200, type: 'endpoint' })).concat([196, 204].map((y) => ({ x: 100, y, type: 'endpoint' })));
  const finger = pickSnapCandidate(112, 212, [...ends, ...crossings], 24, 'touch', breaks);
  assert.deepEqual(finger, { x: 100, y: 200, type: 'intersection', snapped: true, apparent: true });
  // Without the broken-line knowledge the nearest dash end would win.
  assert.equal(pickSnapCandidate(112, 212, [...ends, ...crossings], 24, 'touch').type, 'endpoint');
});
