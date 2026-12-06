// A photo just put on the sheet (photo-pin.js): it is selected and shows a
// slowly pulsing ring and a "Drag to move" label until the first other
// action or until its snackbar goes. Until it has been moved once (by a tap,
// a drag or Move), a tap elsewhere on the sheet moves it there
// (select-tool.js); after that a tap on the sheet only clears the selection,
// so the photo stays where it was put. A callout put about a selected markup
// already points where it belongs: a tap elsewhere never moves it (a drag
// and Move still do). Move on the snackbar lets the next
// touch anywhere pick it up (photo-move-tool.js) while the snackbar shows.

import { createSignal } from 'solid-js';
import { getActiveDocument, getAnnotationBounds } from '../core/state.js';

const [placed, setPlaced] = createSignal(null); // { doc, ids, label, spots, tapMoves }
const spotOf = (a) => [a.page, a.x, a.y, a.arrowX, a.arrowY].join();
export const justPlaced = placed;

let raf = 0;
const redraw = () => import('./rendering.js').then((m) => {
  if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
}).catch(() => {});

function animate() {
  cancelAnimationFrame(raf);
  if (!placed()) { redraw(); return; }
  const reduced = (() => { try { return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return false; } })();
  if (reduced) { redraw(); return; }
  let last = 0;
  const tick = (t) => {
    // Gone, or put where it belongs: the ring goes.
    if (!placed() || justPlacedMoved()) { redraw(); return; }
    // About 15 frames a second is enough for a slow pulse.
    if (t - last > 66) { last = t; redraw(); }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

/**
 * Marks the markups `ids` of `doc` as just placed; `label` is the "Drag to
 * move" text. `tapMoves: false`: a tap elsewhere on the sheet does not move
 * them (they were put about a markup).
 */
export function startJustPlaced(doc, ids, label, { tapMoves = true } = {}) {
  const list = (ids || []).map(String);
  const spots = new Map((doc?.annotations || []).filter((a) => list.includes(String(a.id))).map((a) => [String(a.id), spotOf(a)]));
  setPlaced(doc && list.length ? { doc, ids: list, label: String(label || ''), spots, tapMoves: tapMoves !== false } : null);
  if (typeof requestAnimationFrame === 'function') animate();
}

export function endJustPlaced() {
  if (!placed()) return;
  setPlaced(null);
  if (typeof requestAnimationFrame === 'function') animate();
}

/** The just-placed state, when it still holds on the active drawing (pure-ish; ends it when not). */
export function activeJustPlaced(doc = getActiveDocument()) {
  const p = placed();
  if (!p) return null;
  const live = doc === p.doc && p.ids.some((id) => doc.annotations?.some((a) => String(a.id) === id));
  // The first other action ends it: another selection, or the markup gone (Undo).
  const sel = (doc?.selectedAnnotations || []).map((a) => String(a.id));
  if (!live || (sel.length && !sel.every((id) => p.ids.includes(id)))) { setPlaced(null); return null; }
  return p;
}

/** Whether a just-placed photo has been moved since it was put down (pure-ish; tested). */
export function justPlacedMoved(p = placed()) {
  if (!p?.spots) return false;
  return p.doc.annotations.some((a) => p.spots.has(String(a.id)) && p.spots.get(String(a.id)) !== spotOf(a));
}

/** The just-placed state when a tap elsewhere still moves the photo: not moved yet, and not put about a markup. */
export function tapMovesJustPlaced(doc = getActiveDocument()) {
  const p = activeJustPlaced(doc);
  return p && p.tapMoves && !justPlacedMoved(p) ? p : null;
}

/** The ring's look at time `t` ms: { grow, alpha } (pure; tested). */
export function ringFrame(t) {
  const p = (t % 1400) / 1400;
  return { grow: p, alpha: 0.9 * (1 - p) };
}

function drawLabel(ctx, label, cx, top, px) {
  if (!label) return;
  const fs = px(14);
  ctx.font = `600 ${fs}px Helvetica, Arial, sans-serif`;
  const w = ctx.measureText(label).width + px(16);
  const h = px(26);
  ctx.fillStyle = 'rgba(31,35,41,0.92)';
  ctx.fillRect(cx - w / 2, top, w, h);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, top + h / 2);
}

// A photo callout: its frame pulses outward instead of a circle round it.
function drawFramePulse(ctx, b, label, px, t) {
  const f = ringFrame(t);
  const g0 = px(5);
  const g = g0 + px(14) * f.grow;
  ctx.save();
  ctx.lineWidth = px(3);
  ctx.strokeStyle = `rgba(255,122,0,${f.alpha.toFixed(3)})`;
  ctx.strokeRect(b.x - g, b.y - g, b.width + 2 * g, b.height + 2 * g);
  ctx.lineWidth = px(2.5);
  ctx.strokeStyle = '#ff7a00';
  ctx.setLineDash([px(6), px(4)]);
  ctx.strokeRect(b.x - g0, b.y - g0, b.width + 2 * g0, b.height + 2 * g0);
  ctx.setLineDash([]);
  drawLabel(ctx, label, b.x + b.width / 2, b.y + b.height + g0 + px(8), px);
  ctx.restore();
}

/** Draws the pulsing ring (a pin) or frame (a callout) and the label round the just-placed markups on `pageNum`. */
export function drawJustPlaced(ctx, pageNum) {
  const p = activeJustPlaced();
  if (!p || justPlacedMoved(p)) return;
  const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
  const dpr = globalThis.devicePixelRatio || 1;
  const css = m ? Math.hypot(m.a, m.b) / dpr : 1;
  const px = (v) => v / (css > 0 ? css : 1);
  const t = typeof performance !== 'undefined' ? performance.now() : 0;
  for (const ann of p.doc.annotations) {
    if (!p.ids.includes(String(ann.id)) || ann.page !== pageNum) continue;
    let b = getAnnotationBounds(ann);
    if (!b) continue;
    if (ann.type === 'photoCallout') { drawFramePulse(ctx, b, p.label, px, t); continue; }
    // A pin shows larger than its box when zoomed out: ring its shown box.
    if (ann.issue?.look === 'photo' && b.width * css < 32) {
      const w = px(32), h = w * 1.25;
      b = { x: ann.x + (ann.width || 30) / 2 - w / 2, y: ann.y + (ann.height || 37.5) - h, width: w, height: h };
    }
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const r0 = Math.max(b.width, b.height) / 2 + px(10);
    const f = ringFrame(t);
    ctx.save();
    ctx.lineWidth = px(3);
    ctx.strokeStyle = `rgba(255,122,0,${f.alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, r0 + px(26) * f.grow, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = px(2.5);
    ctx.strokeStyle = '#ff7a00';
    ctx.setLineDash([px(6), px(4)]);
    ctx.beginPath();
    ctx.arc(cx, cy, r0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // The label under the markup.
    if (p.label) {
      const fs = px(14);
      ctx.font = `600 ${fs}px Helvetica, Arial, sans-serif`;
      const w = ctx.measureText(p.label).width + px(16);
      const h = px(26);
      const lx = cx - w / 2;
      const ly = cy + r0 + px(8);
      ctx.fillStyle = 'rgba(31,35,41,0.92)';
      ctx.fillRect(lx, ly, w, h);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.label, cx, ly + h / 2);
    }
    ctx.restore();
  }
}
