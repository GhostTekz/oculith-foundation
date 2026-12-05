import test from 'node:test';
import assert from 'node:assert/strict';
import { pinchStep, panStep, doubleTap, bound, FITTED, MAX_SCALE } from './pinch-zoom.js';

const box = { width: 400, height: 300 };

test('two fingers spreading zoom in round their midpoint, within limits', () => {
  const z = pinchStep(FITTED, { x: -50, y: 0 }, { x: 50, y: 0 }, { x: -100, y: 0 }, { x: 100, y: 0 }, box);
  assert.equal(z.scale, 2);
  assert.deepEqual([z.x, z.y], [0, 0], 'centred pinch: no shift');
  const off = pinchStep(FITTED, { x: 50, y: 50 }, { x: 150, y: 50 }, { x: 0, y: 50 }, { x: 200, y: 50 }, box);
  // The image point under the midpoint (100, 50) stays under it: 100 = x + 100·2.
  assert.equal(off.scale, 2);
  assert.deepEqual([off.x, off.y], [-100, -50]);
  const huge = pinchStep(FITTED, { x: -1, y: 0 }, { x: 1, y: 0 }, { x: -500, y: 0 }, { x: 500, y: 0 }, box);
  assert.equal(huge.scale, MAX_SCALE);
  const small = pinchStep({ scale: 2, x: 0, y: 0 }, { x: -100, y: 0 }, { x: 100, y: 0 }, { x: -10, y: 0 }, { x: 10, y: 0 }, box);
  assert.deepEqual(small, FITTED, 'never below fitted');
});

test('a zoomed photo pans with one finger but never past its edge', () => {
  const z = { scale: 2, x: 0, y: 0 };
  assert.deepEqual(panStep(z, 50, -20, box), { scale: 2, x: 50, y: -20 });
  assert.deepEqual(panStep(z, 1000, 1000, box), { scale: 2, x: 200, y: 150 });
  assert.deepEqual(panStep(FITTED, 50, 50, box), FITTED, 'fitted: no pan (a swipe goes to the next photo)');
  assert.deepEqual(bound({ scale: 0.5, x: 9, y: 9 }, box), FITTED);
});

test('a double tap zooms in where it lands and back out', () => {
  const z = doubleTap(FITTED, { x: 100, y: 0 }, box);
  assert.equal(z.scale, 2.5);
  assert.equal(z.x, -150);
  assert.deepEqual(doubleTap(z, { x: 0, y: 0 }, box), FITTED);
});
