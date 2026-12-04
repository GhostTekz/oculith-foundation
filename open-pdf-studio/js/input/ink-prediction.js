// The pen's predicted ink: a short tail from the pen's last real position
// through the browser's predicted positions (PointerEvent.getPredictedEvents),
// drawn on its own transparent layer above the page and cleared on every
// event. It only hides a little of the input latency: the predicted points
// are never added to the stroke, so nothing predicted is ever saved.
//
// The layer asks for a desynchronized 2D context (low-latency, may tear),
// which is safe here because the layer holds only this short-lived tail;
// the markup canvas itself stays a normal, synchronized canvas.

let layer = null;
let ctx2d = null;
let shown = false;

function ensureLayer() {
  if (layer && layer.isConnected) return true;
  if (typeof document === 'undefined') return false;
  layer = document.createElement('canvas');
  layer.className = 'ink-prediction-layer';
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed', left: '0', top: '0', width: '0', height: '0',
    pointerEvents: 'none', zIndex: '5', display: 'none',
  });
  document.body.appendChild(layer);
  try { ctx2d = layer.getContext('2d', { desynchronized: true }); } catch { ctx2d = null; }
  if (!ctx2d) ctx2d = layer.getContext('2d');
  return !!ctx2d;
}

/** Remove the predicted tail. */
export function clearInkPrediction() {
  if (!shown || !layer) return;
  shown = false;
  ctx2d?.clearRect(0, 0, layer.width, layer.height);
  layer.style.display = 'none';
}

/**
 * Draw the tail for a pen pointermove over `surface` (the markup canvas).
 * @param {PointerEvent} e
 * @param {Element} surface
 * @param {{color?: string, width?: number, alpha?: number}} style  CSS px width
 */
export function showInkPrediction(e, surface, style) {
  const predicted = typeof e.getPredictedEvents === 'function' ? e.getPredictedEvents() : null;
  if (!predicted || !predicted.length || !surface || !style) { clearInkPrediction(); return; }
  if (!ensureLayer()) return;
  const r = surface.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) { clearInkPrediction(); return; }
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (layer.width !== w || layer.height !== h) { layer.width = w; layer.height = h; }
  Object.assign(layer.style, {
    left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, display: 'block',
  });
  const c = ctx2d;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, r.width, r.height);
  // Clip to the page area so the tail never paints outside the sheet.
  c.save();
  c.beginPath();
  c.rect(0, 0, r.width, r.height);
  c.clip();
  c.strokeStyle = style.color || '#000';
  c.lineWidth = Math.max(0.5, style.width || 1);
  c.globalAlpha = style.alpha ?? 1;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(e.clientX - r.left, e.clientY - r.top);
  for (const p of predicted) c.lineTo(p.clientX - r.left, p.clientY - r.top);
  c.stroke();
  c.restore();
  shown = true;
}
