// A scale region's scale string ("1:100") and what it means in PDF units.
// Pure: used by the scale regions (scale-region.js) and by the reading of
// /VP viewports (pdf/viewports-vp.js), also in the pdf-lib worker.

// Parse "1:100" → 100 (the denominator of the drawing-to-world ratio)
export function parseScaleString(s) {
  if (!s) return null;
  const m = String(s).match(/^\s*1\s*[:/]\s*(\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const denom = parseFloat(m[1]);
  if (!Number.isFinite(denom) || denom <= 0) return null;
  return denom;
}

/**
 * "1:N" for a denominator, exactly: the shortest decimal that reads back as
 * the same number (parseScaleString(exactScaleString(n)) === n), so a
 * calibrated scale is stored as calibrated and not as a rounded ratio.
 * Null for a number a plain decimal cannot carry (not positive, not finite,
 * or so large or small that it prints with an exponent).
 * @param {number} denominator
 * @returns {string|null}
 */
export function exactScaleString(denominator) {
  const n = Number(denominator);
  if (!Number.isFinite(n) || n <= 0) return null;
  const text = String(n);
  return /^\d+(?:\.\d+)?$/.test(text) ? `1:${text}` : null;
}

/**
 * A stored scale string for reading only (the viewport badge, the viewport
 * list): six significant digits, "1:98.4252" for 1:98.4251968503937. Never
 * written back.
 */
export function shownScaleString(scaleString) {
  const n = parseScaleString(scaleString);
  return n ? `1:${Number(n.toPrecision(6))}` : String(scaleString ?? '');
}

// Inches per unit, the one table every scale path reads (scale-entry.js too).
export const INCHES_PER_UNIT = Object.freeze({ mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254, in: 1, ft: 12 });

/**
 * PDF points per unit at 1:`denominator` (1 pt = 1/72 in). The one formula
 * for a ratio scale, so the same ratio gives the same number whichever way
 * it was set (a scale string, the Set Scale ratio, a preset): 1:100 in mm is
 * 0.028346456692913385 everywhere.
 */
export function ratioPointsPerUnit(denominator, unit) {
  const n = Number(denominator);
  const inches = INCHES_PER_UNIT[unit];
  if (!inches || !Number.isFinite(n) || n <= 0) return null;
  const ppu = (72 * inches) / n;
  return Number.isFinite(ppu) && ppu > 0 ? ppu : null;
}

// Compute pixelsPerUnit for a scale region given its scaleString + units
// (PDF user units = 1/72 inch), by the one ratio formula above.
export function pixelsPerUnitFor(scaleString, units) {
  const denom = parseScaleString(scaleString);
  if (!denom || !['mm', 'cm', 'm', 'in', 'ft'].includes(units)) return null;
  return ratioPointsPerUnit(denom, units);
}
