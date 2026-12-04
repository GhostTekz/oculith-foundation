// An arc length measurement (a measurePerimeter of kind 'arc') stores its arc
// as ARC_SEGMENTS + 1 points. Its grips are the three points that define it:
// start, middle and end. Dragging one redraws the arc through the three, so
// the arc stays an arc; the points between are not grips of their own.

import { densifyArc } from './measure-extras.js';

const isArc = (ann) => ann?.type === 'measurePerimeter' && ann.measureKind === 'arc'
  && Array.isArray(ann.points) && ann.points.length >= 3;

/** The point indices that get a grip, or null when every point does. */
export function arcGripIndices(ann) {
  if (!isArc(ann)) return null;
  const n = ann.points.length;
  return [0, Math.floor(n / 2), n - 1];
}

/**
 * The arc's points after its grip `index` moved by (dx, dy), or null when
 * this is not an arc grip (the caller moves the single point).
 */
export function arcAfterGrip(original, index, dx, dy) {
  const grips = arcGripIndices(original);
  if (!grips || !grips.includes(index)) return null;
  const pts = original.points;
  const [a, m, b] = grips.map((i) => ({ x: pts[i].x, y: pts[i].y }));
  const moved = (p) => ({ x: p.x + dx, y: p.y + dy });
  const start = index === grips[0] ? moved(a) : a;
  const through = index === grips[1] ? moved(m) : m;
  const end = index === grips[2] ? moved(b) : b;
  return densifyArc(start, through, end, pts.length - 1) || null;
}
