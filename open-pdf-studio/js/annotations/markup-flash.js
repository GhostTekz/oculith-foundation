// "Show me": a markup picked in the tablet Markups list pulses once round its
// bounds (about 0.8 s: a ring that grows and fades), so the eye finds it on
// a busy sheet. One pulse only, far inside the three-flashes-a-second
// limit; with the system's "remove animations" setting a still outline
// shows for 2 s instead. The selection highlight stays afterwards.

import { getActiveDocument, getAnnotationBounds } from '../core/state.js';

export const FLASH_MS = 800;
export const STILL_MS = 2000;

let flash = null; // { id, start, still }

const reducedMotion = () => {
  try { return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return false; }
};

/** The ring at `t` ms into the flash: { alpha, grow } (pure; tested). */
export function flashFrame(t, still = false) {
  if (still) return t >= 0 && t < STILL_MS ? { alpha: 1, grow: 0 } : null;
  if (t < 0 || t >= FLASH_MS) return null;
  const p = t / FLASH_MS;
  return { alpha: Math.sin(Math.PI * p), grow: p };
}

function redraw() {
  import('./rendering.js').then((m) => {
    if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
  }).catch(() => {});
}

/** Starts the pulse on markup `id`. */
export function flashMarkup(id) {
  const still = reducedMotion();
  flash = { id, start: performance.now(), still };
  const end = flash.start + (still ? STILL_MS : FLASH_MS);
  const mine = flash;
  const tick = () => {
    if (flash !== mine) return;
    redraw();
    if (performance.now() < end) requestAnimationFrame(tick);
    else { flash = null; redraw(); }
  };
  if (still) { redraw(); setTimeout(tick, STILL_MS + 20); } else requestAnimationFrame(tick);
}

/** Draws the pulse when its markup is on `pageNum` (rendering.js, page units). */
export function drawMarkupFlash(ctx, pageNum) {
  if (!flash) return;
  const frame = flashFrame(performance.now() - flash.start, flash.still);
  if (!frame) return;
  const ann = getActiveDocument()?.annotations?.find((a) => a.id === flash.id);
  if (!ann || ann.page !== pageNum) return;
  const b = getAnnotationBounds(ann);
  if (!b) return;
  const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
  const dpr = globalThis.devicePixelRatio || 1;
  const css = m ? Math.hypot(m.a, m.b) / dpr : 1; // CSS px per page unit
  const px = (v) => v / (css > 0 ? css : 1);
  const pad = px(6 + 18 * frame.grow);
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, frame.alpha));
  ctx.lineWidth = px(4);
  ctx.strokeStyle = '#ff7a00';
  ctx.strokeRect(b.x - pad, b.y - pad, b.width + 2 * pad, b.height + 2 * pad);
  ctx.lineWidth = px(1.5);
  ctx.strokeStyle = '#ffffff';
  ctx.strokeRect(b.x - pad - px(2.5), b.y - pad - px(2.5), b.width + 2 * pad + px(5), b.height + 2 * pad + px(5));
  ctx.restore();
}
