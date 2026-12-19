// The one definition of net area (area-region.js), held to independently
// worked answers. Each case runs twice on purpose:
//   * through the editor's route: the drawn rings go in as an outer ring
//     plus extra rings and the editor's own classifier assigns their roles
//     (geos-area.test.mjs checks the roles sent to the native engine and
//     accuracy-oracle.test.mjs the calibrated value, on the same cases);
//   * through the lower-level routine with the roles handed in, which is
//     what the native engine's tests do (open-pdf-geos/tests/page_geometry.rs
//     reads the same case file).
// A test that hands in the roles has bypassed the classifier, so passing the
// second says nothing about the first.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  areaTolerance, flatUnionArea, multiPolygonArea, netRegion, pointInPolygons, ringContacts, ringSumArea,
  COMMIT_WORK_BUDGET, LIVE_WORK_BUDGET, REASON_OVERLAP_UNION, REASON_SELF_CROSSING,
} from './area-region.js';
import {
  earlierAreas, nettoVlakOppervlak, puntInVlak, ringDepths, ringenRichten, vlakRegion,
} from './vlak-ringen.js';

const CASES = JSON.parse(fs.readFileSync(
  fileURLToPath(new URL('../../../open-pdf-geos/tests/area-cases.json', import.meta.url)), 'utf8'));

// Declared before testing. The case coordinates are at most 24 page units
// with at most 12 vertices: rounding in the shoelace and in a computed
// crossing point is bounded by 8 * 2^-52 * 12 * 24^2 = 1.3e-11 page units
// squared (areaTolerance). 1e-9 leaves two orders of room and is far below
// anything a label shows.
const TOL = CASES.tolerance;
const within = (actual, expected) => Math.abs(actual - expected) <= TOL;
const points = (ring) => ring.map(([x, y]) => ({ x, y }));

assert.equal(TOL, 1e-9);

for (const c of CASES.cases) {
  const rings = c.rings.map(points);
  const [outer, ...extra] = rings;

  test(`${c.name}: the editor's classifier and routine give ${c.expected}`, () => {
    assert.deepEqual(ringDepths(rings), c.depths, 'ring roles');
    const area = nettoVlakOppervlak(outer, extra);
    assert.ok(within(area, c.expected), `${area} != ${c.expected}`);
    // Failing controls just outside the bound, on both sides.
    assert.equal(within(area, c.expected + 2 * TOL), false);
    assert.equal(within(area, c.expected - 2 * TOL), false);
    // The earlier answers, where they were wrong, are outside the bound too.
    if (c.ringSum !== undefined) assert.equal(within(area, c.ringSum), false, 'the ring sum is not the answer');
    if (c.flatUnion !== undefined) assert.equal(within(area, c.flatUnion), false, 'the flat union is not the answer');
    // What the earlier classifier made of it, where it read the rings differently.
    if (c.earlier !== undefined) {
      const earlier = earlierAreas(outer, extra);
      assert.ok(within(earlier.sum, c.earlier), `earlier ${earlier.sum} != ${c.earlier}`);
      assert.equal(earlier.rolesChanged, true);
      assert.equal(within(area, c.earlier), false, 'the earlier reading is not the answer');
    }
  });

  test(`${c.name}: the lower-level routine with roles handed in gives ${c.expected}`, () => {
    const region = netRegion(rings, c.depths);
    assert.equal(region.exact, true);
    assert.ok(within(region.area, c.expected), `${region.area} != ${c.expected}`);
    assert.equal(within(region.area, c.expected + 2 * TOL), false);
    assert.equal(region.changed, c.ringSum !== undefined);
    if (region.changed) {
      assert.ok(within(multiPolygonArea(region.polygons), c.expected), 'the region that is painted has the measured area');
    }
  });

  test(`${c.name}: the earlier rules are recognised for what they gave`, () => {
    assert.ok(within(ringSumArea(rings, c.depths), c.ringSum ?? c.expected));
    const flat = flatUnionArea(rings, c.depths);
    assert.ok(within(flat, c.flatUnion ?? c.expected), `${flat}`);
    const earlier = earlierAreas(outer, extra);
    assert.ok(within(earlier.sum, c.earlier ?? c.ringSum ?? c.expected));
    // Where the earlier classifier read the rings differently its depths, and
    // so its flat union, are its own (checked with `earlier` above).
    if (c.earlier !== undefined) return;
    if (c.depths.some((d) => d >= 2)) assert.ok(within(earlier.flat, c.flatUnion ?? c.expected));
    else assert.equal(earlier.flat, null);
  });

  test(`${c.name}: the fill that is painted covers the measured area`, () => {
    // ringenRichten() feeds the canvas fill, the hatch clip and the saved
    // appearance. Shells one way, holes the other: the signed sum of its
    // rings is the non-zero fill's area when the rings do not overlap.
    const fill = ringenRichten(outer, extra);
    const region = vlakRegion(outer, extra);
    if (!region.changed) return; // the drawn rings are painted as before
    let signed = 0;
    for (const ring of fill) {
      let sum = 0;
      ring.points.forEach((p, i) => {
        const q = ring.points[(i + 1) % ring.points.length];
        sum += p.x * q.y - q.x * p.y;
      });
      signed += (ring.additief ? 1 : -1) * Math.abs(sum / 2);
    }
    assert.ok(within(signed, c.expected), `${signed} != ${c.expected}`);
  });
}

test('rings that are nested or apart keep the ring sum bit for bit', () => {
  // No contact: the boolean is not consulted, so a value that was right
  // before is the same double now (no stored value drifts in its last digit).
  const outer = points([[0.1, 0.2], [977.3, 0.7], [1010.9, 733.3], [3.3, 701.1]]);
  const hole = points([[100.7, 100.3], [300.1, 110.9], [290.3, 320.7]]);
  const apart = points([[1200.1, 0.3], [1300.7, 0.9], [1250.3, 99.1]]);
  const rings = [outer, hole, apart];
  const region = netRegion(rings, ringDepths(rings));
  assert.equal(region.changed, false);
  assert.equal(region.area, ringSumArea(rings, [0, 1, 0]));
  assert.deepEqual(ringContacts(rings), { self: false, between: false, count: 0 });
});

test('rings that only touch keep the ring sum bit for bit', () => {
  const left = points([[0, 0], [10.3, 0], [10.3, 10.7], [0, 10.7]]);
  const right = points([[10.3, 0], [20.9, 0], [20.9, 10.7], [10.3, 10.7]]);
  const region = netRegion([left, right], [0, 0]);
  const contacts = ringContacts([left, right]);
  assert.equal(contacts.self, false);
  assert.equal(contacts.between, true);
  assert.equal(region.changed, false);
  assert.equal(region.area, ringSumArea([left, right], [0, 0]));
});

test('a repeated closing point and a doubled vertex do not count as a crossing', () => {
  const ring = points([[0, 0], [10, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
  const region = netRegion([ring], [0]);
  assert.equal(region.changed, false);
  assert.equal(region.area, 100);
});

test('a spike that folds back on itself adds nothing', () => {
  const ring = points([[0, 0], [10, 0], [10, 10], [5, 10], [5, 15], [5, 10], [0, 10]]);
  assert.deepEqual(ringContacts([ring]).self, true);
  assert.ok(within(netRegion([ring], [0]).area, 100));
});

test('a sliver overlap is measured, not rounded away', () => {
  // Two 10 by 10 parts overlapping by 0.001: 200 - 0.01 = 199.99.
  const a = points([[0, 0], [10, 0], [10, 10], [0, 10]]);
  const b = points([[9.999, 0], [19.999, 0], [19.999, 10], [9.999, 10]]);
  const region = netRegion([a, b], [0, 0]);
  assert.equal(region.reason, 'overlap-union');
  assert.ok(Math.abs(region.area - 199.99) <= 1e-9, String(region.area));
});

test('the hit test follows the measured region', () => {
  const bow = CASES.cases.find((c) => c.name === 'bow tie').rings.map(points)[0];
  assert.equal(puntInVlak(2, 0.5, bow), true, 'lower lobe');
  assert.equal(puntInVlak(2, 3.5, bow), true, 'upper lobe');
  assert.equal(puntInVlak(0.5, 2, bow), false, 'left notch');
  const cut = CASES.cases.find((c) => c.name === 'cut-out across two overlapping parts').rings.map(points);
  // Inside the cut-out where the second part also lies: cut out, as measured.
  assert.equal(puntInVlak(8.5, 3, cut[0], cut.slice(1)), false);
  assert.equal(puntInVlak(12, 3, cut[0], cut.slice(1)), true);
  assert.equal(pointInPolygons(vlakRegion(cut[0], cut.slice(1)).polygons, 8.5, 3), false);
});

test('an outline edited in place is measured again', () => {
  const outer = points([[0, 0], [10, 0], [10, 10], [0, 10]]);
  const extra = [points([[5, 0], [15, 0], [15, 10], [5, 10]])];
  assert.ok(within(nettoVlakOppervlak(outer, extra), 150));
  extra[0][1].x = 20; extra[0][2].x = 20;
  assert.ok(within(nettoVlakOppervlak(outer, extra), 200));
  outer[1].x = 3; outer[2].x = 3;
  assert.ok(within(nettoVlakOppervlak(outer, extra), 180));
});

test('the tolerance grows with coordinate size and vertex count, and is tiny for a small shape', () => {
  const small = [points([[0, 0], [12, 0], [12, 10], [0, 10]])];
  assert.ok(areaTolerance(small, 120) < 1.2e-6);
  const big = [Array.from({ length: 5000 }, (_, i) => ({ x: 3000 * Math.cos(i), y: 3000 * Math.sin(i) }))];
  const bound = areaTolerance(big, 7e6);
  assert.ok(bound > 0.007 && bound < 0.2, String(bound));
});

test('5,000 vertices: a simple outline and an overlapping pair are both measured', () => {
  const wavy = (n, cx) => Array.from({ length: n }, (_, i) => {
    const a = 2 * Math.PI * i / n;
    const r = 1000 * (1 + 0.05 * Math.sin(37 * a));
    return { x: 1500 + cx + r * Math.cos(a), y: 1500 + r * Math.sin(a) };
  });
  const a = wavy(5000, 0), b = wavy(5000, 500);
  const single = vlakRegion(a);
  assert.equal(single.changed, false);
  const pair = vlakRegion(a, [b]);
  assert.equal(pair.reason, 'overlap-union');
  // Inclusion-exclusion bounds: more than one outline, less than two.
  assert.ok(pair.area > single.area * 1.2 && pair.area < single.area * 1.5, String(pair.area / single.area));
});

// ── Inputs the review of this change found wrong ────────────────────────────

/** Winding number of a ring of [x, y] pairs around a point: an independent count. */
function winding(ring, x, y) {
  let w = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if (ay <= y) { if (by > y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) > 0) w += 1; }
    else if (by <= y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) < 0) w -= 1;
  }
  return w;
}

test('a ring the polygon boolean gives up on is measured after a second try, not left at the ring sum', () => {
  // Several crossings on one point: the boolean throws on these coordinates.
  const ring = [[4, 4], [2, 5], [4, 3], [2, 4], [5, 5], [0, 0]];
  const region = netRegion([points(ring)], [0]);
  assert.equal(region.exact, true);
  assert.equal(region.changed, true);
  assert.equal(region.reason, REASON_SELF_CROSSING);
  // Independent: cells of a 3000 * 3000 grid over the 5 * 5 box whose centre
  // the ring winds around. A cell is miscounted only if the boundary passes
  // through it: at most (boundary length / cell + 1 per edge) cells.
  const N = 3000, cell = 5 / N;
  let inside = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (winding(ring, (i + 0.5) * cell, (j + 0.5) * cell) !== 0) inside += 1;
  const grid = inside * cell * cell;
  let length = 0;
  ring.forEach(([x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; length += Math.hypot(u - x, v - y); });
  const bound = (2 * length / cell + 2 * ring.length) * cell * cell;
  assert.ok(bound < 0.1, String(bound));
  assert.ok(Math.abs(region.area - grid) <= bound, `${region.area} vs grid ${grid} +- ${bound}`);
  // The ring sum (1, what was returned before) is far outside that bound.
  assert.equal(region.sum, 1);
  assert.ok(Math.abs(region.sum - grid) > 2 * bound);
  // The value itself, held to the bound the routine declares for a retried outline.
  assert.ok(region.tolerance > 0 && region.tolerance < 1e-5, String(region.tolerance));
  assert.ok(Math.abs(region.area - 1.45) <= region.tolerance, String(region.area));
  assert.ok(Math.abs(region.area - (1.45 + 2 * region.tolerance)) > region.tolerance);
});

test('two 2,500-vertex wavy rings that cross 80 times are measured as their union', () => {
  const n = 2500;
  const a = [], b = [], hull = [];
  for (let k = 0; k < n; k++) {
    const t = 2 * Math.PI * k / n;
    const wave = 20 * Math.sin(40 * t);
    a.push({ x: 1500 + (1000 + wave) * Math.cos(t), y: 1500 + (1000 + wave) * Math.sin(t) });
    b.push({ x: 1500 + (1000 - wave) * Math.cos(t), y: 1500 + (1000 - wave) * Math.sin(t) });
    hull.push({ x: 1500 + (1000 + Math.abs(wave)) * Math.cos(t), y: 1500 + (1000 + Math.abs(wave)) * Math.sin(t) });
  }
  const region = netRegion([a, b], [0, 0]);
  assert.equal(region.exact, true);
  assert.equal(region.reason, REASON_OVERLAP_UNION);
  // Independent: both rings share their directions from the centre, so the
  // union is the ring through the farther vertex in each direction, except
  // in the 80 steps where the rings cross between two vertices. There the
  // two differ by less than a triangle of one chord by the radial gap the
  // waves open in one step.
  const chord = 2 * Math.PI * 1020 / n;
  const gap = 2 * 20 * Math.sin(40 * 2 * Math.PI / n);
  const bound = 80 * 0.5 * chord * gap;
  const expected = Math.abs(ringSumArea([hull], [0]));
  assert.ok(bound < 420, String(bound));
  assert.ok(Math.abs(region.area - expected) <= bound, `${region.area} vs ${expected} +- ${bound}`);
  assert.ok(Math.abs(region.area - (expected + 2 * bound)) > bound, 'control just outside');
  assert.ok(Math.abs(region.sum - expected) > 1e6, 'the ring sum counts the disc twice');
});

test('an outline over the work budget answers with the ring sum, marked not exact, and never as exact', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const scribble = [];
  for (let k = 0; k < 1000; k++) scribble.push({ x: rnd() * 3000, y: rnd() * 3000 });
  const heavy = netRegion([scribble], [0]);
  assert.equal(heavy.exact, false);
  assert.equal(heavy.overBudget, true);
  assert.equal(heavy.changed, false);
  assert.equal(heavy.area, ringSumArea([scribble], [0]));
  // A smaller one fits the committed budget and not the live one.
  const small = scribble.slice(0, 200);
  assert.equal(netRegion([small], [0], { budget: COMMIT_WORK_BUDGET }).exact, true);
  const live = netRegion([small], [0], { budget: LIVE_WORK_BUDGET });
  assert.equal(live.exact, false);
  assert.equal(live.overBudget, true);
  assert.ok(LIVE_WORK_BUDGET < COMMIT_WORK_BUDGET);
});

test('the live preview of a heavy outline is the quick sum; the committed outline is measured', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const outline = [];
  for (let k = 0; k < 200; k++) outline.push({ x: rnd() * 3000, y: rnd() * 3000 });
  const live = vlakRegion(outline, undefined, { live: true });
  assert.equal(live.exact, false);
  assert.equal(vlakRegion(outline, undefined, { live: true }), live, 'kept for the next pointer move');
  const committed = vlakRegion(outline, undefined);
  assert.equal(committed.exact, true);
  assert.equal(committed.changed, true);
  // Once measured, the preview of the same outline shows the measured value.
  assert.equal(vlakRegion(outline, undefined, { live: true }), committed);
  // A plain shape is the same either way.
  const room = points([[0, 0], [12, 0], [12, 10], [0, 10]]);
  assert.equal(vlakRegion(room, undefined, { live: true }).area, 120);
  assert.equal(vlakRegion(room, undefined, { live: true }).exact, true);
});

test('a vertex that is not a number is left out, before the rings are given their roles', () => {
  const outer = points([[0, 0], [10, 0], [10, 10], [0, 10]]);
  const hole = [...points([[2, 2], [4, 2]]), { x: NaN, y: NaN }, ...points([[4, 4], [2, 4]])];
  assert.deepEqual(ringDepths([outer, hole]), [0, 1]);
  assert.equal(nettoVlakOppervlak(outer, [hole]), 96);
  assert.equal(nettoVlakOppervlak([...outer.slice(0, 2), { x: NaN, y: 5 }, ...outer.slice(2)], undefined), 100);
  // Before: the hole was read as a second part, 104.
  assert.notEqual(nettoVlakOppervlak(outer, [hole]), 104);
});

test('an outline with an infinite coordinate has no area and says so', () => {
  const outer = [...points([[0, 0], [10, 0]]), { x: Infinity, y: 5 }, ...points([[10, 10], [0, 10]])];
  const region = vlakRegion(outer, undefined);
  assert.equal(region.invalid, true);
  assert.equal(region.exact, false);
  assert.equal(region.area, 0);
  const inHole = vlakRegion(points([[0, 0], [10, 0], [10, 10], [0, 10]]), [[...points([[2, 2], [4, 2]]), { x: 3, y: -Infinity }]]);
  assert.equal(inHole.invalid, true);
});

test('the same cut-out or part entered twice counts once; a ring drawn onto the outline cuts it all away', () => {
  const outer = points([[0, 0], [10, 0], [10, 10], [0, 10]]);
  const hole = () => points([[2, 2], [4, 2], [4, 4], [2, 4]]);
  const part = () => points([[20, 0], [30, 0], [30, 10], [20, 10]]);
  assert.deepEqual(ringDepths([outer, hole(), hole()]), [0, 1, 1]);
  assert.equal(nettoVlakOppervlak(outer, [hole(), hole()]), 96);
  assert.deepEqual(ringDepths([outer, part(), part()]), [0, 0, 0]);
  assert.equal(nettoVlakOppervlak(outer, [part(), part()]), 200);
  // Three copies, and a copy drawn the other way round.
  assert.equal(nettoVlakOppervlak(outer, [hole(), hole().reverse(), hole()]), 96);
  assert.deepEqual(ringDepths([outer, outer.map((p) => ({ ...p }))]), [0, 1]);
  assert.equal(nettoVlakOppervlak(outer, [outer.map((p) => ({ ...p }))]), 0);
});

test('a ring at the centre of a star drawn in one stroke is a cut-out (R = 100, 10 * 10)', () => {
  const R = 100;
  const star = [0, 2, 4, 1, 3].map((k) => ({ x: R * Math.sin(2 * Math.PI * k / 5), y: R * Math.cos(2 * Math.PI * k / 5) }));
  const hole = points([[-5, -5], [5, -5], [5, 5], [-5, 5]]);
  assert.deepEqual(ringDepths([star, hole]), [0, 1]);
  const r = R * Math.sin(Math.PI / 10) / Math.cos(Math.PI / 5);
  const filled = 5 * R * r * Math.sin(Math.PI / 5);
  const region = vlakRegion(star, [hole]);
  const tol = Math.max(1e-7, region.tolerance);
  assert.ok(Math.abs(region.area - (filled - 100)) <= tol, `${region.area} != ${filled - 100}`);
  assert.ok(Math.abs(filled - 100 - 11125.70) < 0.005, 'the worked figure');
  assert.ok(Math.abs(region.area - (filled - 100 + 2 * tol)) > tol, 'control just outside');
  // Before: the hole was ignored (11225.70).
  assert.ok(Math.abs(region.area - filled) > 99);
});

test('the reason names every cause: an outline that crosses itself and overlaps another part', () => {
  const bow = points([[0, 0], [4, 4], [0, 4], [4, 0]]);
  const part = points([[1, 0], [9, 0], [9, 4], [1, 4]]);
  const region = netRegion([bow, part], [0, 0]);
  assert.equal(region.reason, `${REASON_SELF_CROSSING}+${REASON_OVERLAP_UNION}`);
  // The 8 * 4 part (32) plus what the bow tie has left of x = 1: the corner
  // (0,4) (1,3) (1,4) of its upper triangle and (0,0) (1,1) (1,0) of its
  // lower one, half a unit each.
  assert.ok(Math.abs(region.area - 33) <= 1e-9, String(region.area));
});

test('the canvas paints and hit-tests a heavy outline as drawn until it has been measured, then as measured', () => {
  let seed = 11;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const outline = [];
  for (let k = 0; k < 200; k++) outline.push({ x: rnd() * 3000, y: rnd() * 3000 });
  // Not measured yet: one ring, the outline itself.
  const drawn = ringenRichten(outline, undefined, { live: true });
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].points.length, 200);
  // Measured (as committing the shape, opening its file or a schedule does).
  const region = vlakRegion(outline, undefined);
  assert.equal(region.changed, true);
  const painted = ringenRichten(outline, undefined, { live: true });
  assert.ok(painted.length > 1, 'the region itself');
  let signed = 0;
  for (const ring of painted) signed += ringSumArea([ring.points], [0]) * (ring.additief ? 1 : -1);
  assert.ok(Math.abs(signed - region.area) <= Math.max(1e-6, region.tolerance), `${signed} vs ${region.area}`);
  // The saved appearance asks without the live budget and gets the region at once.
  const other = outline.map((p) => ({ ...p }));
  assert.ok(ringenRichten(other, undefined).length > 1);
  assert.equal(typeof puntInVlak(1500, 1500, outline, undefined, { live: true }), 'boolean');
});
