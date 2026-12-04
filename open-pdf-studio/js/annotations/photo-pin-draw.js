// The look of a photo pin (issue-pin.js isPhotoPin): a speech bubble with a
// camera, its tail on the tapped point, a badge with the number of photos
// when there are more than one, and a halo (a light ring inside a dark one)
// so it reads on white paper and on dense linework alike. One geometry for
// the canvas (drawPhotoPin) and the saved appearance (photoPinAppearance),
// so other PDF readers show the same bubble.
//
// On screen the bubble is at least PHOTO_PIN_MIN_PX wide and is hit within
// PHOTO_PIN_HIT_PX round its middle. Pins whose bubbles would overlap at the
// current zoom are drawn as one cluster bubble with the number of pins
// (clusterPhotoPins); a tap on it zooms in.
// No DOM, no app state: node tests load it.

export const PHOTO_PIN_ASPECT = 1.25;
export const PHOTO_PIN_MIN_PX = 32;
export const PHOTO_PIN_HIT_PX = 48;
export const PHOTO_PIN_COLOR = '#1d4ed8';
const BADGE_COLOR = '#f97316';

/** The badge text for a photo count: none for one, "9+" above nine. */
export function photoBadgeText(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 1) return '';
  return n > 9 ? '9+' : String(n);
}

/** Bubble geometry in a box of width w, y down. */
export function photoPinGeometry(width) {
  const w = Math.max(4, width);
  const h = w * PHOTO_PIN_ASPECT;
  const halo = Math.max(0.5, w * 0.06);
  // The halo is stroked on the outline: keep it inside the box (the saved
  // appearance is clipped to its box).
  const m = halo * 1.5;
  const bodyH = w * 0.9;
  const r = w * 0.22;
  const tailW = w * 0.32;
  return {
    w, h, bodyH, r, m, left: m, right: w - m, top: m,
    tail: { left: w / 2 - tailW / 2, right: w / 2 + tailW / 2, tipX: w / 2, tipY: h - m * 0.7 },
    // The camera: a body, its top bump and the lens.
    cam: { x: w * 0.2, y: w * 0.3, w: w * 0.6, h: w * 0.4, bumpX: w * 0.38, bumpW: w * 0.24, bumpH: w * 0.08 },
    lens: { cx: w / 2, cy: w * 0.5, r: w * 0.12 },
    // Inside the box (the saved appearance is clipped to it), over the camera's corner.
    badge: { cx: w * 0.79, cy: w * 0.21, r: w * 0.2 },
    halo,
  };
}

/** The box of a pin whose tip is at (x, y). */
export function photoPinBoxAt(x, y, width) {
  const h = width * PHOTO_PIN_ASPECT;
  return { x: x - width / 2, y: y - h, width, height: h };
}

/** The box a pin shows in at `cssPerUnit`: its own, or larger round the same tip. */
export function photoPinDisplayBox(ann, cssPerUnit, minPx = PHOTO_PIN_MIN_PX) {
  const w0 = ann.width || 30;
  const h0 = ann.height || w0 * PHOTO_PIN_ASPECT;
  const w = cssPerUnit > 0 ? Math.max(w0, minPx / cssPerUnit) : w0;
  if (w === w0) return { x: ann.x, y: ann.y, width: w0, height: h0 };
  const tipX = ann.x + w0 / 2;
  const tipY = ann.y + h0;
  const h = w * (h0 / w0);
  return { x: tipX - w / 2, y: tipY - h, width: w, height: h };
}

/** The area that takes a tap: the shown box, grown to `hitPx` square round its middle. */
export function photoPinHitBox(ann, cssPerUnit, hitPx = PHOTO_PIN_HIT_PX, minPx = PHOTO_PIN_MIN_PX) {
  const b = photoPinDisplayBox(ann, cssPerUnit, minPx);
  const side = cssPerUnit > 0 ? hitPx / cssPerUnit : 0;
  const w = Math.max(b.width, side);
  const h = Math.max(b.height, side);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
}

/**
 * Pins (on one page) whose tap areas overlap at `cssPerUnit` join one
 * cluster. Returns Map(ann.id -> { leader, members }) for the pins in a
 * cluster of two or more; the leader draws the cluster (pure; tested).
 */
export function clusterPhotoPins(pins, cssPerUnit, hitPx = PHOTO_PIN_HIT_PX) {
  const out = new Map();
  if (!(cssPerUnit > 0)) return out;
  const reach = hitPx / cssPerUnit;
  const centre = (a) => { const b = photoPinDisplayBox(a, cssPerUnit); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const groups = [];
  for (const pin of pins) {
    const c = centre(pin);
    const g = groups.find((grp) => Math.abs(grp.c.x - c.x) < reach && Math.abs(grp.c.y - c.y) < reach);
    if (g) g.members.push(pin);
    else groups.push({ c, members: [pin] });
  }
  for (const g of groups) {
    if (g.members.length < 2) continue;
    const entry = { leader: g.members[0], members: g.members };
    for (const m of g.members) out.set(m.id, entry);
  }
  return out;
}

function roundedBubblePath(ctx, g) {
  const { left: L, right: R, top: T, bodyH, r, tail } = g;
  ctx.beginPath();
  ctx.moveTo(L + r, T);
  ctx.lineTo(R - r, T);
  ctx.arcTo(R, T, R, T + r, r);
  ctx.lineTo(R, bodyH - r);
  ctx.arcTo(R, bodyH, R - r, bodyH, r);
  ctx.lineTo(tail.right, bodyH);
  ctx.lineTo(tail.tipX, tail.tipY);
  ctx.lineTo(tail.left, bodyH);
  ctx.lineTo(L + r, bodyH);
  ctx.arcTo(L, bodyH, L, bodyH - r, r);
  ctx.lineTo(L, T + r);
  ctx.arcTo(L, T, L + r, T, r);
  ctx.closePath();
}

/**
 * Draws a photo pin (or a cluster) in `box` on a 2D context, y down.
 * `count`: photos on the pin; `cluster`: pins in the cluster (0: none).
 */
export function drawPhotoPinBox(ctx, box, { count = 1, cluster = 0 } = {}) {
  const g = photoPinGeometry(box.width);
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.lineJoin = 'round';
  // Halo: dark outside, light inside, then the bubble.
  roundedBubblePath(ctx, g);
  ctx.lineWidth = g.halo * 3;
  ctx.strokeStyle = 'rgba(17,24,39,0.85)';
  ctx.stroke();
  ctx.lineWidth = g.halo * 1.6;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = PHOTO_PIN_COLOR;
  ctx.fill();
  if (cluster > 1) {
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${g.w * 0.42}px Helvetica, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cluster > 99 ? '99+' : String(cluster), g.w / 2, g.bodyH / 2);
  } else {
    const { cam, lens } = g;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cam.bumpX, cam.y - cam.bumpH, cam.bumpW, cam.bumpH + 0.5);
    ctx.fillRect(cam.x, cam.y, cam.w, cam.h);
    ctx.beginPath();
    ctx.arc(lens.cx, lens.cy, lens.r, 0, Math.PI * 2);
    ctx.fillStyle = PHOTO_PIN_COLOR;
    ctx.fill();
    const badge = photoBadgeText(count);
    if (badge) {
      ctx.beginPath();
      ctx.arc(g.badge.cx, g.badge.cy, g.badge.r, 0, Math.PI * 2);
      ctx.fillStyle = BADGE_COLOR;
      ctx.fill();
      ctx.lineWidth = g.halo;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = '#111827';
      ctx.font = `bold ${g.badge.r * (badge.length > 1 ? 1.05 : 1.35)}px Helvetica, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge, g.badge.cx, g.badge.cy + g.badge.r * 0.05);
    }
  }
  ctx.restore();
}

const n = (v) => (Math.round(v * 1000) / 1000).toString();

function hexRgb(hex) {
  const v = parseInt(String(hex).replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255].map(n).join(' ');
}

// A quarter circle as one Bézier: from the current point round the corner.
const K = 0.5523;

function bubbleOps(g, Y) {
  const { left: L, right: R, top: T, bodyH, r, tail } = g;
  const k = r * K;
  return [
    `${n(L + r)} ${n(Y(T))} m`,
    `${n(R - r)} ${n(Y(T))} l`,
    `${n(R - r + k)} ${n(Y(T))} ${n(R)} ${n(Y(T + r - k))} ${n(R)} ${n(Y(T + r))} c`,
    `${n(R)} ${n(Y(bodyH - r))} l`,
    `${n(R)} ${n(Y(bodyH - r + k))} ${n(R - r + k)} ${n(Y(bodyH))} ${n(R - r)} ${n(Y(bodyH))} c`,
    `${n(tail.right)} ${n(Y(bodyH))} l`,
    `${n(tail.tipX)} ${n(Y(tail.tipY))} l`,
    `${n(tail.left)} ${n(Y(bodyH))} l`,
    `${n(L + r)} ${n(Y(bodyH))} l`,
    `${n(L + r - k)} ${n(Y(bodyH))} ${n(L)} ${n(Y(bodyH - r + k))} ${n(L)} ${n(Y(bodyH - r))} c`,
    `${n(L)} ${n(Y(T + r))} l`,
    `${n(L)} ${n(Y(T + r - k))} ${n(L + r - k)} ${n(Y(T))} ${n(L + r)} ${n(Y(T))} c`,
    'h',
  ];
}

function circleOps(cx, cy, r) {
  const k = r * K;
  return [
    `${n(cx + r)} ${n(cy)} m`,
    `${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c`,
    `${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c`,
    `${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c`,
    `${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c`,
    'h',
  ];
}

/**
 * The appearance stream content of a photo pin in a (w × h) box, y up, with
 * Helvetica-Bold as /F1 for the badge. `textWidth(text, size)` measures it.
 */
export function photoPinAppearance(width, count = 1, textWidth = (t, s) => t.length * s * 0.6) {
  const g = photoPinGeometry(width);
  const Y = (y) => g.h - y;
  const path = bubbleOps(g, Y);
  const { cam, lens } = g;
  const ops = [
    'q', '1 j',
    '0.067 0.094 0.153 RG', `${n(g.halo * 3)} w`, ...path, 'S',
    '1 1 1 RG', `${n(g.halo * 1.6)} w`, ...path, 'S',
    `${hexRgb(PHOTO_PIN_COLOR)} rg`, ...path, 'f',
    '1 1 1 rg',
    `${n(cam.bumpX)} ${n(Y(cam.y))} ${n(cam.bumpW)} ${n(cam.bumpH)} re f`,
    `${n(cam.x)} ${n(Y(cam.y + cam.h))} ${n(cam.w)} ${n(cam.h)} re f`,
    `${hexRgb(PHOTO_PIN_COLOR)} rg`, ...circleOps(lens.cx, Y(lens.cy), lens.r), 'f',
  ];
  const badge = photoBadgeText(count);
  if (badge) {
    const size = g.badge.r * (badge.length > 1 ? 1.05 : 1.35);
    const tw = textWidth(badge, size);
    ops.push(`${hexRgb(BADGE_COLOR)} rg`, '1 1 1 RG', `${n(g.halo)} w`, ...circleOps(g.badge.cx, Y(g.badge.cy), g.badge.r), 'B',
      'BT', '0.067 0.094 0.153 rg', `/F1 ${n(size)} Tf`, `${n(g.badge.cx - tw / 2)} ${n(Y(g.badge.cy) - size * 0.35)} Td`,
      `(${badge}) Tj`, 'ET');
  }
  ops.push('Q');
  return { content: ops.join('\n'), width: g.w, height: g.h };
}
