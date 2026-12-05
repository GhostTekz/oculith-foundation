// Typing on a tablet: where the text being typed can be seen while the
// on-screen keyboard is up, and the small decisions of the bar that sits on
// top of the keyboard (TextEntryBar.jsx). Pure: no DOM beyond what is passed
// in, so the node tests cover it. Desktop never calls any of it.
//
// The Android shell pads the WebView by the keyboard's height, so the window
// itself gets shorter; a WebView that keeps its size reports the keyboard
// through visualViewport instead. Both are read here.

/** Space kept between the text and the edge of what can be seen (dp). */
export const REVEAL_MARGIN_DP = 12;

/** Text sizes the bar steps through (pt), as the size list does. */
export const TEXT_SIZES = Object.freeze([6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72]);

/** Text colours the bar offers: black first, then the review colours. */
export const TEXT_COLORS = Object.freeze(['#000000', '#d32f2f', '#1565c0', '#2e7d32', '#ef6c00', '#6a1b9a']);

/**
 * The height the keyboard covers at the bottom of the layout viewport (0
 * when the window was resized for it, or with no keyboard).
 * @param {{ innerHeight:number, visualViewport?: { height:number, offsetTop:number } | null }} win
 */
export function keyboardInset(win) {
  const vv = win?.visualViewport;
  if (!vv || !(vv.height > 0)) return 0;
  // A pinch-zoomed page also has a short visual viewport; only a viewport
  // that ends above the window's bottom edge at scale 1 is a keyboard.
  if (vv.scale && Math.abs(vv.scale - 1) > 0.01) return 0;
  const inset = (win.innerHeight || 0) - (vv.offsetTop || 0) - vv.height;
  return inset > 1 ? Math.round(inset) : 0;
}

/**
 * The band of the window in which typed text can be seen: below `top` (the
 * bars above the sheet) and above the keyboard and the bar on top of it.
 * @returns {{ top:number, bottom:number }}
 */
export function visibleBand(win, { top = 0, barHeight = 0, margin = REVEAL_MARGIN_DP } = {}) {
  const bottom = (win?.innerHeight || 0) - keyboardInset(win) - barHeight - margin;
  const start = top + margin;
  return { top: start, bottom: Math.max(start, bottom) };
}

/**
 * How far the sheet must scroll to bring `rect` into `band`: positive
 * scrolls the content up. A box taller than the band shows its top edge, or
 * `caret` (a rect on the line being typed) when one is given.
 * @param {{ top:number, bottom:number }} rect
 * @param {{ top:number, bottom:number }} band
 * @param {{ top:number, bottom:number } | null} [caret]
 */
export function revealDelta(rect, band, caret = null) {
  if (!rect || !band) return 0;
  const room = band.bottom - band.top;
  let target = rect;
  if (rect.bottom - rect.top > room) {
    target = caret && caret.bottom - caret.top <= room ? caret : { top: rect.top, bottom: rect.top + room };
  }
  if (target.bottom > band.bottom) return Math.round(target.bottom - band.bottom);
  if (target.top < band.top) return Math.round(target.top - band.top);
  return 0;
}

/**
 * A floating note kept on screen: its left and top, moved the least that
 * puts all of it inside the band and the window's width.
 */
export function clampIntoBand(pos, size, band, width, margin = 8) {
  const maxX = Math.max(margin, width - size.w - margin);
  const maxY = Math.max(band.top, band.bottom - size.h);
  return {
    x: Math.round(Math.min(Math.max(pos.x, margin), maxX)),
    y: Math.round(Math.min(Math.max(pos.y, band.top), maxY)),
  };
}

/** The next text size up (dir > 0) or down from `size`. */
export function stepTextSize(size, dir) {
  const now = Number(size) || 12;
  if (dir > 0) return TEXT_SIZES.find((s) => s > now + 1e-6) ?? TEXT_SIZES.at(-1);
  return TEXT_SIZES.findLast((s) => s < now - 1e-6) ?? TEXT_SIZES[0];
}

/**
 * The keyboard for a length field. Feet and inches are typed with ' " and /
 * (12'-6", 1/4), which the number pad does not have; metric lengths are
 * plain decimals.
 */
export function lengthInputMode(unit) {
  return unit === 'ft' || unit === 'in' ? 'text' : 'decimal';
}

/**
 * The keyboard for a number field: digits only for a whole number that
 * cannot be negative, else the pad with a decimal point and a minus.
 * @param {{ step?: string|null, min?: string|null }} field
 */
export function numberInputMode({ step = null, min = null } = {}) {
  const whole = step != null && step !== '' && step !== 'any' && Number.isInteger(Number(step));
  const signed = min == null || min === '' || Number(min) < 0;
  return whole && !signed ? 'numeric' : 'decimal';
}
