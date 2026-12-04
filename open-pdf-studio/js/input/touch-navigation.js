// Finger pan and pinch zoom on the drawing surface, for the three ways the
// editor shows a document:
// - the vector viewport (single page, desktop native rendering): its own
//   offset and zoom (pdf-viewport.js);
// - the continuous view: #pdf-container scrolls, continuousZoomBy zooms;
// - a single page without the viewport (the WebView render route on
//   tablets, the browser build): #pdf-container scrolls; a pinch stretches
//   the shown page at once (zoom-rek.js) and renders it sharp when the
//   fingers lift, keeping the point between the fingers in place.

import { getActiveDocument } from '../core/state.js';
import { viewport, startPan as vpStartPan, updatePan as vpUpdatePan, endPan as vpEndPan, zoomAtPoint, stopPanMomentum } from '../pdf/pdf-viewport.js';
import { rekHuidigBeeld, zetPinchActief } from '../pdf/zoom-rek.js';
import { WHEEL_ZOOM_MIN, WHEEL_ZOOM_MAX } from '../ui/setup/wiel-zoom-zonder-viewport.js';

const container = () => document.getElementById('pdf-container');
const pdfCanvas = () => document.getElementById('pdf-canvas');

function mode() {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return null;
  if (viewport.active && doc.filePath && doc.viewMode !== 'continuous') return 'viewport';
  return doc.viewMode === 'continuous' ? 'continuous' : 'scroll';
}

const clampScale = (s) => Math.min(WHEEL_ZOOM_MAX, Math.max(WHEEL_ZOOM_MIN, s));

// ── Pan ─────────────────────────────────────────────────────────────────────
let panMode = null;

export function panStart(x, y) {
  panMode = mode();
  if (panMode === 'viewport') {
    const r = pdfCanvas()?.getBoundingClientRect();
    if (!r) { panMode = null; return; }
    vpStartPan(x - r.left, y - r.top);
  } else if (panMode) {
    stopPanMomentum?.();
  }
}

export function panMove(dx, dy, x, y) {
  if (panMode === 'viewport') {
    const r = pdfCanvas()?.getBoundingClientRect();
    if (r) vpUpdatePan(x - r.left, y - r.top);
    return;
  }
  const c = container();
  if (!c || !panMode) return;
  c.scrollLeft -= dx;
  c.scrollTop -= dy;
}

export function panEnd() {
  if (panMode === 'viewport') vpEndPan();
  panMode = null;
}

// ── Pinch ───────────────────────────────────────────────────────────────────
let pinch = null; // { mode, base, shown, applied, at: {px, py} }
let pending = null;
let raf = 0;
let renderer = null; // pdf/renderer.js once loaded (continuous zoom runs per frame)
let pinchSeq = 0;    // the latest pinch; an older one's late render must not move the page

export function pinchStart(cx, cy) {
  const m = mode();
  const doc = getActiveDocument();
  if (!m || !doc) { pinch = null; return; }
  if (!renderer) import('../pdf/renderer.js').then((r) => { renderer = r; });
  const base = m === 'viewport' ? viewport.zoom : (doc.scale || 1.5);
  pinch = { mode: m, doc, base, shown: base, ratio: 1, seq: ++pinchSeq };
  if (m !== 'viewport') zetPinchActief(true);
  if (m === 'scroll') {
    const el = pdfCanvas();
    const r = el?.getBoundingClientRect();
    const w = parseFloat(el?.style.width);
    if (!r || !(w > 0)) { pinch = null; zetPinchActief(false); return; }
    // The page's CSS width at scale 1. What is shown is always at doc.scale
    // here (a stretch ends at doc.scale; a render draws at it), also while
    // the previous pinch's render is still on its way.
    pinch.w1 = w / base;
    // The page point (CSS px at scale 1) under the fingers' centre.
    pinch.px = (cx - r.left) / base;
    pinch.py = (cy - r.top) / base;
  }
}

/** The zoom the page is shown at now (CSS), which a render landing mid-pinch resets to doc.scale. */
function shownScale(p) {
  const w = parseFloat(pdfCanvas()?.style.width);
  return w > 0 ? w / p.w1 : p.shown;
}

function applyPinch() {
  raf = 0;
  const p = pinch, step = pending;
  pending = null;
  if (!p || !step || getActiveDocument() !== p.doc) return;
  const target = clampScale(p.base * step.scale);
  if (p.mode === 'viewport') {
    const r = pdfCanvas()?.getBoundingClientRect();
    if (!r) return;
    const factor = target / viewport.zoom;
    if (factor !== 1) zoomAtPoint(step.cx - r.left, step.cy - r.top, factor);
    if (step.dx || step.dy) { viewport.offsetX += step.dx; viewport.offsetY += step.dy; viewport.dirty = true; }
    return;
  }
  const c = container();
  if (!c) return;
  if (p.mode === 'continuous') {
    const cr = c.getBoundingClientRect();
    const factor = target / (p.doc.scale || 1.5);
    if (factor !== 1 && renderer) renderer.continuousZoomBy(factor, step.cy - cr.top, step.cx - cr.left);
    c.scrollLeft -= step.dx;
    c.scrollTop -= step.dy;
    return;
  }
  // Single page without the viewport: stretch what is shown, keep the page
  // point under the fingers' centre.
  const now = shownScale(p);
  if (Math.abs(target / now - 1) > 1e-6) rekHuidigBeeld(target / now);
  p.shown = target;
  // Keep the page point under the fingers' centre: scroll there; a page
  // smaller than the view sits centred and cannot scroll, so the rest is a
  // shift of the page for the rest of the gesture (cleared when the fingers
  // lift). The shift changes what can scroll, so settle in a few passes.
  const page = document.getElementById('canvas-container');
  let tx = p.tx || 0, ty = p.ty || 0;
  for (let i = 0; i < 4; i++) {
    const r = pdfCanvas()?.getBoundingClientRect();
    if (!r) break;
    const ex = (r.left + p.px * p.shown) - step.cx, ey = (r.top + p.py * p.shown) - step.cy;
    if (Math.abs(ex) < 1 && Math.abs(ey) < 1) break;
    const sl = c.scrollLeft, st = c.scrollTop;
    c.scrollLeft += ex;
    c.scrollTop += ey;
    // What the scroll could not take, the shift takes; the shift goes back
    // to 0 as soon as the scroll can take it again.
    let leftX = ex - (c.scrollLeft - sl), leftY = ey - (c.scrollTop - st);
    if (Math.abs(leftX) < 1) leftX = 0;
    if (Math.abs(leftY) < 1) leftY = 0;
    tx -= leftX; ty -= leftY;
    if (tx && !leftX) { const back = Math.sign(tx) * Math.min(Math.abs(tx), 64); tx -= back; c.scrollLeft -= back; }
    if (ty && !leftY) { const back = Math.sign(ty) * Math.min(Math.abs(ty), 64); ty -= back; c.scrollTop -= back; }
    if (page) page.style.transform = tx || ty ? `translate(${tx}px, ${ty}px)` : '';
  }
  p.tx = tx; p.ty = ty;
  p.lastCx = step.cx;
  p.lastCy = step.cy;
}

/** scale: relative to the distance at the start; dx/dy: the centre's move since the last call. */
export function pinchMove(scale, cx, cy, dx, dy) {
  if (!pinch) return;
  pending = pending
    ? { scale, cx, cy, dx: pending.dx + dx, dy: pending.dy + dy }
    : { scale, cx, cy, dx, dy };
  if (!raf) raf = requestAnimationFrame(applyPinch);
}

export async function pinchEnd() {
  if (raf) { cancelAnimationFrame(raf); applyPinch(); }
  const p = pinch;
  pinch = null;
  if (!p) return;
  const page = document.getElementById('canvas-container');
  if (page) page.style.transform = '';
  const settled = () => { if (p.seq === pinchSeq) zetPinchActief(false); };
  if (p.mode === 'continuous') {
    settled();
    if (getActiveDocument() === p.doc) (renderer || await import('../pdf/renderer.js')).continuousZoomSettled?.();
    return;
  }
  if (p.mode !== 'scroll' || getActiveDocument() !== p.doc || p.shown === (p.doc.scale || 1.5)) {
    settled();
    // No new zoom: the overlays follow the pan the pinch made.
    if (p.mode === 'scroll') container()?.dispatchEvent(new Event('scroll'));
    return;
  }
  p.doc.scale = p.shown;
  const m = renderer || await import('../pdf/renderer.js');
  await m.renderPage(p.doc.currentPage);
  // A newer pinch began while this render ran: it keeps its own point under
  // the fingers (and renders when it ends); this one moves nothing now.
  if (p.seq !== pinchSeq || getActiveDocument() !== p.doc) return;
  // The render drew at doc.scale; the shown page is at doc.scale: put the
  // point back under where the fingers lifted.
  const c = container(), r = pdfCanvas()?.getBoundingClientRect();
  if (c && r && p.lastCx != null) {
    c.scrollLeft += (r.left + p.px * p.shown) - p.lastCx;
    c.scrollTop += (r.top + p.py * p.shown) - p.lastCy;
  }
  settled();
  c?.dispatchEvent(new Event('scroll'));
}
