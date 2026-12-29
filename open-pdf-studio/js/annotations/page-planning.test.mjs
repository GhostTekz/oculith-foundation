import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { afterEach } from 'node:test';
import { BUILT_IN, clearGround, clusterPoints, hullAround, largestCircle, nearestAreas, outOfReach, rectangleSpot, snapLine, tightRectangle } from './page-planning.js';
import { holds } from './page-overlay.js';
import { resetGeosStatus } from '../core/geos-engine.js';

// The cases the geometry engine is tested on (open-pdf-geos/tests/page_geometry.rs).
const CASES = JSON.parse(readFileSync(new URL('../../../open-pdf-geos/tests/planning-cases.json', import.meta.url), 'utf8'));
const near = (a, b, note, by = CASES.tolerance) => assert.ok(Math.abs(a - b) <= by, `${note}: ${a} is not ${b}`);

afterEach(() => resetGeosStatus());

test('the built-in routines give the worked answers the engine gives', async () => {
  for (const c of CASES.cluster) assert.deepEqual(await clusterPoints(c.points, c.reach, c.least), c.expected, c.name);
  for (const c of CASES.hull) {
    const got = await hullAround(c.points, c);
    near(got.area, c.area, c.name); near(got.perimeter, c.perimeter, c.name);
    assert.equal(got.faces.length, 1, c.name);
  }
  for (const c of CASES.nearest) (await nearestAreas(c.points, c)).forEach((part, i) => near(part.area, c.areas[i], c.name));
  for (const c of CASES.reach) near((await outOfReach(c, c.points, c.reach)).area, c.area, c.name);
  for (const c of CASES.clear) near((await clearGround(c, c.obstacles)).area, c.area, c.name);
  for (const [group, size, ask] of [
    ['circle', 'radius', (c) => largestCircle(c, c.obstacles, CASES.search)],
    ['rectangle', 'slack', (c) => rectangleSpot(c, c.obstacles, c, CASES.search)],
  ]) for (const c of CASES[group]) {
    const got = await ask(c);
    if (!c.expected) { assert.equal(got, null, c.name); continue; }
    near(got[size], c.expected[size], c.name, 2 * CASES.search);
    if (c.expected.x !== undefined) { near(got.x, c.expected.x, c.name, 2 * CASES.search); near(got.y, c.expected.y, c.name, 2 * CASES.search); }
    assert.equal(got.angle, c.expected.angle, c.name);
  }
  for (const c of CASES.tight) {
    const got = await tightRectangle(c.points);
    for (const key of ['length', 'width', 'angle']) near(got[key], c[key], `${c.name}, ${key}`);
    assert.equal(got.corners.length, 4, c.name);
  }
  for (const c of CASES.snap) assert.deepEqual(await snapLine(c.line, c.targets, c.reach), c.expected, c.name);
});

// A repeatable scatter.
const scatter = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('the parts nearest to each point add up to the room and hold what is nearest', async () => {
  const next = scatter(11);
  const room = { parts: [[[0, 0], [300, 0], [300, 120], [180, 120], [180, 240], [0, 240]]], holes: [[[60, 60], [90, 60], [90, 100], [60, 100]]] };
  for (let round = 0; round < 10; round++) {
    const points = Array.from({ length: 3 + round * 6 }, () => [next() * 320 - 10, next() * 260 - 10]);
    const parts = await nearestAreas(points, room);
    near(parts.reduce((sum, p) => sum + p.area, 0), 300 * 120 + 180 * 120 - 30 * 40, `round ${round}`, 1e-6);
    for (let k = 0; k < 40; k++) {
      const p = [next() * 300, next() * 240];
      const far = points.map(([x, y]) => Math.hypot(x - p[0], y - p[1])), nearest = far.indexOf(Math.min(...far));
      parts.forEach((part, i) => { if (i !== nearest && part.faces.some((f) => holds(f.shell, p))) assert.fail(`round ${round}: ${p} lies in the part of point ${i}, not ${nearest}`); });
    }
  }
});

test('a tight outline holds every point and is never larger than the convex one', async () => {
  const next = scatter(5);
  for (let round = 0; round < 20; round++) {
    const points = Array.from({ length: 4 + round * 5 }, () => [next() * 200, next() * 200]);
    const wide = await hullAround(points), tight = await hullAround(points, { tightness: 0.2 });
    assert.ok(tight.area <= wide.area + 1e-9 && tight.faces.length === 1, `round ${round}`);
    const grown = await hullAround(points, { tightness: 0.2, margin: 0.001 });
    for (const p of points) assert.ok(holds(grown.faces[0].shell, p), `round ${round}: ${p} lies outside`);
  }
  // Devices on a grid lie on shared circles: still one outline.
  const grid = Array.from({ length: 30 }, (_, i) => [(i % 6) * 10, Math.floor(i / 6) * 10]);
  near((await hullAround(grid, { tightness: 0 })).area, 50 * 40, 'grid');
});

test('a place found for a rectangle holds it, and one is found in every room a little larger', async () => {
  const next = scatter(23);
  for (let round = 0; round < 15; round++) {
    const room = { parts: [[[0, 0], [100, 0], [100, 60], [60, 60], [60, 100], [0, 100]]] };
    const boxes = Array.from({ length: 5 }, () => { const x = next() * 90, y = next() * 90, w = 2 + next() * 12; return [[x, y], [x + w, y], [x + w, y + w], [x, y + w]]; });
    const spot = await rectangleSpot(room, { rings: boxes, gap: 0.5 }, { length: 30, width: 12, angles: [0, 90, 30] });
    if (!spot) continue;
    const t = (spot.angle * Math.PI) / 180;
    const ring = [[15, 6], [-15, 6], [-15, -6], [15, -6]].map(([l, w]) => [spot.x + l * Math.cos(t) - w * Math.sin(t), spot.y + l * Math.sin(t) + w * Math.cos(t)]);
    for (const box of boxes) for (const p of box) assert.ok(!holds(ring, p), `round ${round}`);
    for (const p of ring) assert.ok(holds(room.parts[0], p) && !boxes.some((box) => holds(box, p)), `round ${round}`);
  }
  assert.ok(await rectangleSpot({ parts: [[[0, 0], [30.5, 0], [30.5, 12.5], [0, 12.5]]] }, {}, { length: 30, width: 12, angles: [0] }));
});

test('only the nearest of several targets pulls a corner', async () => {
  assert.deepEqual(await snapLine([[0, 0], [10, 0]], [[10.4, 0], [10.1, 0], [30, 30]], 1), [[0, 0], [10.1, 0]]);
  assert.deepEqual(await snapLine([[0, 0], [10, 0]], [[30, 30]], 1), [[0, 0], [10, 0]]);
});

test('input without an answer is refused', () => {
  const room = { parts: [[[0, 0], [4, 0], [4, 4], [0, 4]]] }, none = { rings: [], lines: [], gap: 0 };
  for (const [command, args] of [
    ['geos_cluster_points', { points: [[0, 0]], reach: 0, least: 2 }],
    ['geos_cluster_points', { points: [[NaN, 0]], reach: 1, least: 1 }],
    ['geos_hull', { points: [], tightness: null, margin: 1 }],
    ['geos_hull', { points: [[0, 0]], tightness: 2, margin: 1 }],
    ['geos_out_of_reach', { shape: room, points: [[0, 0]], reach: NaN }],
    ['geos_clear_ground', { shape: room, obstacles: { rings: [], lines: [[[1, 0], [1, 4]]], gap: 0 } }],
    ['geos_largest_circle', { shape: room, obstacles: none, tolerance: 0 }],
    ['geos_rectangle_spot', { shape: room, obstacles: none, length: 0, width: 1, angles: [0], tolerance: 0.1 }],
    ['geos_tight_rectangle', { points: [[1, 1], [1, 1]] }],
    ['geos_snap_line', { line: [[0, 0]], targets: [[0, 0]], reach: 1 }],
  ]) assert.throws(() => BUILT_IN[command](args), Error, command);
});
