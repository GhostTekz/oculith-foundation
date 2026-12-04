// An arc length has three grips (start, middle, end); a grip drag redraws
// the arc through them (arc-grips.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { arcGripIndices, arcAfterGrip } from './arc-grips.js';
import { densifyArc, arcOfPoints } from './measure-extras.js';

const arc = () => ({ type: 'measurePerimeter', measureKind: 'arc',
  points: densifyArc({ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }, 32) });

test('only start, middle and end are grips of an arc', () => {
  assert.deepEqual(arcGripIndices(arc()), [0, 16, 32]);
  assert.equal(arcGripIndices({ type: 'measurePerimeter', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }] }), null);
  assert.equal(arcGripIndices({ type: 'polyline', measureKind: 'arc', points: arc().points }), null);
});

test('moving the end grip keeps an arc through the other two grips', () => {
  const a = arc();
  const pts = arcAfterGrip(a, 32, 20, 10);
  assert.equal(pts.length, 33);
  assert.deepEqual(pts[0], { x: 0, y: 0 });
  assert.deepEqual(pts[32], { x: 120, y: 10 });
  const c = arcOfPoints(pts);
  for (const p of pts) assert.ok(Math.abs(Math.hypot(p.x - c.cx, p.y - c.cy) - c.r) < 1e-6, 'every point on one circle');
});

test('a point between the grips is not a grip', () => {
  assert.equal(arcAfterGrip(arc(), 5, 10, 10), null);
});
