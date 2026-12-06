// Entering a measured point exactly: what the measured-points section of the
// Properties panel does with a typed or stepped coordinate, on the desktop
// and on the tablet alike (solid/components/properties-panel/
// MeasuredPointsSection.jsx). The geometry is measured-points.js; this adds
// the drawing's scale and the undo step.
//
// Reading a markup's points changes nothing: a point is written only by an
// entry, and then only the point entered (the other coordinate, the other
// points and everything else of the markup stay as stored).

import { getMeasureScale, measurementScaleOf } from './measurement.js';
import { measuredPoints, placeMeasuredPoint, coordPrecision, coordStep, parseCoord, fromCoord } from './measured-points.js';
import { refreshMeasuredValue } from './transforms.js';
import { cloneAnnotation } from './factory.js';
import { recordModify } from '../core/undo-manager.js';

/** The scale a measurement's coordinates are in: { k (points per unit), unit, precision }. */
export function coordScale(a) {
  if (a.type === 'measureDistance' && Number(a.measureScale) > 0) {
    // A dimension with a scale of its own (value = points x measureScale).
    return { k: 1 / Number(a.measureScale), unit: a.measureUnit || 'mm', precision: coordPrecision(a.measureUnit || 'mm', undefined, a.measurePrecision) };
  }
  const sc = measurementScaleOf(a)?.scale || getMeasureScale(a.page);
  const calibrated = sc && sc.calibrated !== false && sc.pixelsPerUnit > 0;
  const unit = calibrated ? sc.unit : 'pt';
  const k = calibrated ? sc.pixelsPerUnit : 1;
  return { k, unit, precision: coordPrecision(unit, calibrated ? sc.precision : undefined, a.measurePrecision) };
}

/**
 * Move measured point `i` of `a` so that its `axis` ('x' or 'y') is exactly
 * `value` (page space), as one undo step, with the measurement's value,
 * label and (for a run) its fittings and totals refreshed as a grip drag
 * leaves them. Returns whether the point moved: not when the markup is
 * locked, the value is no number, there is no such point, or it is there
 * already.
 */
export function moveMeasuredPoint(a, i, axis, value) {
  if (!a || a.locked || !Number.isFinite(value) || (axis !== 'x' && axis !== 'y')) return false;
  const p = measuredPoints(a)[i];
  if (!p) return false;
  const next = { ...p, [axis]: value };
  if (next.x === p.x && next.y === p.y) return false;
  const before = cloneAnnotation(a);
  if (!placeMeasuredPoint(a, i, next.x, next.y)) return false;
  refreshMeasuredValue(a);
  recordModify(a.id, before, a);
  return true;
}

/**
 * What typing `text` into the `axis` field of point `i` does: the text is
 * read in the scale's unit (decimals with a point or a comma, or feet and
 * inches), counted from `origin` (page space), and the point stored exactly
 * there. Returns whether the point moved; false also for text that is no
 * coordinate.
 */
export function enterMeasuredPoint(a, i, axis, text, origin = { x: 0, y: 0 }) {
  if (!a) return false;
  const sc = coordScale(a);
  const v = parseCoord(text, sc.unit);
  if (v == null) return false;
  return moveMeasuredPoint(a, i, axis, fromCoord(v, origin[axis], sc.k));
}

/**
 * The stored value `n` shown steps from `base` along an axis (the - and +
 * buttons, the arrow keys): counted from the value where the stepping began,
 * so stepping back gives that value again exactly.
 */
export function steppedCoord(a, base, n) {
  if (n === 0) return base;
  const sc = coordScale(a);
  return base + n * coordStep(sc.unit, sc.precision) * sc.k;
}
