// A loupe while a finger or a pen places a measuring point or drags a
// measurement's grip: the fingertip (and the writing hand) hides the spot
// it is on, so the drawing under it shows enlarged in a circle beside the
// contact, away from the writing hand, with a cross at the contact and the
// snap marker (its shape tells the kind of point) where the point will go.
//
// It copies the canvases already drawn under the contact (the page, its
// sharp cut-out, the markups) in either view: no page is rendered for it.
// The mouse never gets it (pen-touch-input.js decides who does).
//
// Placement: the platform magnifier (android.widget.Magnifier) sits above
// the finger, offset from it, and moves to stay inside the window; this one
// does the same, a touch target (48 dp, 64 dp in glove mode) clear of the
// contact, shifted to the side away from the writing hand, and beside the
// contact when there is no room above.

import { snapKindLabel } from '../tools/snap-kind-label.js';

/** Diameter in CSS px (dp in the WebView). */
export const LOUPE_SIZE = 132;
/** Magnification (the platform magnifier and common takeoff loupes use 2-4x). */
export const LOUPE_ZOOM = 3;
/** Space between the contact and the loupe: a touch target; more in glove mode. */
export const LOUPE_GAP = 48;
export const LOUPE_GAP_GLOVE = 64;
const MARGIN = 4;

let el = null;
let last = null; // { left, top } of the last paint

function ensure() {
  if (el) return el;
  el = document.createElement('canvas');
  el.className = 'touch-loupe';
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  return el;
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * Where the loupe goes for a contact at (x, y): { left, top, where } with
 * where 'above' or 'beside'. Above the contact, shifted away from the
 * writing hand (`hand`: 'right' shifts it left, 'left' right). Without room
 * above it goes beside the contact on the side away from the hand, or on
 * the other side when that is the window's edge. Always inside the window
 * (`width`, `height`) and never over the contact.
 */
export function loupePlace(x, y, { size = LOUPE_SIZE, gap = LOUPE_GAP, width = 1e9, height = 1e9, hand = 'right' } = {}) {
  const away = hand === 'left' ? 1 : -1;
  const half = size / 2;
  const shift = size * 0.4;
  // Above.
  const aboveTop = y - gap - size;
  if (aboveTop >= MARGIN) {
    let cx = x + away * shift;
    if (cx - half < MARGIN || cx + half > width - MARGIN) cx = x - away * shift;
    return { left: clamp(cx - half, MARGIN, width - size - MARGIN), top: aboveTop, where: 'above' };
  }
  // Beside, at the height of the contact (no room above).
  const top = clamp(y - half, MARGIN, height - size - MARGIN);
  let left = away < 0 ? x - gap - size : x + gap;
  if (left < MARGIN || left + size > width - MARGIN) left = away < 0 ? x + gap : x - gap - size;
  return { left: clamp(left, MARGIN, width - size - MARGIN), top, where: 'beside' };
}

// The snap marker in the loupe: the same shapes as the marker on the page
// (snap-engine.js drawSnapIndicator), so the kind reads without colour.
function drawMarker(g, kind, apparent, x, y, s) {
  g.beginPath();
  switch (kind) {
    case 'endpoint':
    case 'corner':
      g.rect(x - s / 2, y - s / 2, s, s);
      break;
    case 'midpoint': {
      const h = s * 0.866;
      g.moveTo(x, y - h / 2); g.lineTo(x - s / 2, y + h / 2); g.lineTo(x + s / 2, y + h / 2); g.closePath();
      break;
    }
    case 'intersection':
      g.moveTo(x - s / 2, y - s / 2); g.lineTo(x + s / 2, y + s / 2);
      g.moveTo(x + s / 2, y - s / 2); g.lineTo(x - s / 2, y + s / 2);
      if (apparent) g.rect(x - s * 0.7, y - s * 0.7, s * 1.4, s * 1.4);
      break;
    case 'center':
      g.arc(x, y, s / 2, 0, 2 * Math.PI);
      g.moveTo(x - s, y); g.lineTo(x + s, y); g.moveTo(x, y - s); g.lineTo(x, y + s);
      break;
    case 'edge':
    case 'quadrant':
      g.moveTo(x, y - s / 2); g.lineTo(x + s / 2, y); g.lineTo(x, y + s / 2); g.lineTo(x - s / 2, y); g.closePath();
      break;
    default:
      g.arc(x, y, s / 4, 0, 2 * Math.PI);
  }
  g.stroke();
}

/**
 * Show the loupe for a contact at (x, y) (client px). `snap`: the point
 * the contact snaps to, in client px, with its kind ({ x, y, type,
 * apparent }), or null. Options: hand ('right' | 'left'), glove.
 */
export function showLoupe(x, y, snap = null, { hand = 'right', glove = false } = {}) {
  const c = ensure();
  const dpr = window.devicePixelRatio || 1;
  const px = Math.round(LOUPE_SIZE * dpr);
  if (c.width !== px) { c.width = px; c.height = px; }
  const place = loupePlace(x, y, { width: window.innerWidth, height: window.innerHeight, hand,
    gap: glove ? LOUPE_GAP_GLOVE : LOUPE_GAP });
  if (!last || last.left !== place.left || last.top !== place.top) {
    c.style.left = `${place.left}px`;
    c.style.top = `${place.top}px`;
    last = place;
  }
  if (c.style.display !== 'block') c.style.display = 'block';
  const g = c.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.save();
  g.beginPath();
  g.arc(px / 2, px / 2, px / 2, 0, 2 * Math.PI);
  g.clip();
  g.fillStyle = '#fff';
  g.fillRect(0, 0, px, px);
  // The canvases under the contact, bottom first.
  const under = document.elementsFromPoint(x, y).filter((n) => n.tagName === 'CANVAS' && n !== c).reverse();
  const half = LOUPE_SIZE / 2 / LOUPE_ZOOM; // CSS px of the page around the contact
  for (const src of under) {
    const r = src.getBoundingClientRect();
    if (!r.width || !src.width) continue;
    const kx = src.width / r.width;
    const ky = src.height / r.height;
    const sx = (x - r.left - half) * kx;
    const sy = (y - r.top - half) * ky;
    try { g.drawImage(src, sx, sy, 2 * half * kx, 2 * half * ky, 0, 0, px, px); } catch { /* a canvas not drawn yet */ }
  }
  const m = px / 2;
  // The cross at the contact.
  g.strokeStyle = 'rgba(255, 122, 0, 0.95)';
  g.lineWidth = Math.max(1, dpr);
  g.beginPath();
  g.moveTo(m - 14 * dpr, m); g.lineTo(m - 4 * dpr, m);
  g.moveTo(m + 4 * dpr, m); g.lineTo(m + 14 * dpr, m);
  g.moveTo(m, m - 14 * dpr); g.lineTo(m, m - 4 * dpr);
  g.moveTo(m, m + 4 * dpr); g.lineTo(m, m + 14 * dpr);
  g.stroke();
  // The snap marker where the point goes, with its kind in words.
  if (snap && Number.isFinite(snap.x) && Number.isFinite(snap.y)) {
    const sx = m + (snap.x - x) * LOUPE_ZOOM * dpr;
    const sy = m + (snap.y - y) * LOUPE_ZOOM * dpr;
    if (Math.hypot(sx - m, sy - m) < m - 6 * dpr) {
      g.lineWidth = 2 * dpr;
      g.strokeStyle = '#ffffff';
      drawMarker(g, snap.type, !!snap.apparent, sx, sy, 14 * dpr);
      g.lineWidth = 1.25 * dpr;
      g.strokeStyle = '#d000d0';
      drawMarker(g, snap.type, !!snap.apparent, sx, sy, 14 * dpr);
    }
    const label = snapKindLabel(snap.type, !!snap.apparent);
    if (label) {
      // In the half of the circle away from the marker, still wide enough there.
      const ty = sy > m ? px * 0.2 : px * 0.8;
      g.font = `600 ${10 * dpr}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const tw = g.measureText(label).width + 8 * dpr;
      g.fillStyle = 'rgba(255, 255, 255, 0.9)';
      g.fillRect(m - tw / 2, ty - 7 * dpr, tw, 14 * dpr);
      g.fillStyle = '#7a007a';
      g.fillText(label, m, ty);
    }
  }
  g.restore();
}

export function hideLoupe() {
  if (el) el.style.display = 'none';
}

/** Whether the loupe is showing (for the pen and touch wiring and its checks). */
export function loupeShown() {
  return !!el && el.style.display === 'block';
}
