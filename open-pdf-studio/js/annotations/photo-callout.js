// A photo callout: a framed box holding a photo (white, a thin border in the
// markup colour, a few points of padding, an optional caption strip of up to
// two lines under the image) and a leader with an arrowhead from the box to the point
// on the drawing it is about. More photos can be added: the box shows the
// first with a count badge, and the viewer goes through them.
//
//   ann = { type: 'photoCallout', page, x, y, width, height,   // the box
//           arrowX, arrowY,                                     // the anchor
//           color, lineWidth, leader, arrowStyle, caption,
//           capturePhotos, photoPreview? }
//
// The geometry, the canvas drawing and the PDF appearance live here, so the
// screen and other PDF readers show the same callout. The pure parts are
// tested (photo-callout.test.mjs).

import { photoBadgeText } from './photo-pin-draw.js';

export const CALLOUT_PADDING = 5;
export const CALLOUT_MIN = 40;
// A white margin round the box and a white halo each side of the leader, so
// the callout stands clear of a busy sheet's linework (points).
export const CALLOUT_MARGIN = 2.5;
export const CALLOUT_HALO = 1.5;
// The caption strip: up to two lines of 8.5 pt text, 3.5 pt clear of the frame.
export const CAPTION_FONT = 8.5;
export const CAPTION_LINE = 10.5;
export const CAPTION_GAP = 1.5;
export const CAPTION_BOTTOM = 3.5;
const CAPTION_DESCENT = 2.2;
const DEFAULT_SHARE = 0.2;
export const ARROW_STYLES = Object.freeze(['arrow', 'open', 'dot', 'none']);
export const PHOTO_CALLOUT_KEY = 'OPS_PhotoCalloutV1';
const RATIO_KEY = 'ocudraw.photoCalloutWidth';

/** The box of a callout. */
export function calloutBox(ann) {
  return { x: ann.x, y: ann.y, width: ann.width || 120, height: ann.height || 90 };
}

/** The anchor (the arrow tip). */
export function calloutAnchor(ann) {
  const b = calloutBox(ann);
  return { x: ann.arrowX ?? b.x - b.width * 0.3, y: ann.arrowY ?? b.y + b.height * 1.3 };
}

/**
 * Where the leader leaves the box: the corner or edge midpoint nearest to
 * the anchor (none when the anchor is inside the box) (pure; tested).
 */
export function leaderStart(box, anchor) {
  const { x, y, width: w, height: h } = box;
  if (anchor.x >= x && anchor.x <= x + w && anchor.y >= y && anchor.y <= y + h) return null;
  const pts = [
    { x, y }, { x: x + w / 2, y }, { x: x + w, y },
    { x: x + w, y: y + h / 2 }, { x: x + w, y: y + h }, { x: x + w / 2, y: y + h },
    { x, y: y + h }, { x, y: y + h / 2 },
  ];
  let best = pts[0];
  let d = Infinity;
  for (const p of pts) {
    const dd = Math.hypot(p.x - anchor.x, p.y - anchor.y);
    if (dd < d) { d = dd; best = p; }
  }
  return best;
}

/**
 * The box after dragging corner `handle` ('tl', 'tr', 'bl', 'br') by
 * (dx, dy): the opposite corner stays, the ratio stays (pure; tested).
 */
export function aspectResize(box, handle, dx, dy, min = CALLOUT_MIN) {
  const ratio = box.width / box.height;
  const left = handle === 'tl' || handle === 'bl';
  const top = handle === 'tl' || handle === 'tr';
  const fixedX = left ? box.x + box.width : box.x;
  const fixedY = top ? box.y + box.height : box.y;
  // The larger of the two moves, as a width.
  let w = box.width + (left ? -dx : dx);
  const hFromDy = box.height + (top ? -dy : dy);
  if (Math.abs(hFromDy * ratio - box.width) > Math.abs(w - box.width)) w = hFromDy * ratio;
  w = Math.max(min, w);
  const h = w / ratio;
  return { x: left ? fixedX - w : fixedX, y: top ? fixedY - h : fixedY, width: w, height: h };
}

/** The leader's width: the line width, never under 1.5 pt (a busy sheet). */
export function leaderWidth(ann) {
  return Math.max(1.5, ann.lineWidth || 1.5);
}

/** Everything the callout covers: the box with its white margin, the anchor, the arrowhead and its halo (pure; tested). */
export function calloutBounds(ann) {
  const b = calloutBox(ann);
  const a = calloutAnchor(ann);
  const M = CALLOUT_MARGIN;
  let x1 = b.x - M, y1 = b.y - M, x2 = b.x + b.width + M, y2 = b.y + b.height + M;
  if (ann.leader !== false) {
    const m = arrowSize(ann) + CALLOUT_HALO + leaderWidth(ann);
    x1 = Math.min(x1, a.x - m); y1 = Math.min(y1, a.y - m);
    x2 = Math.max(x2, a.x + m); y2 = Math.max(y2, a.y + m);
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** A box moved by (dx, dy) and kept inside `page` ({ width, height }) when given (pure; tested). */
export function keepInside(box, page) {
  if (!page || !(page.width > 0) || !(page.height > 0)) return box;
  const x = Math.min(Math.max(0, box.x), Math.max(0, page.width - box.width));
  const y = Math.min(Math.max(0, box.y), Math.max(0, page.height - box.height));
  return { ...box, x, y };
}

/**
 * A new callout's box and anchor for a photo of aspect `ratio` (w/h): the
 * box centred on `centre`, `width` wide, the arrow tip a short way off to
 * the lower left (pure; tested).
 */
export function calloutPlacement(centre, width, ratio) {
  const r = ratio > 0 ? ratio : 4 / 3;
  const w = Math.max(CALLOUT_MIN, width);
  const h = w / r + 2 * CALLOUT_PADDING;
  const box = { x: centre.x - w / 2, y: centre.y - h / 2, width: w, height: h };
  return { box, anchor: { x: box.x - w * 0.35, y: box.y + h + h * 0.45 } };
}

/**
 * The callout moved as a whole so its arrow tip lies inside `safe` (the
 * part of the view not under the snackbar or a bar, in page units); when
 * the tip is already inside, unchanged (pure; tested).
 */
export function shiftIntoView(box, anchor, safe) {
  if (!safe || !(safe.width > 0) || !(safe.height > 0)) return { box, anchor };
  const m = Math.min(safe.width, safe.height) * 0.04;
  const dx = Math.min(0, safe.x + safe.width - m - anchor.x) + Math.max(0, safe.x + m - anchor.x);
  let dy = Math.min(0, safe.y + safe.height - m - anchor.y) + Math.max(0, safe.y + m - anchor.y);
  // Not past the top of the view with the box, when there is room.
  if (dy < 0 && box.y + dy < safe.y) dy = Math.min(0, Math.max(dy, safe.y - box.y));
  if (!dx && !dy) return { box, anchor };
  return { box: { ...box, x: box.x + dx, y: box.y + dy }, anchor: { x: anchor.x + dx, y: anchor.y + dy } };
}

/**
 * A callout whose arrow tip is at `anchor`: the box up and to the right of
 * it, kept inside `sheet` when given (pure; tested).
 */
export function calloutAtAnchor(anchor, width, ratio, sheet = null) {
  const { box } = calloutPlacement({ x: 0, y: 0 }, width, ratio);
  const placed = keepInside({ ...box, x: anchor.x + box.width * 0.35, y: anchor.y - box.height * 1.45 }, sheet);
  return { box: placed, anchor: { ...anchor } };
}

/** The point of the line through `points` (two or more) nearest to `p` (pure; tested). */
export function nearestOnLine(points, p) {
  let best = { x: points[0].x, y: points[0].y };
  let d = Math.hypot(best.x - p.x, best.y - p.y);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const vx = b.x - a.x, vy = b.y - a.y;
    const len = vx * vx + vy * vy;
    const t = len > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len)) : 0;
    const q = { x: a.x + vx * t, y: a.y + vy * t };
    const dd = Math.hypot(q.x - p.x, q.y - p.y);
    if (dd < d) { d = dd; best = q; }
  }
  return best;
}

// The part of `a` inside `b` (null when they do not meet).
function meet(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
  return x2 > x && y2 > y ? { x, y, width: x2 - x, height: y2 - y } : null;
}

/**
 * A new callout about the markup that covers `bounds` ({ x, y, width,
 * height }; a point when both sizes are 0): the box beside it, the arrow tip
 * on it (pure; tested).
 * - The box goes up and to the right of the markup, as a callout stands by
 *   its point; when that does not fit inside the view (`safe`) and the sheet
 *   (`sheet`), on the first other side where it does; when no side fits, on
 *   the side where it covers the markup least, moved inside.
 * - The tip is the markup's point; for a markup with a line (`line`, its
 *   points) the point of that line nearest to the box; otherwise the point
 *   of its bounds nearest to the box, or the middle of the bounds when the
 *   box lies over them.
 */
export function calloutBeside(bounds, width, ratio, { sheet = null, safe = null, line = null } = {}) {
  const { box: size } = calloutPlacement({ x: 0, y: 0 }, width, ratio);
  const w = size.width, h = size.height;
  const x1 = bounds.x, y1 = bounds.y, x2 = bounds.x + (bounds.width || 0), y2 = bounds.y + (bounds.height || 0);
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  const gx = w * 0.35, gy = h * 0.45;
  const page = sheet && sheet.width > 0 && sheet.height > 0 ? { x: 0, y: 0, width: sheet.width, height: sheet.height } : null;
  const view = safe && safe.width > 0 && safe.height > 0 ? safe : null;
  const area = meet(view, page) || page || view;
  const spots = [
    { x: x2 + gx, y: y1 - gy - h }, { x: x2 + gx, y: cy - h / 2 }, { x: x2 + gx, y: y2 + gy },
    { x: x1 - gx - w, y: y1 - gy - h }, { x: x1 - gx - w, y: cy - h / 2 }, { x: x1 - gx - w, y: y2 + gy },
    { x: cx - w / 2, y: y1 - gy - h }, { x: cx - w / 2, y: y2 + gy },
  ];
  const inside = (s) => !area || (s.x >= area.x && s.y >= area.y && s.x + w <= area.x + area.width && s.y + h <= area.y + area.height);
  let spot = spots.find(inside);
  if (!spot) {
    // No side has room: each moved inside, the one that covers the markup least.
    const moved = (s) => ({
      x: Math.min(Math.max(area.x, s.x), Math.max(area.x, area.x + area.width - w)),
      y: Math.min(Math.max(area.y, s.y), Math.max(area.y, area.y + area.height - h)),
    });
    // A point or a level line has no area of its own: half a unit round it counts.
    const e = 0.5;
    const covered = (s) => Math.max(0, Math.min(s.x + w, x2 + e) - Math.max(s.x, x1 - e))
      * Math.max(0, Math.min(s.y + h, y2 + e) - Math.max(s.y, y1 - e));
    spot = spots.map(moved).reduce((best, s) => (covered(s) < covered(best) ? s : best));
  }
  const box = keepInside({ x: spot.x, y: spot.y, width: w, height: h }, sheet);
  const mid = { x: box.x + w / 2, y: box.y + h / 2 };
  let anchor;
  if (Array.isArray(line) && line.length >= 2) anchor = nearestOnLine(line, mid);
  else if (mid.x >= x1 && mid.x <= x2 && mid.y >= y1 && mid.y <= y2) anchor = { x: cx, y: cy };
  else anchor = { x: Math.min(Math.max(mid.x, x1), x2), y: Math.min(Math.max(mid.y, y1), y2) };
  return { box, anchor };
}

/** The point a placed photo is about: a callout's arrow tip, a pin's tip (pure; tested). */
export function photoSpot(ann) {
  if (ann?.type === 'photoCallout') return calloutAnchor(ann);
  return { x: ann.x + (ann.width || 0) / 2, y: ann.y + (ann.height || 0) };
}

/** The remembered callout width as a share of the view width (a fifth by default). */
export function lastCalloutShare() {
  try {
    const v = Number(localStorage.getItem(RATIO_KEY));
    return v > 0.05 && v < 0.9 ? v : DEFAULT_SHARE;
  } catch { return DEFAULT_SHARE; }
}
export function rememberCalloutShare(share) {
  if (!(share > 0.05 && share < 0.9)) return;
  try { localStorage.setItem(RATIO_KEY, String(Math.round(share * 1000) / 1000)); } catch { /* no storage */ }
}

export function arrowSize(ann) {
  return Math.max(6, leaderWidth(ann) * 5);
}

/**
 * The caption in at most `maxLines` lines of `width` (by `measure(text)`),
 * broken at spaces (inside a word when it must), the last line ending in an
 * ellipsis when the text does not fit (pure; tested).
 */
export function wrapCaption(text, width, measure, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/u).filter(Boolean);
  if (!words.length || !(width > 0)) return [];
  const lines = [];
  let line = '';
  let i = 0;
  for (; i < words.length; i++) {
    let w = words[i];
    const tryLine = line ? `${line} ${w}` : w;
    if (measure(tryLine) <= width) { line = tryLine; continue; }
    if (line) { lines.push(line); line = ''; if (lines.length === maxLines) break; }
    // A word longer than the line: break it.
    while (measure(w) > width && w.length > 1) {
      let k = w.length - 1;
      while (k > 1 && measure(w.slice(0, k)) > width) k--;
      lines.push(w.slice(0, k));
      w = w.slice(k);
      if (lines.length === maxLines) break;
    }
    if (lines.length === maxLines) { words[i] = w; break; }
    line = w;
  }
  if (line && lines.length < maxLines) { lines.push(line); line = ''; i = words.length; }
  const rest = i < words.length;
  if (rest && lines.length) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && measure(`${last}…`) > width) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.replace(/\s+$/u, '')}…`;
  }
  return lines;
}

/** The caption lines of a callout, as drawn (`measure(text, size)`). */
export function calloutCaptionLines(ann, measure) {
  const b = calloutBox(ann);
  return wrapCaption(calloutCaption(ann), b.width - 2 * CALLOUT_PADDING, (t) => measure(t, CAPTION_FONT), 2);
}

/** The image area and the caption strip (`lines` lines) inside the box (pure; tested). */
export function calloutLayout(ann, lines = 0) {
  const b = calloutBox(ann);
  const p = CALLOUT_PADDING;
  const want = lines > 0 ? CAPTION_GAP + lines * CAPTION_LINE + CAPTION_BOTTOM : 0;
  // The photo keeps at least a third of the box.
  const cap = want ? Math.min(want, Math.max(0, (b.height - p) * 0.67)) : 0;
  const imageBottom = cap ? b.y + b.height - cap : b.y + b.height - p;
  return {
    image: { x: b.x + p, y: b.y + p, width: Math.max(1, b.width - 2 * p), height: Math.max(1, imageBottom - b.y - p) },
    caption: cap ? { x: b.x + p, y: imageBottom, width: b.width - 2 * p, height: cap,
      baselines: Array.from({ length: lines }, (_, i) => imageBottom + CAPTION_GAP + CAPTION_LINE * (i + 1) - CAPTION_DESCENT) } : null,
  };
}

/** The first photo's caption (the strip's text; '' when none or switched off). */
export function calloutCaption(ann) {
  if (ann.caption === false) return '';
  const first = Array.isArray(ann.capturePhotos) ? ann.capturePhotos[0] : null;
  return typeof first?.caption === 'string' ? first.caption.trim() : '';
}

/** The arrowhead's points (pure). */
function headPoints(from, to, size) {
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  return [
    { x: to.x - size * Math.cos(ang - 0.45), y: to.y - size * Math.sin(ang - 0.45) },
    { x: to.x - size * Math.cos(ang + 0.45), y: to.y - size * Math.sin(ang + 0.45) },
  ];
}

// ── Canvas ────────────────────────────────────────────────────────────────

const images = new Map(); // dataUrl -> HTMLImageElement
let onImage = null;
/** Called when a photo finishes decoding (rendering.js redraws). */
export function onCalloutImage(fn) { onImage = fn; }

function imageFor(dataUrl) {
  if (!dataUrl || typeof Image !== 'function') return null;
  let img = images.get(dataUrl);
  if (!img) {
    img = new Image();
    img.onload = () => onImage?.();
    img.src = dataUrl;
    images.set(dataUrl, img);
    if (images.size > 64) images.delete(images.keys().next().value);
  }
  return img.complete && img.naturalWidth ? img : null;
}

// The leader and its head: `halo` draws the white band under them.
function leaderPath(ctx, s, a, size, style, halo) {
  ctx.beginPath();
  ctx.moveTo(s.x, s.y);
  ctx.lineTo(a.x, a.y);
  ctx.stroke();
  if (style === 'none') return;
  if (style === 'dot') {
    ctx.beginPath();
    ctx.arc(a.x, a.y, size * 0.4, 0, Math.PI * 2);
    if (halo) ctx.stroke(); else ctx.fill();
    return;
  }
  const [p1, p2] = headPoints(s, a, size);
  ctx.beginPath();
  if (style === 'open') {
    ctx.moveTo(p1.x, p1.y); ctx.lineTo(a.x, a.y); ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    return;
  }
  ctx.moveTo(a.x, a.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.closePath();
  if (halo) ctx.stroke(); else ctx.fill();
}

const CANVAS_FONT = (size) => `${size}px Helvetica, Arial, sans-serif`;

/** Draws a photo callout (page units, y down). */
export function drawPhotoCallout(ctx, ann) {
  const b = calloutBox(ann);
  const a = calloutAnchor(ann);
  const color = ann.color || '#1d4ed8';
  const lw = ann.lineWidth || 1.5;
  ctx.save();
  ctx.font = CANVAS_FONT(CAPTION_FONT);
  const lines = calloutCaptionLines(ann, (t) => ctx.measureText(t).width);
  const lay = calloutLayout(ann, lines.length);
  // The leader under the box, on a white halo.
  const s = ann.leader === false ? null : leaderStart(b, a);
  if (s) {
    const style = ann.arrowStyle || 'arrow';
    const lwL = leaderWidth(ann);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = lwL + 2 * CALLOUT_HALO;
    leaderPath(ctx, s, a, arrowSize(ann), style, true);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lwL;
    leaderPath(ctx, s, a, arrowSize(ann), style, false);
  }
  // The box with a white margin, so the linework does not touch the frame.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(b.x - CALLOUT_MARGIN, b.y - CALLOUT_MARGIN, b.width + 2 * CALLOUT_MARGIN, b.height + 2 * CALLOUT_MARGIN);
  const photos = Array.isArray(ann.capturePhotos) ? ann.capturePhotos : [];
  const src = ann.photoPreview?.dataUrl || photos[0]?.dataUrl;
  const img = imageFor(src);
  if (img) {
    // Contain the photo in the image area.
    const r = Math.min(lay.image.width / img.naturalWidth, lay.image.height / img.naturalHeight);
    const w = img.naturalWidth * r;
    const h = img.naturalHeight * r;
    ctx.drawImage(img, lay.image.x + (lay.image.width - w) / 2, lay.image.y + (lay.image.height - h) / 2, w, h);
  } else {
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(lay.image.x, lay.image.y, lay.image.width, lay.image.height);
  }
  if (lay.caption) {
    ctx.fillStyle = '#111827';
    ctx.font = CANVAS_FONT(CAPTION_FONT);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    lines.forEach((t, i) => {
      const y = lay.caption.baselines[i];
      if (y <= b.y + b.height) ctx.fillText(t, lay.caption.x, y);
    });
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.strokeRect(b.x, b.y, b.width, b.height);
  const badge = photoBadgeText(photos.length);
  if (badge) {
    const r = Math.max(7, Math.min(b.width, b.height) * 0.09);
    const cx = b.x + b.width - r - 2;
    const cy = b.y + r + 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#f97316';
    ctx.fill();
    ctx.lineWidth = Math.max(1, r * 0.18);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#111827';
    ctx.font = `bold ${r * 1.15}px Helvetica, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, cx, cy + r * 0.05);
  }
  ctx.restore();
}

// ── PDF appearance ─────────────────────────────────────────────────────────

const n = (v) => (Math.round(v * 1000) / 1000).toString();
function rgb(hex) {
  const m = /^#?([0-9a-f]{6})$/iu.exec(String(hex || ''));
  const v = m ? parseInt(m[1], 16) : 0x1d4ed8;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255].map(n).join(' ');
}

/** Text for a PDF literal string in WinAnsi (Helvetica): the ellipsis as \205, other non-ASCII as '?'. */
function pdfLiteral(text) {
  return String(text).replace(/[^\x20-\x7e…]/gu, '?').replace(/[()\\]/gu, (c) => `\\${c}`).replace(/…/gu, '\\205');
}

/**
 * The appearance stream content of a callout, in a form whose origin is the
 * lower left of `bounds` (y up). `imageSize` { width, height } of the image
 * drawn as /Img (null: none), `textWidth(text, size)` for the caption, with
 * Helvetica as /F1 (pure; tested).
 */
export function photoCalloutAppearance(ann, bounds, imageSize, textWidth = (t, sz) => t.length * sz * 0.5) {
  const b = calloutBox(ann);
  const a = calloutAnchor(ann);
  const H = bounds.height;
  const X = (x) => x - bounds.x;
  const Y = (y) => H - (y - bounds.y);
  const color = rgb(ann.color || '#1d4ed8');
  const lw = ann.lineWidth || 1.5;
  const lines = calloutCaptionLines(ann, textWidth);
  const lay = calloutLayout(ann, lines.length);
  const ops = ['q', '1 J', '1 j'];
  const s = ann.leader === false ? null : leaderStart(b, a);
  if (s) {
    const style = ann.arrowStyle || 'arrow';
    const size = arrowSize(ann);
    const [p1, p2] = headPoints(s, a, size);
    const line = `${n(X(s.x))} ${n(Y(s.y))} m ${n(X(a.x))} ${n(Y(a.y))} l S`;
    const r = size * 0.4;
    const k = r * 0.5523;
    const cx = X(a.x), cy = Y(a.y);
    const dot = [`${n(cx + r)} ${n(cy)} m ${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c`,
      `${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c`,
      `${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c`,
      `${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c`];
    const tri = `${n(X(a.x))} ${n(Y(a.y))} m ${n(X(p1.x))} ${n(Y(p1.y))} l ${n(X(p2.x))} ${n(Y(p2.y))} l h`;
    const open = `${n(X(p1.x))} ${n(Y(p1.y))} m ${n(X(a.x))} ${n(Y(a.y))} l ${n(X(p2.x))} ${n(Y(p2.y))} l S`;
    const head = (halo) => {
      if (style === 'arrow') return [`${tri} ${halo ? 'S' : 'f'}`];
      if (style === 'open') return [open];
      if (style === 'dot') return [...dot.slice(0, 3), `${dot[3]} ${halo ? 'S' : 'f'}`];
      return [];
    };
    // The white halo, then the leader and its head.
    ops.push('1 1 1 RG', `${n(leaderWidth(ann) + 2 * CALLOUT_HALO)} w`, line, ...head(true));
    ops.push(`${color} RG`, `${color} rg`, `${n(leaderWidth(ann))} w`, line, ...head(false));
  }
  // The box with its white margin.
  const M = CALLOUT_MARGIN;
  ops.push('1 1 1 rg', `${n(X(b.x) - M)} ${n(Y(b.y + b.height) - M)} ${n(b.width + 2 * M)} ${n(b.height + 2 * M)} re f`);
  if (imageSize?.width > 0 && imageSize?.height > 0) {
    const r = Math.min(lay.image.width / imageSize.width, lay.image.height / imageSize.height);
    const w = imageSize.width * r;
    const h = imageSize.height * r;
    const ix = lay.image.x + (lay.image.width - w) / 2;
    const iy = lay.image.y + (lay.image.height - h) / 2;
    ops.push('q', `${n(w)} 0 0 ${n(h)} ${n(X(ix))} ${n(Y(iy + h))} cm`, '/Img Do', 'Q');
  }
  if (lay.caption) {
    lines.forEach((t, i) => {
      const y = lay.caption.baselines[i];
      if (y > b.y + b.height) return;
      ops.push('BT', '0.067 0.094 0.153 rg', `/F1 ${n(CAPTION_FONT)} Tf`, `${n(X(lay.caption.x))} ${n(Y(y))} Td`, `(${pdfLiteral(t)}) Tj`, 'ET');
    });
  }
  ops.push(`${color} RG`, `${n(lw)} w`, `${n(X(b.x))} ${n(Y(b.y + b.height))} ${n(b.width)} ${n(b.height)} re S`);
  // The count badge, as on screen.
  const badge = photoBadgeText(Array.isArray(ann.capturePhotos) ? ann.capturePhotos.length : 0);
  if (badge) {
    const r = Math.max(7, Math.min(b.width, b.height) * 0.09);
    const cx = X(b.x + b.width - r - 2), cy = Y(b.y + r + 2), k = r * 0.5523;
    ops.push('0.976 0.451 0.086 rg', '1 1 1 RG', `${n(Math.max(1, r * 0.18))} w`,
      `${n(cx + r)} ${n(cy)} m ${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c`,
      `${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c`,
      `${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c`,
      `${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c b`);
    const size = r * 1.15;
    const tw = textWidth(badge, size);
    ops.push('BT', '0.067 0.094 0.153 rg', `/F1 ${n(size)} Tf`, `${n(cx - tw / 2)} ${n(cy - size * 0.35)} Td`, `(${badge}) Tj`, 'ET');
  }
  ops.push('Q');
  return ops.join('\n');
}

/** The record saved in /OPS_PhotoCalloutV1 (the box and anchor in PDF space come from the saver). */
export function calloutRecord(ann, pdfBox, pdfAnchor) {
  return JSON.stringify({
    v: 1, box: pdfBox.map((v) => Math.round(v * 100) / 100), anchor: pdfAnchor.map((v) => Math.round(v * 100) / 100),
    color: ann.color || '#1d4ed8', lineWidth: ann.lineWidth || 1.5, leader: ann.leader !== false,
    arrowStyle: ARROW_STYLES.includes(ann.arrowStyle) ? ann.arrowStyle : 'arrow', caption: ann.caption !== false,
  });
}

/** A record read from a PDF (untrusted), or null. */
export function parseCalloutRecord(text) {
  if (typeof text !== 'string' || text.length > 2048) return null;
  try {
    const r = JSON.parse(text);
    if (!r || r.v !== 1 || !Array.isArray(r.box) || r.box.length !== 4 || !Array.isArray(r.anchor) || r.anchor.length !== 2) return null;
    if (![...r.box, ...r.anchor].every((v) => Number.isFinite(v))) return null;
    return {
      box: r.box, anchor: r.anchor,
      color: /^#[0-9a-f]{6}$/iu.test(r.color) ? r.color : '#1d4ed8',
      lineWidth: Number.isFinite(r.lineWidth) ? Math.min(12, Math.max(0.25, r.lineWidth)) : 1.5,
      leader: r.leader !== false,
      arrowStyle: ARROW_STYLES.includes(r.arrowStyle) ? r.arrowStyle : 'arrow',
      caption: r.caption !== false,
    };
  } catch { return null; }
}
