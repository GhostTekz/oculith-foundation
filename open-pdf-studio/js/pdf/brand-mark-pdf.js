// The Oculith mark (the monolith with its eye, branding/oculith-logo.svg) on
// a pdf-lib page, for the footer of the reports the app writes. The eye is
// cut out, as in the logo: what is behind the mark shows through it.

import { rgb } from 'pdf-lib';

// The logo's path, moved to start at 0,0 (it spans 212 x 332 units). pdf-lib
// fills paths non-zero, so the eye runs the other way round the slab: a hole.
const MARK = 'M18,0 H194 Q212,0 212,18 V314 Q212,332 194,332 H18 Q0,332 0,314 V18 Q0,0 18,0 Z '
  + 'M106,56 Q14,166 106,276 Q198,166 106,56 Z '
  + 'M86,166 A20,20 0 1,0 126,166 A20,20 0 1,0 86,166 Z';
const W = 212, H = 332;
const ORANGE = rgb(0xf2 / 255, 0x6b / 255, 0x1f / 255);

/**
 * Draw the mark with its bottom-left corner at (x, y) in PDF points, `size`
 * points tall. Returns its width, for placing text after it.
 */
export function drawBrandMark(page, x, y, size = 10) {
  const scale = size / H;
  page.drawSvgPath(MARK, { x, y: y + size, scale, color: ORANGE, borderWidth: 0 });
  return W * scale;
}
