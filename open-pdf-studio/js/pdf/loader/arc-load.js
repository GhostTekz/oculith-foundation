// An arc read back from its PDF annotation.
//
// The saver writes an arc as a /PolyLine of 37 points along it (what other
// readers draw) with /OPS_Subtype arc and the arc itself in five keys:
//   /OPS_CenterX /OPS_CenterY   the centre
//   /OPS_Radius                 the radius
//   /OPS_StartAngle /OPS_EndAngle   radians, from the x axis towards y
// all in the editor's page space of the page as it lies in the file (top
// left origin, y down, before /Rotate; page points times the user unit). On
// a page with /Rotate the saver turned the centre and the angles from the
// page as shown into that space (saver/rotatie-mapper.js, saver/utils.js
// boogHoekenNaRotatie); this turns them back.
//
// Until now nothing read those keys: a saved arc came back as the 37-point
// polyline. It now comes back as the arc, with the values it was saved with
// (/OPS_ExactV1 gives centre, radius and angles back bit for bit where the
// turn through page space left rounding).
//
// Only what the file says: a /PolyLine without all five keys stays the
// polyline it is, and so does one whose points no longer lie on the arc the
// keys describe (another program moved or reshaped it and kept the keys).

/** The five numbers of /OPS_Center*, /OPS_Radius and /OPS_*Angle, or null. */
export function arcKeys(values) {
  const { centerX, centerY, radius, startAngle, endAngle } = values || {};
  const all = [centerX, centerY, radius, startAngle, endAngle];
  return all.every((v) => typeof v === 'number' && Number.isFinite(v)) && radius > 0
    ? { centerX, centerY, radius, startAngle, endAngle } : null;
}

/**
 * The arc of `keys` in the page as shown. `rotation`: the page's /Rotate;
 * `width`, `height`: the size of the page as shown (the viewport at scale 1).
 * The inverse of what the saver did for a rotated page.
 */
export function arcOnShownPage(keys, rotation, width, height) {
  const rot = ((Number(rotation) % 360) + 360) % 360;
  const { centerX: x, centerY: y, radius, startAngle, endAngle } = keys;
  if (rot === 90) return { centerX: width - y, centerY: x, radius, startAngle: startAngle + Math.PI / 2, endAngle: endAngle + Math.PI / 2 };
  if (rot === 180) return { centerX: width - x, centerY: height - y, radius, startAngle: startAngle - Math.PI, endAngle: endAngle - Math.PI };
  if (rot === 270) return { centerX: y, centerY: height - x, radius, startAngle: startAngle - Math.PI / 2, endAngle: endAngle - Math.PI / 2 };
  return { centerX: x, centerY: y, radius, startAngle, endAngle };
}

// A point written with full precision and read back is off by rounding only;
// an arc that was moved or reshaped is off by far more.
const TOLERANCE = 1e-4;

/**
 * Whether `points` (the polyline of the annotation, in the page as shown)
 * are the points the saver writes for `arc`: the first on its start, the
 * last on its end, every one on its circle.
 */
export function pointsFollowArc(points, arc) {
  if (!Array.isArray(points) || points.length < 2) return false;
  const tolerance = TOLERANCE * Math.max(1, arc.radius);
  const end = arc.endAngle < arc.startAngle ? arc.endAngle + 2 * Math.PI : arc.endAngle;
  const at = (angle) => ({ x: arc.centerX + arc.radius * Math.cos(angle), y: arc.centerY + arc.radius * Math.sin(angle) });
  const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) <= tolerance;
  if (!near(points[0], at(arc.startAngle)) || !near(points[points.length - 1], at(end))) return false;
  return points.every((p) => Math.abs(Math.hypot(p.x - arc.centerX, p.y - arc.centerY) - arc.radius) <= tolerance);
}
