// Which markups an earlier area rule measured differently, from geometry
// alone, and what state an area's number is in. No scale, no document: page
// units squared.
//
// Markups with an area:
//   * measureArea: stores its value (measureValue, in the scale's unit);
//   * filledArea, polygon and cloudPolyline: store none; the schedules read
//     their area from the geometry each time.
// The earlier rules (area-region.js, vlak-ringen.js earlierAreas):
//   * ring sum: parts added and cut-outs subtracted ring by ring, with
//     even-odd nesting and two rings on the same ground each nested in the
//     other;
//   * flat union (a build with the native engine): an island inside a
//     cut-out lost;
//   * a regular polygon kept as a box: the box.

import { unwrap } from 'solid-js/store';
import { vlakRegion, earlierAreas, engineTotal } from './vlak-ringen.js';
import { veelhoekGrondvorm } from '../pdf/saver/veelhoek-grondvorm.js';

/** The rule a value written today follows; written beside it in the file. */
export const AREA_RULE = 2;

export const REASON_POLYGON_BOX = 'polygon-bounding-box';

/** The mark in front of an area that is only approximately measured. */
export const APPROXIMATE_MARK = '\u2248 ';

const SHAPES = new Set(['filledArea', 'polygon', 'cloudPolyline']);

const hasRing = (ann) => Array.isArray(ann?.points) && ann.points.length >= 3;

/** A regular polygon kept as its box and a side count (no points of its own). */
export function isBoxPolygon(ann) {
  return !!ann && ann.type === 'polygon' && !hasRing(ann)
    && [ann.x, ann.y, ann.width, ann.height].every(Number.isFinite)
    && Math.abs(ann.width) > 0 && Math.abs(ann.height) > 0;
}

/** Whether the markup is one whose area the schedules read from geometry. */
export function isAreaShape(ann) {
  return !!ann && SHAPES.has(ann.type) && !ann.extMeasure && (hasRing(ann) || isBoxPolygon(ann));
}

/** Today's area of a shape in page units squared (null when it has none). */
export function shapePixelArea(ann) {
  if (!isAreaShape(ann)) return null;
  // The desktop engine's total, where it measured an outline the built-in
  // routine could not (quantities/categories.js reads the same).
  const engine = engineTotal(ann);
  if (engine !== null) return engine;
  if (hasRing(ann)) return vlakRegion(ann.points, ann.holes).area;
  const ring = veelhoekGrondvorm(ann);
  return ring.length >= 3 ? vlakRegion(ring, undefined).area : null;
}

/**
 * How the earlier rules read this markup's geometry, or null when they read
 * it as today's rule does (then nothing about it is ever flagged).
 *   current     today's area, page units squared
 *   candidates  [{ reason, area }]: each earlier total that differs
 *   tolerance   the arithmetic bound the comparison used
 */
export function earlierReading(ann) {
  if (!ann || ann.extMeasure) return null;
  if (isBoxPolygon(ann)) {
    const current = shapePixelArea(ann);
    const box = Math.abs(ann.width * ann.height);
    if (!(current > 0) || Math.abs(box - current) <= 1e-9 * box) return null;
    return { current, candidates: [{ reason: REASON_POLYGON_BOX, area: box }], tolerance: 1e-9 * box };
  }
  if (!hasRing(ann) || (ann.type !== 'measureArea' && !SHAPES.has(ann.type))) return null;
  const region = vlakRegion(ann.points, ann.holes);
  // An outline that cannot be measured exactly has no corrected value to
  // compare. One or two rings that meet nowhere were read the same by every
  // rule (an island lost inside a cut-out takes three).
  if (!region.exact) return null;
  if (region.plain && (ann.holes?.length || 0) < 2) return null;
  const earlier = earlierAreas(ann.points, ann.holes);
  const tolerance = Math.max(region.tolerance, earlier.tolerance);
  const candidates = [];
  if (Math.abs(earlier.sum - region.area) > tolerance) {
    const reasons = region.reason ? region.reason.split('+') : [];
    if (earlier.rolesChanged) reasons.push(earlier.rolesReason);
    candidates.push({ reason: reasons.join('+') || earlier.rolesReason, area: earlier.sum });
  }
  if (Number.isFinite(earlier.flat) && Math.abs(earlier.flat - region.area) > tolerance
      && !candidates.some((c) => Math.abs(c.area - earlier.flat) <= tolerance)) {
    candidates.push({ reason: earlier.flatReason, area: earlier.flat });
  }
  return candidates.length ? { current: region.area, candidates, tolerance } : null;
}

// ── Whose number is it? ─────────────────────────────────────────────────────
// A number read from a file is taken to be an earlier rule's until
// something says otherwise: the file's own note (/OPS_AreaRuleV1, model
// `areaVouch`), the review when the file is read, or a recalculation. Kept
// beside the models, not on them: nothing about a markup changes because
// it was looked at.

const checked = new WeakSet();
const rawOf = (ann) => (ann && typeof ann === 'object' ? unwrap(ann) : ann);

/** This markup's number is today's rule's (reviewed, or recalculated). */
export function markAreaChecked(ann) {
  const raw = rawOf(ann);
  if (raw && typeof raw === 'object') checked.add(raw);
}

const sameNumber = (a, b) => Number.isFinite(a) && Number.isFinite(b)
  && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * The earlier reading of a markup whose number may still be an earlier
 * rule's: it was read from a file (`pdfSource`), the file does not vouch
 * for `value` (the number it holds now), nothing has checked or
 * recalculated it since, and the earlier rules read its outline
 * differently. Else null.
 */
export function suspectReading(ann, value) {
  if (!ann || !ann.pdfSource || checked.has(rawOf(ann))) return null;
  if (sameNumber(ann.areaVouch, value)) return null;
  return earlierReading(ann);
}

// ── A number measured over another outline ──────────────────────────────────
// A measured area can hold a number that was measured over another outline
// than the one its file holds. Where the file itself shows that, the model
// carries `outlineNote`: { reason, value } (memory, and /OPS_OutlineNoteV1
// while it is open). The one case a file shows:
//   curve-stale   the curve kept in /OPS_CurveV1 no longer fits the polygon
//                 in the file: the outline was changed where the key is not
//                 known (pdf/saver/area-arcs.js measuredAreaRings), and the
//                 number may still be the curve's.
// `slack` (page units squared, optional): how far the area of the polygon in
// the file can lie from the area it had before its coordinates were rounded
// to the decimals the file holds (pdf/saver/area-arcs.js roundingSlack).
// The note speaks for `value` only, the stored number it was read beside.
// It says where to look, never what the number should be: an area whose
// number is the area of its outline is passed by whatever its note says
// (measurement.js reviewStoredAreas).

export const REASON_CURVE_STALE = 'curve-stale';
const OUTLINE_REASONS = new Set([REASON_CURVE_STALE]);

/** A well-formed outline note, or null. */
export function normalizeOutlineNote(note) {
  if (!note || typeof note !== 'object') return null;
  if (!OUTLINE_REASONS.has(note.reason) || !Number.isFinite(note.value)) return null;
  return { reason: note.reason, value: note.value, ...(Number.isFinite(note.slack) && note.slack > 0 ? { slack: note.slack } : {}) };
}

/**
 * The outline note of a measured area while it is still open: read from a
 * file and about the number the area holds now. Else null. The review and
 * a recalculation close a note by taking it off the markup, so the state
 * travels with the markup's own data: undoing the recalculation brings the
 * filed number back with its note, and a snapshot made after the note was
 * closed does not re-open it.
 */
export function unsettledOutline(ann) {
  if (!ann || ann.type !== 'measureArea' || ann.extMeasure || !ann.pdfSource) return null;
  const note = normalizeOutlineNote(ann.outlineNote);
  return note && sameNumber(note.value, ann.measureValue) ? note : null;
}

/**
 * The state of an area's number, from its outline:
 *   'invalid'      a coordinate is infinite: there is no area
 *   'approximate'  the outline could not be measured exactly (the polygon
 *                  boolean failed, or the outline is too heavy): the number
 *                  is the sum of its rings
 *   null           measured exactly
 */
export function areaState(ann) {
  if (!ann || ann.extMeasure || !hasRing(ann)) return null;
  if (ann.type !== 'measureArea' && !SHAPES.has(ann.type)) return null;
  const region = vlakRegion(ann.points, ann.holes);
  if (region.invalid) return 'invalid';
  // The desktop engine measured what the built-in routine could not.
  if (!region.exact && engineTotal(ann) !== null) return null;
  return region.exact ? null : 'approximate';
}
