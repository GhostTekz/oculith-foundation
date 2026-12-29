import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { afterEach } from 'node:test';
import { centerlines } from './page-centerline.js';
import { resetGeosStatus } from '../core/geos-engine.js';

// The cases the geometry engine is tested on (open-pdf-geos/tests/page_geometry.rs).
const CASES = JSON.parse(readFileSync(new URL('../../../open-pdf-geos/tests/centerline-cases.json', import.meta.url), 'utf8'));
const near = (a, b, note, by = CASES.tolerance) => assert.ok(Math.abs(a - b) <= by, `${note}: ${a} is not ${b}`);

afterEach(() => resetGeosStatus());

test('the built-in routine gives the worked answers the engine gives', async () => {
  for (const c of CASES.cases) {
    const got = await centerlines(c);
    assert.equal(got.length, c.expected.length, c.name);
    got.forEach((line, i) => {
      const { points, width } = c.expected[i];
      assert.equal(line.points.length, points.length, c.name);
      line.points.forEach((p, k) => near(Math.hypot(p[0] - points[k][0], p[1] - points[k][1]), 0, c.name));
      near(line.length, points.reduce((sum, p, k) => sum + (k ? Math.hypot(p[0] - points[k - 1][0], p[1] - points[k - 1][1]) : 0), 0), c.name, 1e-3);
      if (width !== null) near(line.width, width, c.name);
    });
  }
});

test('a run at any angle has one middle line of its length', async () => {
  for (let step = 0; step < 60; step++) {
    const turn = step * 0.1047, long = 90 + step * 7, wide = 3 + (step % 9);
    const ring = [[0, 0], [long, 0], [long, wide], [0, wide]].map(([x, y]) => [700 + x * Math.cos(turn) - y * Math.sin(turn), 700 + x * Math.sin(turn) + y * Math.cos(turn)]);
    const got = await centerlines({ parts: [ring] });
    assert.equal(got.length, 1, `turn ${turn}`);
    assert.equal(got[0].points.length, 2, `turn ${turn}`);
    near(got[0].length, long, `turn ${turn}`);
    near(got[0].width, wide, `turn ${turn}`);
  }
});

test('a wide swept elbow keeps its curve', async () => {
  const steps = Array.from({ length: 17 }, (_, i) => (i / 16) * (Math.PI / 2));
  const arc = (r) => steps.map((t) => [50 + r * Math.sin(t), -r * Math.cos(t)]);
  const [line, ...rest] = await centerlines({ parts: [[[0, -35], ...arc(35), [85, 50], [75, 50], ...arc(25).reverse(), [0, -25]]] });
  assert.equal(rest.length, 0);
  assert.ok(line.points.length > 4, 'the bend has corners of its own');
  near(line.length, 100 + 15 * Math.PI, 'two straights of 50 and a quarter circle of radius 30', 0.5);
});

test('an outline with too much detail is refused in words', async () => {
  const comb = [];
  for (let i = 0; i < 4000; i++) comb.push([i, i % 2 ? 0 : 0.5]);
  comb.push([4000, 20], [0, 20]);
  await assert.rejects(centerlines({ parts: [comb.map(([x, y]) => [x, y])] , holes: Array.from({ length: 1000 }, (_, i) => [[i * 4 + 1, 5], [i * 4 + 3, 5], [i * 4 + 3, 7], [i * 4 + 1, 7]]) }), /too complex/);
});
