// Pinch zoom and pan for a photo (the capture viewer): two fingers zoom
// round their midpoint, one finger pans a zoomed photo, a double tap toggles
// between fitted and 2.5×. Pure state steps, tested (pinch-zoom.test.mjs);
// the viewer applies { scale, x, y } as a CSS transform.

export const MIN_SCALE = 1;
export const MAX_SCALE = 6;
export const TAP_ZOOM = 2.5;

export const FITTED = Object.freeze({ scale: 1, x: 0, y: 0 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Keeps a zoomed photo covering its box: the offset may not show more than
 * the empty edge (`box` { width, height } is the fitted photo's size).
 */
export function bound(z, box) {
  const scale = clamp(z.scale, MIN_SCALE, MAX_SCALE);
  if (scale === 1 || !box) return { scale, x: 0, y: 0 };
  const mx = (box.width * (scale - 1)) / 2;
  const my = (box.height * (scale - 1)) / 2;
  return { scale, x: clamp(z.x, -mx, mx), y: clamp(z.y, -my, my) };
}

/**
 * A pinch step: from `start` (the zoom when the two fingers came down) with
 * the fingers' first and current positions (`a0`, `b0` → `a1`, `b1`, offsets
 * from the box centre). The point under the first midpoint stays under the
 * current midpoint.
 */
export function pinchStep(start, a0, b0, a1, b1, box) {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y) || 1;
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const scale = clamp(start.scale * (d1 / d0), MIN_SCALE, MAX_SCALE);
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  // The image point under m0: (m0 - start.offset) / start.scale.
  const px = (m0.x - start.x) / start.scale;
  const py = (m0.y - start.y) / start.scale;
  return bound({ scale, x: m1.x - px * scale, y: m1.y - py * scale }, box);
}

/** A one-finger pan of a zoomed photo by (dx, dy). */
export function panStep(start, dx, dy, box) {
  if (start.scale <= 1) return FITTED;
  return bound({ scale: start.scale, x: start.x + dx, y: start.y + dy }, box);
}

/** A double tap at `p` (offset from the box centre): zoom in there, or back to fitted. */
export function doubleTap(z, p, box) {
  if (z.scale > 1) return FITTED;
  return bound({ scale: TAP_ZOOM, x: -p.x * (TAP_ZOOM - 1), y: -p.y * (TAP_ZOOM - 1) }, box);
}
