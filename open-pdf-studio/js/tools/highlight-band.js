// A highlight swiped along a line of a drawing (the way a highlighter pen is
// used) has next to no height: as a box it would be invisible. Such a thin
// drag becomes a band of highlighter width centred on the swipe.

/** Below this (pt) a side of the drag is a swipe, not a box. */
export const HIGHLIGHT_THIN_PT = 4;
/** The width of the band a swipe makes (pt). */
export const HIGHLIGHT_BAND_PT = 12;

/** The highlight box {x, y, width, height} for a drag from (x0, y0) to (x1, y1). */
export function highlightBox(x0, y0, x1, y1, { thin = HIGHLIGHT_THIN_PT, band = HIGHLIGHT_BAND_PT } = {}) {
  let x = Math.min(x0, x1), y = Math.min(y0, y1);
  let width = Math.abs(x1 - x0), height = Math.abs(y1 - y0);
  if (Math.max(width, height) < band) return { x, y, width, height }; // a click or a tiny drag
  if (height < thin) { y += height / 2 - band / 2; height = band; }
  else if (width < thin) { x += width / 2 - band / 2; width = band; }
  return { x, y, width, height };
}
