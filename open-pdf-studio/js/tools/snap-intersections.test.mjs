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
  // The fastest of five: one round also counts whatever else a busy build
  // machine does in between, and that says nothing about the code.
  let out, ms = Infinity;
  for (let round = 0; round < 5; round++) {
    const t0 = performance.now();
    out = crossingCandidates(101, 101, items, 12);
    ms = Math.min(ms, performance.now() - t0);
  }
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

// Calibrate's two picks (and the scale check's) take a dimension's ends: the
// end of the dimension line, a tick, an extension-line crossing. With the
// mouse the nearest point wins, and at a dimension end the nearest one a few
// pixels off is often the midpoint of the 2-3 pt terminator tick. A pick there
// sets the scale off by the tick's half-length, and the check on a second
// dimension, picked the same way, has the same bias, so it reports "good"
// (a 1:100 sheet calibrated at 1:99, every length 0.9 % short). These picks
// aim at ends: ends, corners and crossings before midpoints, as for a finger.
test('a pick that aims at ends: an end wins over a nearer midpoint, with any pointer', () => {
  const tick = { x: 669.24, y: 1058.52, type: 'midpoint' };
  const end = { x: 670.32, y: 1059.6, type: 'endpoint' };
  // 1.0 pt from the tick's midpoint, 1.6 pt from the end.
  const at = [668.3, 1058.9];
  assert.equal(pickSnapCandidate(...at, [tick, end], 4, 'mouse').type, 'midpoint', 'the mouse: nearest');
  for (const pointer of ['mouse', 'pen', 'touch']) {
    assert.deepEqual(pickSnapCandidate(...at, [tick, end], 4, pointer, null, { aimAtEnds: true }),
      { x: 670.32, y: 1059.6, type: 'endpoint', snapped: true }, pointer);
  }
  // A crossing too comes before the midpoint; the midpoint alone still snaps.
  const crossing = { x: 670, y: 1060, type: 'intersection' };
  assert.equal(pickSnapCandidate(...at, [tick, crossing], 4, 'mouse', null, { aimAtEnds: true }).type, 'intersection');
  assert.equal(pickSnapCandidate(...at, [tick], 4, 'mouse', null, { aimAtEnds: true }).type, 'midpoint');
  // Within one tier the nearest still wins, and nothing in reach is no snap.
  const far = { x: 671.5, y: 1060, type: 'endpoint' };
  assert.equal(pickSnapCandidate(...at, [far, end, tick], 4, 'mouse', null, { aimAtEnds: true }).x, 670.32);
  assert.deepEqual(pickSnapCandidate(0, 0, [end], 4, 'mouse', null, { aimAtEnds: true }), { x: 0, y: 0, snapped: false });
});

// A dimension end drawn as an oblique tick through the extension line: the
// dimension line stops short of the extension line, so its end is an
// apparent crossing; the tick's own end is 1.7 pt off it. With the mouse the
// crossing wins (an apparent crossing gives way only to a real point that is
// a quarter nearer). A pick that aims at ends keeps that comparison: it lifts
// ends, corners and crossings, real or apparent, above midpoints, and does
// not demote the apparent crossing below the tick's end as for a finger.
// (Points from a printed dimension's left end, picked 3 px off at 79 % zoom.)
test('a pick that aims at ends takes an apparent crossing the mouse would take', () => {
  const tickEnd = { x: 887.34, y: 942.3, type: 'endpoint' };
  const tickMid = { x: 887.1, y: 942.06, type: 'midpoint' };
  const dimEnd = { x: 889.2589, y: 944.2198, type: 'intersection', apparent: true };
  const at = [888.03, 943.81];
  const cands = [tickEnd, tickMid, dimEnd];
  assert.equal(pickSnapCandidate(...at, cands, 15, 'mouse').type, 'intersection', 'the mouse');
  for (const pointer of ['mouse', 'pen']) {
    const got = pickSnapCandidate(...at, cands, 15, pointer, null, { aimAtEnds: true });
    assert.deepEqual([got.x, got.y, got.apparent], [889.2589, 944.2198, true], pointer);
  }
  // A finger still takes the real end first.
  assert.equal(pickSnapCandidate(...at, cands, 15, 'touch').type, 'endpoint');
  // The midpoint still gives way to the apparent crossing.
  assert.equal(pickSnapCandidate(...at, [tickMid, dimEnd], 15, 'mouse', null, { aimAtEnds: true }).apparent, true);
});

// Calibrate's picks (and the scale check's) set the scale from the drawing.
// Markups the user drew earlier are snap points too, and their ends are no
// dimension of the sheet: a "Length by a drag" ending 0.2 pt off a grid line
// won over the grid line's own point 2.4 pt from the pen (ends before
// midpoints), so the scale came out 0.085 % off. In such a pick the drawing's
// points (`drawing: true`: the PDF's vertices and midpoints, crossings of its
// lines with each other) come before every markup point; among the drawing's
// points the ends-first order stays. A markup point still snaps when no point
// of the drawing is in reach.
const CALIBRATE = { aimAtEnds: true, drawingFirst: true };

test('a calibration pick: the drawing\'s point wins over a markup end, with any pointer', () => {
  const at = [60, 327.45];
  const gridMid = { x: 60, y: 329.85, type: 'midpoint', drawing: true };
  const markupEnd = { x: 59.799, y: 317.493, type: 'endpoint' };
  for (const pointer of ['mouse', 'pen', 'touch']) {
    assert.deepEqual(pickSnapCandidate(...at, [markupEnd, gridMid], 12, pointer, null, CALIBRATE),
      { x: 60, y: 329.85, type: 'midpoint', snapped: true }, pointer);
    assert.deepEqual(pickSnapCandidate(...at, [gridMid, markupEnd], 12, pointer, null, CALIBRATE),
      { x: 60, y: 329.85, type: 'midpoint', snapped: true }, `${pointer}, other order`);
  }
  // No point of the drawing in reach: the markup's end still snaps.
  assert.deepEqual(pickSnapCandidate(...at, [markupEnd, { ...gridMid, y: 345 }], 12, 'pen', null, CALIBRATE),
    { x: 59.799, y: 317.493, type: 'endpoint', snapped: true });
  // A crossing of a markup with the drawing is a markup point.
  const mixedCrossing = { x: 60, y: 317.493, type: 'intersection' };
  assert.equal(pickSnapCandidate(...at, [mixedCrossing, gridMid], 12, 'pen', null, CALIBRATE).type, 'midpoint');
});

test('a calibration pick on the drawing alone keeps the ends-first order (the tick case)', () => {
  const tick = { x: 669.24, y: 1058.52, type: 'midpoint', drawing: true };
  const end = { x: 670.32, y: 1059.6, type: 'endpoint', drawing: true };
  const at = [668.3, 1058.9];
  for (const pointer of ['mouse', 'pen', 'touch']) {
    assert.deepEqual(pickSnapCandidate(...at, [tick, end], 4, pointer, null, CALIBRATE),
      { x: 670.32, y: 1059.6, type: 'endpoint', snapped: true }, pointer);
  }
  // Nearest within the tier, then the tie order of the candidates' own coordinates.
  const far = { x: 671.5, y: 1060, type: 'endpoint', drawing: true };
  assert.equal(pickSnapCandidate(...at, [far, end, tick], 4, 'mouse', null, CALIBRATE).x, 670.32);
  const twinA = { x: 10, y: 0, type: 'endpoint', drawing: true };
  const twinB = { x: 0, y: 10, type: 'endpoint', drawing: true };
  assert.deepEqual(pickSnapCandidate(5, 5, [twinA, twinB], 10, 'pen', null, CALIBRATE),
    pickSnapCandidate(5, 5, [twinB, twinA], 10, 'pen', null, CALIBRATE));
  assert.equal(pickSnapCandidate(5, 5, [twinA, twinB], 10, 'pen', null, CALIBRATE).x, 0);
  // A markup end nearer than the drawing's end does not win either.
  const markupEnd = { x: 668.4, y: 1058.95, type: 'endpoint' };
  assert.equal(pickSnapCandidate(...at, [markupEnd, tick, end], 4, 'mouse', null, CALIBRATE).x, 670.32);
  assert.deepEqual(pickSnapCandidate(0, 0, [end], 4, 'mouse', null, CALIBRATE), { x: 0, y: 0, snapped: false });
});

test('a crossing of the drawing found next to a markup vertex stays the drawing\'s point in a calibration pick', () => {
  const crossing = { x: 100, y: 100, type: 'intersection', drawing: true };
  const markupEnd = { x: 100 + COINCIDENT_PT / 2, y: 100, type: 'endpoint' };
  assert.deepEqual(pickSnapCandidate(101, 101, [markupEnd, crossing], 5, 'pen', null, CALIBRATE),
    { x: 100, y: 100, type: 'intersection', snapped: true });
  // Any other pick: the stored vertex at the same spot, as before.
  assert.equal(pickSnapCandidate(101, 101, [markupEnd, crossing], 5, 'pen').type, 'endpoint');
  assert.equal(pickSnapCandidate(101, 101, [markupEnd, crossing], 5, 'pen', null, { aimAtEnds: true }).type, 'endpoint');
});

// Every pick but Calibrate's and the measuring tools' (aimAtEnds): where a
// point comes from does not matter. (Until the measuring tools read it too,
// { aimAtEnds: true } was in this list; see the tests after this one.)
test('every other pick ignores where a point comes from: the same candidates give the same snap', () => {
  const at = [60, 327.45];
  const tagged = [
    { x: 60, y: 329.85, type: 'midpoint', drawing: true },
    { x: 59.799, y: 317.493, type: 'endpoint' },
    { x: 60, y: 129.85, type: 'endpoint', drawing: true },
    { x: 68, y: 333, type: 'intersection', apparent: true, drawing: true },
    { x: 57, y: 325, type: 'center' },
  ];
  const plain = tagged.map(({ drawing, ...c }) => c);
  for (const pointer of ['mouse', 'pen', 'touch']) {
    for (const options of [undefined, null, { aimAtEnds: false }, { drawingFirst: false }]) {
      for (const radius of [3, 6, 12, 300]) {
        assert.deepEqual(pickSnapCandidate(...at, tagged, radius, pointer, null, options),
          pickSnapCandidate(...at, plain, radius, pointer, null, options), `${pointer} ${JSON.stringify(options)} r ${radius}`);
      }
    }
  }
  // On this set: the mouse and pen take the nearest point, a finger (in a
  // drawing tool) the markup's end, as they did before.
  assert.deepEqual(pickSnapCandidate(...at, tagged, 12, 'mouse'), { x: 60, y: 329.85, type: 'midpoint', snapped: true });
  assert.deepEqual(pickSnapCandidate(...at, tagged, 12, 'pen'), { x: 60, y: 329.85, type: 'midpoint', snapped: true });
  assert.deepEqual(pickSnapCandidate(...at, tagged, 12, 'touch'), { x: 59.799, y: 317.493, type: 'endpoint', snapped: true });
  // Without marks a measuring pick ranks as before: the markup's end. With
  // them the markup's end and centre are farther than the grid line's
  // midpoint and wait; among the drawing's points the apparent crossing
  // (9.7 pt) ranks before the midpoint, as it would with no markup there.
  assert.deepEqual(pickSnapCandidate(...at, plain, 12, 'pen', null, { aimAtEnds: true }),
    { x: 59.799, y: 317.493, type: 'endpoint', snapped: true });
  assert.deepEqual(pickSnapCandidate(...at, tagged, 12, 'pen', null, { aimAtEnds: true }),
    { x: 68, y: 333, type: 'intersection', snapped: true, apparent: true });
  assert.deepEqual(pickSnapCandidate(...at, tagged, 12, 'pen', null, { aimAtEnds: true }),
    pickSnapCandidate(...at, tagged.filter((c) => c.drawing), 12, 'pen', null, { aimAtEnds: true }));
});

// The measuring tools (Length, polylength, perimeter, area, volume, hole,
// angle, arc, radius, diameter, scale measure, dimension chain) aim at ends
// with every pointer. Ends first is for the drawing's ticks: a few pixels off
// a dimension end the nearest point is often a tick's midpoint. It must not
// lift a markup's end over the drawing's own point under the pointer: the
// gate (pen, Length): grid line midpoint 2.4 pt away, the end of an earlier
// "Length by a drag" 9.96 pt away; the markup's end won and the length was
// the markup's, 0.085 % off. The rule: a point that is not the drawing's
// takes part only when it is as near as the drawing's nearest point in
// reach, or nearer. The drawing's points rank as before among themselves.
const MEASURE = { aimAtEnds: true };
const POINTERS = ['mouse', 'pen', 'touch'];

test('a measuring pick: the drawing\'s point under the pointer wins over a farther markup end, with any pointer', () => {
  const at = [60, 327.45];
  const gridMid = { x: 60, y: 329.85, type: 'midpoint', drawing: true };
  const markupEnd = { x: 59.799, y: 317.493, type: 'endpoint' };
  for (const pointer of POINTERS) {
    for (const cands of [[markupEnd, gridMid], [gridMid, markupEnd]]) {
      assert.deepEqual(pickSnapCandidate(...at, cands, 12, pointer, null, MEASURE),
        { x: 60, y: 329.85, type: 'midpoint', snapped: true }, pointer);
    }
    // A crossing of the markup with the drawing, a placed vertex, the 2D
    // cursor: none of them is the drawing's point, and none wins from farther.
    for (const other of [{ x: 60, y: 317.493, type: 'intersection' }, { x: 62, y: 320, type: 'endpoint', annotation: null },
      { x: 57, y: 325, type: 'center' }]) {
      assert.deepEqual(pickSnapCandidate(...at, [other, gridMid], 12, pointer, null, MEASURE),
        { x: 60, y: 329.85, type: 'midpoint', snapped: true }, `${pointer} ${other.type}`);
    }
    // No point of the drawing in reach: the markup's end, as before.
    assert.deepEqual(pickSnapCandidate(...at, [markupEnd, { ...gridMid, y: 345 }], 12, pointer, null, MEASURE),
      { x: 59.799, y: 317.493, type: 'endpoint', snapped: true }, `${pointer}, the drawing out of reach`);
  }
});

test('a measuring pick: a markup end the pointer is nearest to still wins (continuing or joining a run)', () => {
  // The pointer 1 pt from the end of an earlier run, 3 pt from the grid line.
  const at = [100, 201];
  const markupEnd = { x: 100, y: 200, type: 'endpoint' };
  const gridMid = { x: 103, y: 201, type: 'midpoint', drawing: true };
  const gridEnd = { x: 104, y: 205, type: 'endpoint', drawing: true };
  for (const pointer of POINTERS) {
    assert.deepEqual(pickSnapCandidate(...at, [gridMid, gridEnd, markupEnd], 12, pointer, null, MEASURE),
      { x: 100, y: 200, type: 'endpoint', snapped: true }, pointer);
    // Equally near (a markup end stored on the drawing's point, or across
    // from it): it takes part, and as an end it wins, from either side
    // within COINCIDENT_PT.
    for (const dx of [0, COINCIDENT_PT / 2, -COINCIDENT_PT / 2]) {
      const onMid = { x: 103 + dx, y: 201, type: 'endpoint' };
      assert.deepEqual(pickSnapCandidate(100, 201, [gridMid, gridEnd, onMid], 12, pointer, null, MEASURE),
        { x: 103 + dx, y: 201, type: 'endpoint', snapped: true }, `${pointer} dx ${dx}`);
    }
  }
});

test('a measuring pick: the tick case keeps the dimension end, also with a markup beside it', () => {
  const tick = { x: 669.24, y: 1058.52, type: 'midpoint', drawing: true };
  const end = { x: 670.32, y: 1059.6, type: 'endpoint', drawing: true };
  const at = [668.3, 1058.9];
  for (const pointer of POINTERS) {
    assert.deepEqual(pickSnapCandidate(...at, [tick, end], 4, pointer, null, MEASURE),
      { x: 670.32, y: 1059.6, type: 'endpoint', snapped: true }, pointer);
    // A markup end 1.3 pt off, nearer than the dimension end but farther
    // than the tick's midpoint: the drawing ranks as if it were not there.
    const markupEnd = { x: 667.7, y: 1060, type: 'endpoint' };
    assert.deepEqual(pickSnapCandidate(...at, [markupEnd, tick, end], 4, pointer, null, MEASURE),
      { x: 670.32, y: 1059.6, type: 'endpoint', snapped: true }, `${pointer}, markup end beside it`);
    // A markup's midpoint nearer than the tick: it takes part, as a midpoint,
    // and the dimension end still comes first.
    const markupMid = { x: 668.4, y: 1058.95, type: 'midpoint' };
    assert.deepEqual(pickSnapCandidate(...at, [markupMid, tick, end], 4, pointer, null, MEASURE),
      { x: 670.32, y: 1059.6, type: 'endpoint', snapped: true }, `${pointer}, markup midpoint`);
    // A markup's far end does not ride in on its nearer midpoint.
    const far = { x: 671.2, y: 1061.4, type: 'endpoint' };
    assert.deepEqual(pickSnapCandidate(...at, [markupMid, far, tick, end], 4, pointer, null, MEASURE),
      { x: 670.32, y: 1059.6, type: 'endpoint', snapped: true }, `${pointer}, markup far end`);
  }
});

test('a measuring pick: closing on a placed vertex that lies on the drawing\'s point', () => {
  // An area's first vertex was placed on a wall line's midpoint (no end was
  // in reach then). Closing 1 pt from it, a wall end 5 pt away in reach.
  const at = [201, 300];
  const wallMid = { x: 200, y: 300, type: 'midpoint', drawing: true };
  const wallEnd = { x: 205, y: 303, type: 'endpoint', drawing: true };
  const first = { x: 200, y: 300, type: 'endpoint', annotation: null };
  for (const pointer of POINTERS) {
    assert.deepEqual(pickSnapCandidate(...at, [wallMid, wallEnd, first], 12, pointer, null, MEASURE),
      { x: 200, y: 300, type: 'endpoint', snapped: true }, pointer);
    // A free first vertex the pointer is nearest to: closes on it.
    const free = { x: 202, y: 299, type: 'endpoint', annotation: null };
    assert.deepEqual(pickSnapCandidate(202.3, 299, [wallMid, wallEnd, free], 12, pointer, null, MEASURE),
      { x: 202, y: 299, type: 'endpoint', snapped: true }, `${pointer}, free vertex`);
  }
});

test('a measuring pick: nearness is the pointer\'s own, an apparent crossing weighted for a mouse or pen', () => {
  // A drawing's apparent crossing 2 pt off, a markup end 2.2 pt off.
  const at = [0, 0];
  const apparent = { x: 2, y: 0, type: 'intersection', apparent: true, drawing: true };
  const markupEnd = { x: 0, y: 2.2, type: 'endpoint' };
  // Mouse and pen: the crossing counts as 2.5 pt, the end is nearer, as before.
  for (const pointer of ['mouse', 'pen']) {
    assert.deepEqual(pickSnapCandidate(...at, [apparent, markupEnd], 12, pointer, null, MEASURE),
      { x: 0, y: 2.2, type: 'endpoint', snapped: true }, pointer);
  }
  // A finger: 2 pt is nearer; the markup end gives way.
  assert.deepEqual(pickSnapCandidate(...at, [apparent, markupEnd], 12, 'touch', null, MEASURE),
    { x: 2, y: 0, type: 'intersection', snapped: true, apparent: true });
});

test('a measuring pick: a markup vertex too far to take part does not stand in for the drawing\'s crossing', () => {
  // The tick's midpoint 1 pt off; the dimension end is a crossing of the
  // drawing 1.6 pt off; a markup end lies on it. The crossing is taken.
  const at = [668.3, 1058.9];
  const tick = { x: 669.24, y: 1058.52, type: 'midpoint', drawing: true };
  const crossing = { x: 670.32, y: 1059.6, type: 'intersection', drawing: true };
  const onIt = { x: 670.32 + COINCIDENT_PT / 2, y: 1059.6, type: 'endpoint' };
  assert.deepEqual(pickSnapCandidate(...at, [onIt, tick, crossing], 4, 'pen', null, MEASURE),
    { x: 670.32, y: 1059.6, type: 'intersection', snapped: true });
  // With no tick nearer it takes part, and stands in as it always did.
  assert.equal(pickSnapCandidate(...at, [onIt, crossing], 4, 'pen', null, MEASURE).type, 'endpoint');
});

test('crossingCandidates marks the drawing\'s own crossings when asked, and only then', () => {
  const items = [seg(0, 50, 200, 50), seg(120, 0, 120, 300), seg(110, 40, 130, 60, 'm1')];
  const marked = crossingCandidates(120, 50, items, 30, { markDrawing: true });
  const plain = crossingCandidates(120, 50, items, 30);
  assert.ok(plain.length >= 2, `crossings ${plain.length}`);
  assert.deepEqual(marked.map(({ drawing, ...c }) => c), plain);
  for (const c of plain) assert.equal('drawing' in c, false);
  const drawingOnes = marked.filter((c) => c.drawing === true);
  assert.equal(drawingOnes.length, 1);
  assert.deepEqual(drawingOnes[0], { x: 120, y: 50, type: 'intersection', drawing: true });
});
