// One drag of one pointer, from its pointerdown until it is released or the
// browser cancels it. Mouse, pen and touch all drag this way; a finger or pen
// in a WebView does not reliably send mousemove/mouseup.
//
// A mouse drag behaves as the old document mousemove/mouseup drags did: no
// pointer capture, so hover and click targets stay the same. A pen or touch
// pointer is captured by the element it went down on (where a touch pointer
// is implicitly captured anyway), so a tap still clicks a button inside a
// drag handle. The handle needs `touch-action: none`, or the browser takes
// the gesture as a scroll and cancels the pointer.

/**
 * @param {PointerEvent} down - the pointerdown that starts the drag
 * @param {object} [options]
 * @param {(e: PointerEvent) => void} [options.onMove] - each move of this pointer
 * @param {(e: PointerEvent, cancelled: boolean) => void} [options.onEnd] - once,
 *   on release (the pointerup) or on cancel (then the last known position:
 *   the last move, or the pointerdown)
 * @param {Element|null} [options.captureEl] - the element that captures a pen
 *   or touch pointer; defaults to `down.target`
 * @param {boolean} [options.preventMouseDown] - cancel the mousedown that a
 *   mouse sends after this pointerdown, as the old mousedown handler did
 *   (no text selection or focus change), without blocking other listeners
 * @param {Document} [options.doc] - the document to listen on
 * @returns {() => void} stops following the pointer without calling onEnd
 */
export function trackPointerDrag(down, options = {}) {
  const {
    onMove, onEnd, captureEl = /** @type {Element|null} */ (down.target),
    preventMouseDown = false, doc = document,
  } = options;
  const id = down.pointerId;
  const isMouse = down.pointerType === 'mouse';
  let active = true;
  let last = down;
  let captured = false;

  if (!isMouse && captureEl && typeof captureEl.setPointerCapture === 'function') {
    try { captureEl.setPointerCapture(id); captured = true; } catch { /* pointer already gone */ }
  }

  const blockMouseDown = (/** @type {Event} */ e) => e.preventDefault();
  const move = (/** @type {PointerEvent} */ e) => {
    if (!active || e.pointerId !== id) return;
    last = e;
    onMove?.(e);
  };
  const up = (/** @type {PointerEvent} */ e) => {
    if (e.pointerId === id) finish(e, false, true);
  };
  const cancel = (/** @type {PointerEvent} */ e) => {
    if (e.pointerId === id) finish(last, true, true);
  };

  function finish(/** @type {PointerEvent} */ e, /** @type {boolean} */ cancelled, /** @type {boolean} */ notify) {
    if (!active) return;
    active = false;
    doc.removeEventListener('pointermove', move);
    doc.removeEventListener('pointerup', up);
    doc.removeEventListener('pointercancel', cancel);
    doc.removeEventListener('mousedown', blockMouseDown, true);
    if (captured && captureEl) {
      captureEl.removeEventListener('lostpointercapture', cancel);
      try {
        if (captureEl.hasPointerCapture?.(id)) captureEl.releasePointerCapture(id);
      } catch { /* pointer already gone */ }
    }
    if (notify) onEnd?.(e, cancelled);
  }

  doc.addEventListener('pointermove', move);
  doc.addEventListener('pointerup', up);
  doc.addEventListener('pointercancel', cancel);
  if (preventMouseDown && isMouse) doc.addEventListener('mousedown', blockMouseDown, { capture: true, once: true });
  if (captured && captureEl) captureEl.addEventListener('lostpointercapture', cancel);

  return () => finish(last, true, false);
}
