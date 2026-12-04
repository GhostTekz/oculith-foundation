// A horizontal swipe between items (the photo viewer): the step it asks for.

/** -1 (back), 1 (forward) or 0: a swipe at least `min` px wide and mostly sideways (pure; tested). */
export function swipeStep(dx, dy, min = 60) {
  if (Math.abs(dx) < min || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}
