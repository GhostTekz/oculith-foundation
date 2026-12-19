// The measured points of a Length, Polylength, Area or run (conduit, tray,
// wireway, pipe, duct) as coordinates, for exact entry in the Properties
// panel: its measured-points section on the desktop and the block at the top
// of the tablet's pane (solid/components/properties-panel/
// MeasuredPointsSection.jsx).
//
// - The points are those that are measured: a Length's are leaderStart and
//   leaderEnd (its startX/Y and endX/Y are the dimension line, offset from
//   them); without leaders (a dimension read from a file without them) the
//   dimension line's ends are the measured points.
// - A run's points are the corners that were clicked, as stored: its centre
//   line with elbows, its fittings and its totals are derived from them and
//   follow an entered point as they follow a dragged one. Its marks (pull
//   box, up, down) are kept by point number and stay on their points.
// - A coordinate is in the measurement's calibrated unit, from an origin in
//   page space (PDF points from the top left of the page, y down: the space
//   markups are stored in and the status bar shows).
// - An entered value is stored exactly: origin + value x points-per-unit,
//   never rounded to what is shown. Display rounding (formatCoord) is only
//   presentation.
//
// No app state here; the caller gives the scale ({ pixelsPerUnit, unit,
// precision }).

import { implicitPrecision, parsePrecision, formatFraction, formatFeetInches } from './measure-precision.js';
import { parseLengthInUnit } from './scale-entry.js';
import { entryDecimalMark } from '../core/typed-number.js';

export const MEASURED_POINT_TYPES = Object.freeze(['measureDistance', 'measurePerimeter', 'measureArea']);

const ok = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

/** Whether the markup's measured points can be entered (one per vertex). */
export function hasMeasuredPoints(ann) {
  if (!ann || !MEASURED_POINT_TYPES.includes(ann.type)) return false;
  return measuredPoints(ann).length >= 2;
}

const hasLeaders = (ann) => Number.isFinite(ann.leaderStartX) && Number.isFinite(ann.leaderStartY)
  && Number.isFinite(ann.leaderEndX) && Number.isFinite(ann.leaderEndY);

/** The measured points [{ x, y }] in page space. */
export function measuredPoints(ann) {
  if (!ann) return [];
  if (ann.type === 'measureDistance') {
    if (hasLeaders(ann)) return [{ x: ann.leaderStartX, y: ann.leaderStartY }, { x: ann.leaderEndX, y: ann.leaderEndY }];
    const a = { x: ann.startX, y: ann.startY };
    const b = { x: ann.endX, y: ann.endY };
    return ok(a) && ok(b) ? [a, b] : [];
  }
  if (Array.isArray(ann.points)) return ann.points.filter(ok).map((p) => ({ x: p.x, y: p.y }));
  return [];
}

/**
 * Move measured point `index` to exactly (x, y) in page space. A Length's
 * dimension line keeps its offset from the measured points (as dragging a
 * grip does); an area's or polylength's box follows its points. Arc fields
 * of a vertex stay. Values (length, area, label) are refreshed by the caller.
 * Returns false when there is no such point.
 */
export function placeMeasuredPoint(ann, index, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (ann?.type === 'measureDistance') {
    if (index !== 0 && index !== 1) return false;
    if (!hasLeaders(ann)) {
      if (index === 0) { ann.startX = x; ann.startY = y; } else { ann.endX = x; ann.endY = y; }
      return true;
    }
    // The dimension line's offset from the measured points, across them.
    const odx = ann.leaderEndX - ann.leaderStartX;
    const ody = ann.leaderEndY - ann.leaderStartY;
    const olen = Math.hypot(odx, ody) || 1;
    const perp = (ann.startX - ann.leaderStartX) * (-ody / olen) + (ann.startY - ann.leaderStartY) * (odx / olen);
    if (index === 0) { ann.leaderStartX = x; ann.leaderStartY = y; } else { ann.leaderEndX = x; ann.leaderEndY = y; }
    const ndx = ann.leaderEndX - ann.leaderStartX;
    const ndy = ann.leaderEndY - ann.leaderStartY;
    const nlen = Math.hypot(ndx, ndy) || 1;
    const px = -ndy / nlen;
    const py = ndx / nlen;
    ann.startX = ann.leaderStartX + perp * px;
    ann.startY = ann.leaderStartY + perp * py;
    ann.endX = ann.leaderEndX + perp * px;
    ann.endY = ann.leaderEndY + perp * py;
    return true;
  }
  if (!Array.isArray(ann?.points)) return false;
  // The index counts the valid vertices (as measuredPoints lists them).
  let seen = -1;
  const at = ann.points.findIndex((p) => ok(p) && ++seen === index);
  if (at < 0) return false;
  ann.points = ann.points.map((p, i) => (i === at ? { ...p, x, y } : p));
  const valid = ann.points.filter(ok);
  const xs = valid.map((p) => p.x);
  const ys = valid.map((p) => p.y);
  // The vertices' box; refreshMeasuredValue (transforms.js) widens it over arcs.
  ann.x = Math.min(...xs);
  ann.y = Math.min(...ys);
  ann.width = Math.max(...xs) - ann.x;
  ann.height = Math.max(...ys) - ann.y;
  return true;
}

// ── Units, steps and text ──────────────────────────────────────────────────

const DEFAULT_DECIMALS = { mm: 0, cm: 1, m: 2, pt: 2, px: 2 };

/**
 * The precision coordinates show at: the measurement's display precision
 * (its scale's, else feet-inches for an imperial unit, else the
 * measurement's own decimals, else the unit's default).
 */
export function coordPrecision(unit, scalePrecision, ownPrecision) {
  // Page points (no scale): as the uncalibrated label shows them.
  if (unit === 'pt' || unit === 'px') return DEFAULT_DECIMALS[unit];
  const p = implicitPrecision(scalePrecision, unit);
  if (p != null && parsePrecision(p, unit)) return p;
  if (Number.isInteger(ownPrecision) && ownPrecision >= 0 && ownPrecision <= 6) return ownPrecision;
  return DEFAULT_DECIMALS[unit] ?? 2;
}

/** One step of the − and + buttons in the unit: the smallest shown change. */
export function coordStep(unit, precision) {
  const p = parsePrecision(precision, unit);
  if (p?.kind === 'fraction') return 1 / p.denominator;
  if (p?.kind === 'feetInches') return unit === 'ft' ? 1 / (12 * p.denominator) : 1 / p.denominator;
  const decimals = p?.kind === 'decimal' ? p.decimals : (Number.isInteger(precision) ? precision : 2);
  return 10 ** -decimals;
}

/** A coordinate as shown: rounded to the precision, the unit left to the label. */
export function formatCoord(value, unit, precision) {
  if (!Number.isFinite(value)) return '';
  const p = parsePrecision(precision, unit);
  if (p?.kind === 'fraction') return `${formatFraction(value, p.denominator)}"`;
  if (p?.kind === 'feetInches') return formatFeetInches(unit === 'ft' ? value * 12 : value, p.denominator);
  const decimals = p?.kind === 'decimal' ? p.decimals : (Number.isInteger(precision) ? precision : 2);
  const s = value.toFixed(decimals);
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
}

/**
 * A typed coordinate in `unit`, or null: a length as every length field of
 * the properties reads it (scale-entry.js parseLengthInUnit: decimals, feet
 * and inches, a length with another unit converted, 12 6 in feet), with a
 * minus sign before the whole of it and 0 allowed. `decimal`: the user's
 * decimal mark; a thousands group (1,234 where the mark is a point) is
 * refused.
 */
export function parseCoord(text, unit, { decimal = entryDecimalMark() } = {}) {
  let s = String(text ?? '').trim().replace(/−/g, '-');
  if (!s) return null;
  let sign = 1;
  if (s[0] === '-') { sign = -1; s = s.slice(1).trim(); } else if (s[0] === '+') s = s.slice(1).trim();
  if (!s || s[0] === '-' || s[0] === '+') return null;
  const v = parseLengthInUnit(s, unit, { decimal, zero: true });
  return v == null ? null : (sign * v) || 0;
}

/** A page point as a coordinate from `origin` in units of `k` points each. */
export function toCoord(p, origin, k) {
  return { x: (p.x - origin.x) / k, y: (p.y - origin.y) / k };
}

/** One axis of a coordinate back to page space: exactly origin + value x k. */
export function fromCoord(value, originAxis, k) {
  return originAxis + value * k;
}
