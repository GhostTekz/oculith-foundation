// The look of an issue pin: a map pin in the status colour with a white
// ring and its short label (12, R3, O5, S2) in white. One geometry for the
// canvas (drawIssuePin) and the saved appearance (issuePinAppearance), so
// the screen and other PDF readers show the same pin. The pin's box is
// (x, y, width, height) with height = width × PIN_ASPECT; the tip, the
// point that was tapped, is the bottom centre of the box.

import { issueStatusColor } from './issue-pin.js';
import {
  photoPinDisplayBox, photoPinHitBox, drawPhotoPinBox, photoPinAppearance, clusterPhotoPins,
} from './photo-pin-draw.js';

const isPhotoLook = (ann) => ann?.issue?.look === 'photo';
const photoCount = (ann) => (Array.isArray(ann?.capturePhotos) ? ann.capturePhotos.length : 0);

export const PIN_ASPECT = 1.3;
const SHORT = { punch: '', rfi: 'R', observation: 'O', safety: 'S' };

/** The text inside the pin. */
export function pinText(issue) {
  return `${SHORT[issue?.kind] ?? ''}${issue?.number || '?'}`;
}

/** Pin outline in a box with y down: circle centre, radius, tail points. */
export function pinGeometry(width) {
  const w = Math.max(4, width);
  const h = w * PIN_ASPECT;
  const r = w / 2 - Math.max(1, w * 0.05);
  const cx = w / 2;
  const cy = w / 2;
  // The tail leaves the circle 40° each side of straight down.
  const a = (40 * Math.PI) / 180;
  const left = { x: cx - r * Math.sin(a), y: cy + r * Math.cos(a) };
  const right = { x: cx + r * Math.sin(a), y: cy + r * Math.cos(a) };
  return { w, h, r, cx, cy, left, right, tip: { x: cx, y: h }, startAngle: Math.PI / 2 + a, endAngle: Math.PI / 2 - a };
}

/** The pin's box for a tap at (x, y): the tip lands on the tap. */
export function pinBoxAt(x, y, width) {
  const h = width * PIN_ASPECT;
  return { x: x - width / 2, y: y - h, width, height: h };
}

// ── Minimum size on screen ─────────────────────────────────────────────────
// A pin is drawn at least MIN_PIN_PX (24 CSS px, 32 with a coarse pointer)
// wide, so it stays visible and tappable zoomed out. It grows about its tip.
// The saved appearance and the report keep the pin's own size.
export const MIN_PIN_PX = 24;
export const MIN_PIN_PX_COARSE = 32;
let coarse = null;
let lastCssPerUnit = 1;

export function minPinPx() {
  if (coarse === null) {
    try { coarse = !!globalThis.matchMedia?.('(pointer: coarse)')?.matches; } catch { coarse = false; }
  }
  return coarse ? MIN_PIN_PX_COARSE : MIN_PIN_PX;
}

/** CSS px per page unit of the last screen draw (hit tests use it). */
export const pinScreenScale = () => lastCssPerUnit;

/**
 * The box a pin is shown in at `cssPerUnit` CSS px per page unit: its own
 * box, or a larger one round the same tip. `minPx` is injectable for tests.
 */
export function issuePinDisplayBox(ann, cssPerUnit = lastCssPerUnit, minPx = minPinPx()) {
  if (isPhotoLook(ann)) return photoPinDisplayBox(ann, cssPerUnit);
  const w0 = ann.width || 30;
  const h0 = ann.height || w0 * PIN_ASPECT;
  const w = cssPerUnit > 0 ? Math.max(w0, minPx / cssPerUnit) : w0;
  if (w === w0) return { x: ann.x, y: ann.y, width: w0, height: h0 };
  const tipX = ann.x + w0 / 2;
  const tipY = ann.y + h0;
  const h = w * (h0 / w0);
  return { x: tipX - w / 2, y: tipY - h, width: w, height: h };
}

/** The area that takes a tap: a photo pin's is at least 48 CSS px square. */
export function issuePinHitBox(ann, cssPerUnit = lastCssPerUnit) {
  return isPhotoLook(ann) ? photoPinHitBox(ann, cssPerUnit) : issuePinDisplayBox(ann, cssPerUnit);
}

// The clusters of the photo pins on a page, kept while nothing moves.
let clusterKey = '';
let clusterMap = new Map();
/** The cluster `ann` is in at the last screen scale (null: on its own). */
export function photoPinCluster(ann, pageAnnotations, cssPerUnit = lastCssPerUnit) {
  if (!isPhotoLook(ann) || !Array.isArray(pageAnnotations)) return null;
  const pins = pageAnnotations.filter((a) => a && a.page === ann.page && isPhotoLook(a) && !a.hidden);
  if (pins.length < 2) return null;
  const key = `${Math.round(cssPerUnit * 1000)}|${pins.map((a) => `${a.id}:${Math.round(a.x)}:${Math.round(a.y)}`).join(',')}`;
  if (key !== clusterKey) { clusterKey = key; clusterMap = clusterPhotoPins(pins, cssPerUnit); }
  return clusterMap.get(ann.id) || null;
}

function fontSizeFor(text, r) {
  return r * (text.length <= 2 ? 1.05 : text.length === 3 ? 0.85 : 0.7);
}

/**
 * Draws the pin on a 2D canvas context (page units, y down). A photo pin
 * is drawn as a camera bubble; with `pageAnnotations` (the page's markups)
 * pins that overlap on screen draw as one cluster bubble.
 */
export function drawIssuePin(ctx, ann, { screen = true, pageAnnotations = null } = {}) {
  let box = { x: ann.x, y: ann.y, width: ann.width || 30 };
  if (screen && typeof ctx.getTransform === 'function') {
    const m = ctx.getTransform();
    const dpr = globalThis.devicePixelRatio || 1;
    const cssPerUnit = Math.hypot(m.a, m.b) / dpr;
    if (cssPerUnit > 0 && Number.isFinite(cssPerUnit)) {
      lastCssPerUnit = cssPerUnit;
      box = issuePinDisplayBox(ann, cssPerUnit);
    }
  }
  if (isPhotoLook(ann)) {
    const cluster = screen ? photoPinCluster(ann, pageAnnotations) : null;
    if (cluster && cluster.leader !== ann) return;
    drawPhotoPinBox(ctx, box, { count: photoCount(ann), cluster: cluster ? cluster.members.length : 0 });
    return;
  }
  const g = pinGeometry(box.width);
  const color = issueStatusColor(ann.issue?.status);
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.beginPath();
  ctx.arc(g.cx, g.cy, g.r, g.startAngle, g.endAngle + Math.PI * 2, false);
  ctx.lineTo(g.tip.x, g.tip.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(1, g.w * 0.07);
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';
  ctx.stroke();
  const text = pinText(ann.issue);
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${fontSizeFor(text, g.r)}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, g.cx, g.cy + g.r * 0.04);
  if (ann.issue?.status === 'closed') {
    // A closed pin keeps its number and gets a check mark below it.
    ctx.beginPath();
    ctx.moveTo(g.cx - g.r * 0.35, g.cy + g.r * 0.62);
    ctx.lineTo(g.cx - g.r * 0.1, g.cy + g.r * 0.82);
    ctx.lineTo(g.cx + g.r * 0.38, g.cy + g.r * 0.45);
    ctx.lineWidth = Math.max(1, g.w * 0.06);
    ctx.stroke();
  }
  ctx.restore();
}

const n = (v) => (Math.round(v * 1000) / 1000).toString();

function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/iu.exec(String(hex || ''));
  const v = m ? parseInt(m[1], 16) : 0xdc2626;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** Bézier arc segments (≤ 90° each) from a0 to a1, y up, as PDF operators. */
function arcOps(cx, cy, r, a0, a1) {
  const ops = [];
  const steps = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
  const da = (a1 - a0) / steps;
  const k = (4 / 3) * Math.tan(da / 4);
  for (let i = 0; i < steps; i++) {
    const s = a0 + i * da;
    const e = s + da;
    const p1 = [cx + r * (Math.cos(s) - k * Math.sin(s)), cy + r * (Math.sin(s) + k * Math.cos(s))];
    const p2 = [cx + r * (Math.cos(e) + k * Math.sin(e)), cy + r * (Math.sin(e) - k * Math.cos(e))];
    const p3 = [cx + r * Math.cos(e), cy + r * Math.sin(e)];
    ops.push(`${n(p1[0])} ${n(p1[1])} ${n(p2[0])} ${n(p2[1])} ${n(p3[0])} ${n(p3[1])} c`);
  }
  return ops;
}

/**
 * The pin's appearance stream content in a (w × h) box, y up, with
 * Helvetica-Bold as /F1. `textWidth(text, size)` measures the label (the
 * saver passes the standard font's metrics).
 */
export function issuePinAppearance(issue, width, textWidth = (t, s) => t.length * s * 0.6, photos = 0) {
  if (issue?.look === 'photo') return photoPinAppearance(width, photos, textWidth);
  const g = pinGeometry(width);
  const [r, gr, b] = hexRgb(issueStatusColor(issue?.status));
  // y up: flip the y-down geometry.
  const Y = (y) => g.h - y;
  const cy = Y(g.cy);
  // From the right tail point round the top to the left tail point, then the tip.
  const aRight = Math.atan2(Y(g.right.y) - cy, g.right.x - g.cx);
  const aLeft = Math.atan2(Y(g.left.y) - cy, g.left.x - g.cx);
  const end = aLeft < aRight ? aLeft + Math.PI * 2 : aLeft;
  const ops = [
    'q',
    `${n(r)} ${n(gr)} ${n(b)} rg`,
    '1 1 1 RG',
    `${n(Math.max(1, g.w * 0.07))} w`,
    '1 j',
    `${n(g.right.x)} ${n(Y(g.right.y))} m`,
    ...arcOps(g.cx, cy, g.r, aRight, end),
    `${n(g.tip.x)} ${n(Y(g.tip.y))} l`,
    'h B',
  ];
  const text = pinText(issue);
  const size = fontSizeFor(text, g.r);
  const tw = textWidth(text, size);
  ops.push('BT', '1 1 1 rg', `/F1 ${n(size)} Tf`, `${n(g.cx - tw / 2)} ${n(cy - size * 0.35)} Td`,
    `(${text.replace(/[()\\]/gu, '')}) Tj`, 'ET');
  if (issue?.status === 'closed') {
    ops.push(`${n(Math.max(1, g.w * 0.06))} w`,
      `${n(g.cx - g.r * 0.35)} ${n(cy - g.r * 0.62)} m`,
      `${n(g.cx - g.r * 0.1)} ${n(cy - g.r * 0.82)} l`,
      `${n(g.cx + g.r * 0.38)} ${n(cy - g.r * 0.45)} l S`);
  }
  ops.push('Q');
  return { content: ops.join('\n'), width: g.w, height: g.h };
}
