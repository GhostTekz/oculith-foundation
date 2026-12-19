// Arc segments of a point list: the bulge of a point, 0 included.

import assert from 'node:assert/strict';
import test from 'node:test';
import { arcBulge, arcControlPoint, expandArcPoints, hasArcPoints, DEFAULT_ARC_BULGE } from './arc-points.js';

test('a bulge of 0 is kept; only a point without a usable bulge takes the default', () => {
  assert.equal(DEFAULT_ARC_BULGE, 0.3);
  assert.equal(arcBulge({ arc: true, bulge: 0 }), 0);
  assert.equal(arcBulge({ arc: true, bulge: -0.4 }), -0.4);
  assert.equal(arcBulge({ arc: true, bulge: 1e-17 }), 1e-17);
  for (const bulge of [undefined, null, NaN, Infinity, '0.5']) assert.equal(arcBulge({ arc: true, bulge }), 0.3);
  assert.equal(arcBulge({ arc: true }), 0.3);
});

test('the control point of a bulge-0 arc is the middle of the chord', () => {
  assert.deepEqual(arcControlPoint({ x: 0, y: 0 }, { x: 40, y: 20, arc: true, bulge: 0 }), { x: 20, y: 10 });
  // As it was read before: 0.3 of the chord off it.
  const cp = arcControlPoint({ x: 0, y: 0 }, { x: 40, y: 0, arc: true });
  assert.deepEqual(cp, { x: 20, y: 12 });
});

test('a bulge-0 arc expands to its end point alone, also on the closing edge', () => {
  const ring = [{ x: 0, y: 0, arc: true, bulge: 0 }, { x: 40, y: 0, arc: true, bulge: 0 }, { x: 40, y: 30 }];
  assert.equal(hasArcPoints(ring), true);
  assert.deepEqual(expandArcPoints(ring), [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }]);
  // A real arc still gives 16 steps, and 15 more on a curved closing edge.
  const curved = [{ x: 0, y: 0, arc: true, bulge: 0.2 }, { x: 40, y: 0, arc: true, bulge: 0.2 }, { x: 40, y: 30 }];
  assert.equal(expandArcPoints(curved).length, 1 + 16 + 1 + 15);
});
