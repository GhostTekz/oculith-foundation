// The number fields of the style-type editor without the UI: a typed line
// thickness or text height (millimetres, stored in points) and a hatch
// scale. An empty field or text that is no number stores nothing: it stored
// 0 for a thickness or text height, and 100 for a hatch scale, before.

import { isThousandsGroup, ratioToDouble, readDecimal, scaleRatio } from '../core/typed-decimal.js';
import { entryDecimalMark } from '../core/typed-number.js';

export const MM_TO_PT = 72 / 25.4;

/** A stored size in points as the field shows it: millimetres, two decimals, for reading only. */
export function shownMm(pt) {
  return Math.round(((pt || 0) / MM_TO_PT) * 100) / 100;
}

// A positive number read whole, as the fraction { n, d } of whole numbers it
// is (core/typed-decimal.js), or null. A thousands group written with the
// mark that is not the region's (1,000 where the mark is a point) is
// refused: read as a decimal it stored 1 mm for 1000.
function positive(text, decimal) {
  const s = String(text ?? '').trim();
  if (decimal !== 'either' && isThousandsGroup(s, decimal)) return null;
  const r = readDecimal(s);
  return r && r.n > 0n ? r : null;
}

/**
 * Typed millimetres as the points to store, or null when the text is no
 * size above zero. The points are not rounded to a hundredth: 0.35 mm stays
 * 0.35 mm (two decimals of a point made it 0.34925 mm). 1 mm is 720 / 254
 * points, worked out on whole numbers and rounded once.
 * `decimal`: the mark typed numbers are read with (entryDecimalMark).
 */
export function typedMmToPt(text, { decimal = entryDecimalMark() } = {}) {
  const mm = positive(text, decimal);
  if (!mm) return null;
  const pt = scaleRatio(mm, 720n, 254n);
  return ratioToDouble(pt.n, pt.d);
}

/** A typed hatch scale (percent), or null when the text is no number above zero. */
export function typedHatchScale(text, { decimal = entryDecimalMark() } = {}) {
  const r = positive(text, decimal);
  return r ? ratioToDouble(r.n, r.d) : null;
}
