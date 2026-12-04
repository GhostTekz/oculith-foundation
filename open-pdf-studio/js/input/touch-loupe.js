// A loupe while a finger places a measuring or calibration point: the
// fingertip hides the spot it is on, so the page under it shows enlarged
// above the finger, with a cross where the point will go (on the lift).
// It copies the page's canvases (the page, its sharp cut-out, the markups),
// whichever lie under the finger, in either view.

const SIZE = 132;   // CSS px
const ZOOM = 2.5;
const GAP = 36;     // between the finger and the loupe

let el = null;

function ensure() {
  if (el) return el;
  el = document.createElement('canvas');
  el.className = 'touch-loupe';
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  return el;
}

/** Where the loupe goes for a finger at (x, y): above it, or below near the top edge. */
export function loupePlace(x, y, { size = SIZE, gap = GAP, width = 1e9 } = {}) {
  let left = Math.min(Math.max(x - size / 2, 4), width - size - 4);
  let top = y - gap - size;
  if (top < 4) top = y + gap;
  return { left, top };
}

export function showLoupe(x, y) {
  const c = ensure();
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== SIZE * dpr) { c.width = SIZE * dpr; c.height = SIZE * dpr; }
  const { left, top } = loupePlace(x, y, { width: window.innerWidth });
  c.style.left = `${left}px`;
  c.style.top = `${top}px`;
  c.style.display = 'block';
  const g = c.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  // The canvases under the finger, bottom first.
  const under = document.elementsFromPoint(x, y).filter((n) => n.tagName === 'CANVAS' && n !== c).reverse();
  const half = SIZE / 2 / ZOOM; // CSS px of the page around the finger
  for (const src of under) {
    const r = src.getBoundingClientRect();
    if (!r.width || !src.width) continue;
    const kx = src.width / r.width, ky = src.height / r.height;
    const sx = (x - r.left - half) * kx, sy = (y - r.top - half) * ky;
    try { g.drawImage(src, sx, sy, 2 * half * kx, 2 * half * ky, 0, 0, c.width, c.height); } catch { /* a canvas not drawn yet */ }
  }
  // The cross where the point goes.
  const m = c.width / 2;
  g.strokeStyle = 'rgba(255, 122, 0, 0.95)';
  g.lineWidth = Math.max(1, dpr);
  g.beginPath();
  g.moveTo(m - 14 * dpr, m); g.lineTo(m - 4 * dpr, m);
  g.moveTo(m + 4 * dpr, m); g.lineTo(m + 14 * dpr, m);
  g.moveTo(m, m - 14 * dpr); g.lineTo(m, m - 4 * dpr);
  g.moveTo(m, m + 4 * dpr); g.lineTo(m, m + 14 * dpr);
  g.stroke();
}

export function hideLoupe() {
  if (el) el.style.display = 'none';
}
