// Ordinary circular markup. The stored sweep goes forward in page coordinates.
import { MIN_VORM_MAAT_PT } from './minimummaat.js';

export function calculateArcFrom3Points(p1, p2, p3) {
  const ax = p1.x, ay = p1.y;
  const bx = p2.x, by = p2.y;
  const cx = p3.x, cy = p3.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-10) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const radius = Math.sqrt((ax - ux) * (ax - ux) + (ay - uy) * (ay - uy));
  // Alleen een technische wacht: de collineariteitstest hierboven vangt de
  // ontaarde gevallen al. Een vaste ondergrens van 1 pt verbood bogen met een
  // werkelijke straal onder 35 mm op een tekening 1:100.
  if (!Number.isFinite(radius) || radius < MIN_VORM_MAAT_PT) return null;

  const startAngle = Math.atan2(p1.y - uy, p1.x - ux);
  const midAngle = Math.atan2(p2.y - uy, p2.x - ux);
  const endAngle = Math.atan2(p3.y - uy, p3.x - ux);

  function normalizeAngle(a) { return ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); }
  const ns = normalizeAngle(startAngle);
  const nm = normalizeAngle(midAngle);
  const ne = normalizeAngle(endAngle);
  const ccwSpan = normalizeAngle(ne - ns);
  const midInCcw = normalizeAngle(nm - ns) <= ccwSpan;

  if (midInCcw) {
    return { centerX: ux, centerY: uy, radius, startAngle, endAngle };
  } else {
    return { centerX: ux, centerY: uy, radius, startAngle: endAngle, endAngle: startAngle };
  }
}

const angle = a => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const point = (arc, a) => ({ x: arc.centerX + arc.radius * Math.cos(a), y: arc.centerY + arc.radius * Math.sin(a) });

export function markupArcGrips(arc) {
  const { startAngle: start, endAngle: end } = arc;
  return [start, start + angle(end - start) / 2, end].map(a => point(arc, a));
}

export function reshapeArc(arc, node, dx, dy) {
  const grips = markupArcGrips(arc);
  if (!grips[node]) return null;
  grips[node].x += dx;
  grips[node].y += dy;
  return calculateArcFrom3Points(...grips);
}

// Use the visible span, including any cardinal extrema, for pointer placement.
export function markupArcBounds(arc) {
  const { startAngle, endAngle } = arc;
  const points = markupArcGrips(arc);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2;
    if (angle(a - startAngle) <= angle(endAngle - startAngle)) points.push(point(arc, a));
  }
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function onArc(arc, x, y, tolerance) {
  const dx = x - arc.centerX, dy = y - arc.centerY;
  return angle(Math.atan2(dy, dx) - arc.startAngle) <= angle(arc.endAngle - arc.startAngle)
    && Math.abs(Math.hypot(dx, dy) - arc.radius) < tolerance;
}
