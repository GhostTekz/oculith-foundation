// The Offset dialog's distance field without the UI: what it opens with.

import { parseLengthInUnit } from '../annotations/scale-entry.js';

const UNIT_MARK = { mm: ' mm', cm: ' cm', m: ' m', in: '"', ft: "'" };

/**
 * The distance the Offset dialog opens with: the last one typed, for the
 * unit of this sheet. The same unit gives the same number; another length
 * unit gives the same distance in it (12 in is 304.8 mm, by the one length
 * reader, scale-entry.js parseLengthInUnit); between a calibrated unit and
 * page points there is no such distance, so the field starts empty. The
 * number alone was offered before: 12 from a sheet in inches as 12 mm.
 * @param {{value:number, unit:string, calibrated:boolean}|null} last
 * @param {{unit:string, calibrated:boolean}} scale  offsetScaleOf() of the picked markup
 * @returns {number|null}
 */
export function offsetPrefill(last, scale) {
  if (!last || !(last.value > 0) || !scale) return null;
  const from = last.calibrated ? last.unit : 'pt';
  const to = scale.calibrated ? scale.unit : 'pt';
  if (from === to) return last.value;
  if (!UNIT_MARK[from] || !UNIT_MARK[to]) return null;
  // The number as text is read back as whole numbers and converted without
  // rounding on the way (0.13 in is 3.302 mm, not 3.3020000000000005).
  // String() writes a point, so the text is read with either mark.
  return parseLengthInUnit(`${last.value}${UNIT_MARK[from]}`, to, { decimal: 'either' });
}
