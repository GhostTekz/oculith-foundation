/**
 * Scale-from-measurement — pure calculation helpers for deriving a drawing
 * scale (1:N) from a distance measured on the page.
 *
 * The measured distance comes in app-space units (page pixels at scale=1,
 * which equal PDF points: 1 pt = 1/72 inch). The user supplies the real-world
 * length that distance represents (value + unit). From those two we compute
 * the scale denominator N such that the drawing is at 1:N.
 *
 * The scale that is stored is the exact one: a line calibrated as 2500 mm
 * reads 2500 mm afterwards. A round ratio close to it (1:98 for 1:98.43) is
 * only ever offered as a choice the user makes, with what the line would
 * read at it.
 *
 * Pure (scale-string.js is pure too), so the math is unit-tested directly
 * under Node.
 */

import { exactScaleString, ratioPointsPerUnit } from './scale-string.js';

// Millimetres per supported unit (matches pixelsPerUnitFor in scale-region.js).
export const MM_PER_UNIT = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

// PDF points → millimetres on paper (1 pt = 25.4/72 mm).
export function pointsToPaperMm(distancePts) {
  return distancePts * 25.4 / 72;
}

/**
 * Exact scale denominator N (real / paper) for a measured page distance.
 *
 * @param {number} distancePts  Measured distance in app-space units (PDF points).
 * @param {number} realValue    Real-world length the distance represents.
 * @param {string} realUnit     Unit of realValue: mm | cm | m | in | ft.
 * @returns {number|null}       Exact N (may be fractional), or null when invalid.
 */
export function computeScaleDenominator(distancePts, realValue, realUnit) {
  const d = Number(distancePts);
  const v = Number(realValue);
  const mmPerUnit = MM_PER_UNIT[realUnit];
  if (!isFinite(d) || d <= 0) return null;
  if (!isFinite(v) || v <= 0) return null;
  if (!mmPerUnit) return null;
  const paperMm = pointsToPaperMm(d);
  const realMm = v * mmPerUnit;
  return realMm / paperMm;
}

/**
 * The exact scale for a measured page distance, as the "1:N" string that
 * reads back as the same denominator. Null when the inputs are invalid.
 */
export function scaleStringFromMeasurement(distancePts, realValue, realUnit) {
  const n = computeScaleDenominator(distancePts, realValue, realUnit);
  return n === null ? null : exactScaleString(n);
}

// A round ratio is offered when the exact one is within this of it: picking
// two points by hand is not exact, and 1:99.7 is often a 1:100 drawing.
export const ROUND_OFFER_TOLERANCE = 0.005;

/**
 * The whole-number ratio near an exact denominator, or null when there is
 * none (or the denominator is that whole number already).
 */
export function roundDenominatorNear(n) {
  if (!isFinite(n) || n <= 0) return null;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded === n) return null;
  return Math.abs(n - rounded) / n <= ROUND_OFFER_TOLERANCE ? rounded : null;
}

/**
 * What the "Real length" dialog offers for a measured distance and the
 * typed real length:
 *   exact  the scale that is stored unless the user chooses otherwise: the
 *          measured distance reads the typed length at it;
 *   shown  the exact scale for reading (six significant digits);
 *   round  a round ratio close to the exact one, with what the measured
 *          distance reads at it (in the typed unit), or null. Never applied
 *          unless the user picks it.
 * Null when the inputs are invalid.
 * @returns {{exact:string, denominator:number, shown:string,
 *   round:{scaleString:string, denominator:number, reads:number}|null}|null}
 */
export function measuredScaleChoice(distancePts, realValue, realUnit) {
  const n = computeScaleDenominator(distancePts, realValue, realUnit);
  const exact = n === null ? null : exactScaleString(n);
  if (!exact) return null;
  const whole = roundDenominatorNear(n);
  const ppu = whole ? ratioPointsPerUnit(whole, realUnit) : null;
  return {
    exact, denominator: n, shown: `1:${Number(n.toPrecision(6))}`,
    round: ppu ? { scaleString: `1:${whole}`, denominator: whole, reads: Number(distancePts) / ppu } : null,
  };
}

/** The scale string Apply stores: the exact one, or the round one when chosen. */
export function chosenScaleString(choice, useRound) {
  if (!choice) return null;
  return useRound && choice.round ? choice.round.scaleString : choice.exact;
}
