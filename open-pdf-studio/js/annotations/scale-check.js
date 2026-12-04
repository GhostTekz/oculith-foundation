// Checking a calibration against a second known dimension: after Set Scale
// was calibrated on two picked points, the user is asked to pick the ends of
// another dimension they know; the length the new scale gives it is shown
// next to the known one, with the error in per cent.

import { INCHES_PER_UNIT } from './scale-entry.js';

/**
 * The length a page scale gives a picked distance, in `unit`, and its error
 * against the known length (per cent, signed: + when the scale measures
 * long). Null when either is unusable.
 * @param {number} pickedPoints  the picked distance in PDF points
 * @param {{pixelsPerUnit:number, unit:string}} scale
 * @param {number} known  the known length, in `unit`
 * @param {string} unit
 */
export function scaleCheck(pickedPoints, scale, known, unit) {
  const ppu = Number(scale?.pixelsPerUnit);
  const from = INCHES_PER_UNIT[scale?.unit];
  const to = INCHES_PER_UNIT[unit];
  if (!(pickedPoints > 0) || !(ppu > 0) || !from || !to) return null;
  const measured = ((pickedPoints / ppu) * from) / to;
  if (!(known > 0)) return { measured, errorPct: null };
  return { measured, errorPct: ((measured - known) / known) * 100 };
}

/** Within this (per cent, either way) a check counts as good. */
export const SCALE_CHECK_GOOD_PCT = 1;
