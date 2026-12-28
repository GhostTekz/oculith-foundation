import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { afterEach } from 'node:test';
import { BUILT_IN, bufferAround, corridor, holds, lineCuts, locatePoints, nodeLines, overlapsWith, splitShapes } from './page-overlay.js';
import { loadGeosStatus, resetGeosStatus } from '../core/geos-engine.js';

// The cases the geometry engine is tested on (open-pdf-geos/tests/page_geometry.rs).
const CASES = JSON.parse(readFileSync(new URL('../../../open-pdf-geos/tests/overlay-cases.json', import.meta.url), 'utf8'));
const near = (a, b, note) => assert.ok(Math.abs(a - b) <= CASES.tolerance, `${note}: ${a} is not ${b}`);
const square = [[0, 0], [10, 0], [10, 10], [0, 10]];

afterEach(() => resetGeosStatus());

test('the built-in routines give the worked answers the engine gives', async () => {
  for (const c of CASES.locate) assert.deepEqual(await locatePoints([c.ring], c.points), [c.expected], c.name);
  for (const c of CASES.split) {
    const got = await splitShapes(c.shapes, c.layers);
    assert.deepEqual(got.map((p) => p.zones), c.expected.map((p) => p.zones), c.name);
    got.forEach((p, i) => near(p.area, c.expected[i].area, c.name));
  }
  for (const c of CASES.corridor) {
    const got = await corridor(c.segments, c.width, c.extra);
    near(got.area, c.area, c.name); near(got.perimeter, c.perimeter, c.name);
    assert.equal(got.faces.length, 1, c.name);
  }
  for (const c of CASES.buffer) {
    const got = await bufferAround(c, c.distance);
    near(got.area, c.area, c.name); near(got.perimeter, c.perimeter, c.name);
  }
  for (const c of CASES.overlaps) {
    const got = await overlapsWith(c, c.items);
    got.forEach((hit, i) => {
      near(hit.area, c.expected[i].area, c.name); near(hit.length, c.expected[i].length, c.name);
      assert.equal(!!hit.at, c.expected[i].area > 0 || c.expected[i].length > 0, c.name);
      if (hit.at) assert.ok(holds(c.parts[0], hit.at), `${c.name}: the point lies in the shape`);
    });
  }
  for (const c of CASES.node) {
    const got = await nodeLines(c.lines);
    assert.equal(got.length, c.count, c.name);
    const ends = got.flatMap((line) => [line[0], line.at(-1)]);
    const single = ends.filter((p) => ends.filter((q) => q[0] === p[0] && q[1] === p[1]).length === 1).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(single, c.ends, c.name);
  }
});

test('the pieces of a split always add up to the shape, whatever the outlines do', async () => {
  // A repeatable scatter of overlapping, self-crossing and touching outlines.
  let seed = 7;
  const next = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let round = 0; round < 40; round++) {
    const ring = () => Array.from({ length: 4 + Math.floor(next() * 4) }, () => [Math.round(next() * 40) * 5, Math.round(next() * 40) * 5]);
    const shape = { parts: [[[20, 20], [180, 25], [170, 180], [30, 170]]], holes: [[[80, 80], [120, 80], [120, 120], [80, 120]]] };
    const whole = (await splitShapes([shape], []))[0].area;
    const pieces = await splitShapes([shape], [[ring(), ring(), ring()], [ring(), ring()]]);
    const sum = pieces.reduce((s, p) => s + p.area, 0);
    assert.ok(Math.abs(sum - whole) < 1e-4, `round ${round}: ${sum} is not ${whole}`);
  }
});

test('a line is cut where it meets an outline, through a corner once and along an edge at its corners', () => {
  assert.deepEqual(lineCuts([-10, 5], [20, 5], [square]).map((t) => Math.round(t * 30 - 10)), [0, 10]);
  assert.deepEqual(lineCuts([-10, -10], [20, 20], [square]).map((t) => Math.round(t * 30 - 10)), [0, 10]);
  assert.deepEqual(lineCuts([-10, 0], [20, 0], [square]).map((t) => Math.round(t * 30 - 10)), [0, 10]);
  assert.deepEqual(lineCuts([1, 1], [9, 9], [square]), []);
});

test('the engine is asked when it is active, and the built-in routine answers when it fails', async () => {
  const calls = [];
  globalThis.window = { __TAURI__: { core: { invoke: async (command, args) => {
    calls.push([command, args]);
    if (command === 'geos_locate_points') return [[true]];
    throw new Error('GEOSUnaryUnion_r failed');
  } } } };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await loadGeosStatus(async () => ({ active: true, version: '3.14.1' }));
    assert.deepEqual(await locatePoints([square], [[99, 99]]), [[true]], "the engine's answer is used");
    assert.equal((await corridor([[[0, 0], [10, 0]]], 2)).area, 20);
    assert.deepEqual(calls.map(([c]) => c), ['geos_locate_points', 'geos_corridor']);
    assert.deepEqual(calls[1][1], { segments: [[[0, 0], [10, 0]]], width: 2, extra: [] });
  } finally { console.warn = warn; delete globalThis.window; }
});

test('input without an answer is refused, never measured as zero', async () => {
  await assert.rejects(corridor([[[0, 0], [10, 0]]], 0));
  await assert.rejects(corridor([], 2));
  await assert.rejects(corridor([[[1, 1], [1, 1]]], 2));
  await assert.rejects(bufferAround({ rings: [square] }, -1));
  await assert.rejects(splitShapes([{ parts: [[[0, 0], [NaN, 1], [2, 2]]] }], []));
  assert.throws(() => BUILT_IN.geos_node_lines({ lines: [[[0, 0]]] }));
});
