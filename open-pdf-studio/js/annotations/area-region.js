// The filled region of an area and its size: one definition for the live
// preview, the committed and stored value, the schedules, the hit test and
// the fill that is painted on screen and saved in the file.
//
// THE DEFINITION
//   * Each ring is read with the non-zero rule, so a ring that crosses
//     itself covers all of its lobes (a bow tie counts both triangles).
//   * A ring's depth is the number of other rings that enclose it
//     (vlak-ringen.js). Rings at an even depth are parts, rings at an odd
//     depth are cut-outs.
//   * The region is built outwards in: the parts at depth 0 are united, the
//     cut-outs at depth 1 are taken out, the parts at depth 2 (islands) are
//     put back, and so on. Parts that overlap are therefore counted once.
//
// Rings that never touch themselves or each other are nested or apart, and
// for those the alternating sum of the ring areas is exactly this region.
// That sum is returned unchanged in that case, so an area that was right
// before reads the same number, bit for bit. Only rings in contact go
// through the polygon boolean (polygon-clipping, already used by the
// cut-out tool), and its total replaces the sum only when the two differ by
// more than the declared tolerance.
//
// Rings here are plain {x, y} lists with arcs already expanded to chords.

import polygonClipping from 'polygon-clipping';

const EPSILON = 2 ** -52;

/** Reasons a value can differ from the earlier sum of ring areas. */
export const REASON_SELF_CROSSING = 'self-crossing';
export const REASON_OVERLAP_UNION = 'overlap-union';
export const REASON_NESTED_ISLAND = 'nested-island';
export const REASON_RING_ROLES = 'ring-roles';

// How much work one outline may ask of the polygon boolean, counted as
// vertices plus the segment pairs that meet. The boolean's time grows with
// that count, and it runs on the thread that draws the window. Measured on
// a random scribble: 1,400 is about 25 ms, 5,500 about 50 ms, 19,500 about
// 230 ms, 41,000 about 550 ms and 125,000 (1,000 vertices) 1.7 to 3 s.
//   LIVE     while the pointer moves: over it, the preview shows the ring
//            sum, marked provisional, and the committed shape is measured.
//   COMMIT   for a stored value: over it, the value is the ring sum marked
//            approximate, and the person is told.
export const LIVE_WORK_BUDGET = 1500;
export const COMMIT_WORK_BUDGET = 20000;

/** Signed shoelace area of one ring. */
function signedArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/**
 * The earlier rule: parts added, cut-outs subtracted, each by the absolute
 * shoelace of its ring. Exact for rings that are nested or apart; wrong for
 * overlapping parts (counted twice) and for a ring that crosses itself (its
 * lobes cancel). Kept to recognise values stored by that rule.
 */
export function ringSumArea(rings, depths) {
  let total = 0;
  for (let i = 0; i < rings.length; i++) {
    if (rings[i].length < 3) continue;
    total += (depths[i] % 2 === 0 ? 1 : -1) * Math.abs(signedArea(rings[i]));
  }
  return Math.max(0, total);
}

/**
 * Largest difference between two area totals of the same rings that is only
 * arithmetic, in page units squared.
 *
 * Coordinates are doubles. A shoelace term x*y is rounded to within
 * EPSILON * M^2 (M the largest coordinate magnitude), a ring of n vertices
 * sums n such terms, and a crossing point computed by the boolean is within
 * a few units in the last place of M. `8 * EPSILON * n * M^2` covers both
 * with room to spare; the fixed 1e-6 and the 1e-9 relative part keep the
 * bound from collapsing for tiny shapes near the origin. For a 12 by 10
 * shape of a dozen vertices this is 1.0e-6; for 5,000 vertices on a
 * 3,000-point sheet it is about 0.09 page points squared in 7 million.
 */
export function areaTolerance(rings, expected = 0) {
  let n = 0;
  let m = 0;
  for (const ring of rings) {
    for (const p of ring) {
      n += 1;
      const ax = Math.abs(p.x), ay = Math.abs(p.y);
      if (ax > m) m = ax;
      if (ay > m) m = ay;
    }
  }
  return 1e-6 + 1e-9 * Math.abs(expected) + 8 * EPSILON * n * m * m;
}

/** Drop repeated neighbours and a closing point equal to the first. */
function cleanRing(ring, eps) {
  const out = [];
  for (const p of ring) {
    // A vertex with no number is a vertex that is not there.
    if (!p || Number.isNaN(p.x) || Number.isNaN(p.y) || typeof p.x !== 'number' || typeof p.y !== 'number') continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) <= eps && Math.abs(last.y - p.y) <= eps) continue;
    out.push(p);
  }
  while (out.length > 1
    && Math.abs(out[0].x - out[out.length - 1].x) <= eps
    && Math.abs(out[0].y - out[out.length - 1].y) <= eps) out.pop();
  return out;
}

function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Whether two segments cross, touch or come within `eps` of each other. */
function segmentsInContact(s, t, eps) {
  const d1 = (t.bx - t.ax) * (s.ay - t.ay) - (t.by - t.ay) * (s.ax - t.ax);
  const d2 = (t.bx - t.ax) * (s.by - t.ay) - (t.by - t.ay) * (s.bx - t.ax);
  const d3 = (s.bx - s.ax) * (t.ay - s.ay) - (s.by - s.ay) * (t.ax - s.ax);
  const d4 = (s.bx - s.ax) * (t.by - s.ay) - (s.by - s.ay) * (t.bx - s.ax);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return pointSegmentDistance(s.ax, s.ay, t.ax, t.ay, t.bx, t.by) <= eps
    || pointSegmentDistance(s.bx, s.by, t.ax, t.ay, t.bx, t.by) <= eps
    || pointSegmentDistance(t.ax, t.ay, s.ax, s.ay, s.bx, s.by) <= eps
    || pointSegmentDistance(t.bx, t.by, s.ax, s.ay, s.bx, s.by) <= eps;
}

/** Neighbours on a ring share a vertex; they are in contact only when one folds back on the other. */
function foldsBack(first, second, eps) {
  // `second` starts where `first` ends.
  const ux = first.ax - first.bx, uy = first.ay - first.by;
  const vx = second.bx - second.ax, vy = second.by - second.ay;
  if (ux * vx + uy * vy <= 0) return false;
  const shorter = Math.hypot(ux, uy) <= Math.hypot(vx, vy)
    ? pointSegmentDistance(first.ax, first.ay, second.ax, second.ay, second.bx, second.by)
    : pointSegmentDistance(second.bx, second.by, first.ax, first.ay, first.bx, first.by);
  return shorter <= eps;
}

/**
 * Which rings touch or cross: `self` when a ring meets itself, `between`
 * when two different rings meet, and `count`, the number of segment pairs
 * in contact (counting stops at `limit`). `within` (page units, optional):
 * segments that come closer than that count as meeting too. A sweep over the segments sorted
 * by their left end; near linear for drawn shapes, quadratic only when most
 * segments span the same stretch of x.
 */
export function ringContacts(rings, limit = Infinity, within = null) {
  let extent = 1;
  for (const ring of rings) for (const p of ring) {
    const a = Math.max(Math.abs(p.x), Math.abs(p.y));
    if (a > extent) extent = a;
  }
  // `within`: count segments closer than this as in contact as well.
  const eps = Math.max(extent * 1e-9, Number.isFinite(within) && within > 0 ? within : 0);
  const segments = [];
  rings.forEach((ring, r) => {
    const n = ring.length;
    if (n < 3) return;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      segments.push({
        r, i, n, ax: a.x, ay: a.y, bx: b.x, by: b.y,
        minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y),
      });
    }
  });
  segments.sort((p, q) => p.minX - q.minX);
  let self = false;
  let between = false;
  let count = 0;
  let active = [];
  for (const s of segments) {
    const kept = [];
    for (const t of active) {
      if (t.maxX < s.minX - eps) continue;
      kept.push(t);
      if (t.maxY < s.minY - eps || t.minY > s.maxY + eps) continue;
      const sameRing = t.r === s.r;
      let contact;
      if (sameRing && (s.i + 1) % s.n === t.i) contact = foldsBack(s, t, eps);
      else if (sameRing && (t.i + 1) % t.n === s.i) contact = foldsBack(t, s, eps);
      else contact = segmentsInContact(s, t, eps);
      if (!contact) continue;
      count += 1;
      if (sameRing) self = true;
      else between = true;
    }
    kept.push(s);
    active = kept;
    if (count >= limit) break;
  }
  return { self, between, count };
}

// `nudge` > 0 moves every vertex by a fixed, repeatable amount below that
// size (the same outline always moves the same way).
function closedPairs(ring, nudge = 0, salt = 0) {
  if (!(nudge > 0)) return ring.map((p) => [p.x, p.y]);
  return ring.map((p, i) => {
    const a = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
    const b = Math.sin((i + 1) * 39.3468 + salt * 11.135) * 24634.6345;
    return [p.x + (a - Math.floor(a) - 0.5) * nudge, p.y + (b - Math.floor(b) - 0.5) * nudge];
  });
}

/**
 * Whether any ring of `rings` ({x, y} lists, arcs expanded) comes within
 * `distance` of itself (away from its own corners) or of another ring.
 */
export function ringsMeetWithin(rings, distance) {
  let extent = 1;
  for (const ring of rings) for (const p of ring) {
    if (!p) continue;
    const a = Math.max(Math.abs(p.x) || 0, Math.abs(p.y) || 0);
    if (a > extent) extent = a;
  }
  const clean = rings.map((ring) => cleanRing(ring, extent * 1e-12));
  const contacts = ringContacts(clean, 1, distance);
  return contacts.self || contacts.between;
}

/** Area of a polygon-clipping multipolygon (shells minus their holes). */
export function multiPolygonArea(polygons) {
  let total = 0;
  for (const polygon of polygons) {
    polygon.forEach((ring, index) => {
      let sum = 0;
      for (let k = 0; k + 1 < ring.length; k++) sum += ring[k][0] * ring[k + 1][1] - ring[k + 1][0] * ring[k][1];
      total += (index === 0 ? 1 : -1) * Math.abs(sum / 2);
    });
  }
  return total;
}

/** The region as a multipolygon: unite even depths, take out odd depths, outermost first. */
function regionPolygons(rings, depths, nudge = 0) {
  const levels = [...new Set(depths.filter((_, i) => rings[i].length >= 3))].sort((a, b) => a - b);
  let region = [];
  for (const level of levels) {
    const geoms = rings
      .filter((ring, i) => depths[i] === level && ring.length >= 3)
      .map((ring, k) => [closedPairs(ring, nudge, level * 131 + k)]);
    if (level % 2 === 0) {
      region = region.length ? polygonClipping.union(region, ...geoms) : polygonClipping.union(geoms[0], ...geoms.slice(1));
    } else if (region.length) {
      region = polygonClipping.difference(region, ...geoms);
    }
  }
  return region;
}

/**
 * The region of straight rings with their depths as a polygon-clipping
 * multipolygon, or null when the boolean gives up twice (the second time
 * with every vertex moved by less than a billionth of the sheet) or the
 * rings ask more work than `budget`. For comparing regions with each other
 * (quantities/group-net.js); an area's own number comes from netRegion.
 */
export function regionMultiPolygon(rawRings, depths, budget = COMMIT_WORK_BUDGET) {
  let extent = 1;
  let vertices = 0;
  for (const ring of rawRings) for (const p of ring) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    vertices += 1;
    extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y));
  }
  if (vertices > budget) return null;
  const rings = rawRings.map((ring) => cleanRing(ring, extent * 1e-12));
  if (!rings.some((ring) => ring.length >= 3)) return [];
  try {
    return regionPolygons(rings, depths);
  } catch {
    try { return regionPolygons(rings, depths, extent * 1e-9); } catch { return null; }
  }
}

/**
 * The area two regions (multipolygons) have in common, page units squared,
 * or null when the boolean gives up.
 */
export function sharedArea(a, b) {
  if (!a?.length || !b?.length) return 0;
  try {
    return multiPolygonArea(polygonClipping.intersection(a, b));
  } catch {
    return null;
  }
}

/**
 * The earlier native rule: every part united, then every cut-out taken out,
 * whatever their depth, so an island inside a cut-out was lost. Kept to
 * recognise values stored by a build that linked the geometry engine.
 */
export function flatUnionArea(rings, depths) {
  const usable = rings.map((ring, i) => ({ ring, depth: depths[i] })).filter((entry) => entry.ring.length >= 3);
  const parts = usable.filter((entry) => entry.depth % 2 === 0).map((entry) => [closedPairs(entry.ring)]);
  const cuts = usable.filter((entry) => entry.depth % 2 === 1).map((entry) => [closedPairs(entry.ring)]);
  if (!parts.length) return 0;
  try {
    let region = polygonClipping.union(parts[0], ...parts.slice(1));
    if (cuts.length && region.length) region = polygonClipping.difference(region, ...cuts);
    return multiPolygonArea(region);
  } catch {
    return null;
  }
}

/**
 * The net region of straight rings with their nesting depths.
 *
 * Returns
 *   area        page units squared
 *   sum         the sum of ring areas (parts added, cut-outs subtracted)
 *   exact       false when `area` is only the ring sum for rings in contact:
 *               the boolean failed twice (`failed`) or the outline asks more
 *               work than `budget` allows (`overBudget`)
 *   invalid     a coordinate is infinite: there is no area to give (0)
 *   changed     the region's area differs from the sum beyond the tolerance
 *   reason      why it differs: 'self-crossing', 'overlap-union', or both
 *               joined by '+' (null when unchanged)
 *   polygons    the region as [[[x, y], ...closed ring], ...holes] polygons
 *               when `changed`, else null (the drawn rings describe it)
 *   tolerance   the bound used
 *   plain       no ring touches or crosses itself or another ring
 */
export function netRegion(rawRings, depths, { budget = COMMIT_WORK_BUDGET } = {}) {
  let extent = 1;
  let vertices = 0;
  for (const ring of rawRings) for (const p of ring) {
    if (!p) continue;
    if (p.x === Infinity || p.x === -Infinity || p.y === Infinity || p.y === -Infinity) {
      return { area: 0, sum: 0, exact: false, invalid: true, changed: false, reason: null, polygons: null, tolerance: 0 };
    }
    vertices += 1;
    const a = Math.max(Math.abs(p.x) || 0, Math.abs(p.y) || 0);
    if (a > extent) extent = a;
  }
  const rings = rawRings.map((ring) => cleanRing(ring, extent * 1e-12));
  const sum = ringSumArea(rings, depths);
  const unchanged = { area: sum, sum, exact: true, changed: false, reason: null, polygons: null, tolerance: 0 };
  if (!rings.some((ring) => ring.length >= 3)) return unchanged;
  const contacts = ringContacts(rings, Math.max(1, budget - vertices + 1));
  // No ring meets itself or another: every rule there has been agrees.
  if (!contacts.self && !contacts.between) return { ...unchanged, plain: true };
  if (vertices + contacts.count > budget) return { ...unchanged, exact: false, overBudget: true };
  let polygons;
  let nudged = 0;
  try {
    polygons = regionPolygons(rings, depths);
  } catch {
    // The boolean gives up on some inputs where several crossings fall on
    // one point. With every vertex moved by less than a billionth of the
    // sheet the crossings separate; for measuring it is the same outline,
    // and the bound below is widened by what the move can change.
    nudged = extent * 1e-9;
    try {
      polygons = regionPolygons(rings, depths, nudged);
    } catch {
      return { ...unchanged, exact: false, failed: true };
    }
  }
  const area = multiPolygonArea(polygons);
  let perimeter = 0;
  if (nudged) for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const q = ring[(i + 1) % ring.length];
    perimeter += Math.hypot(q.x - ring[i].x, q.y - ring[i].y);
  }
  const tolerance = areaTolerance(rings, Math.max(area, sum)) + nudged * perimeter;
  if (!Number.isFinite(area)) return { ...unchanged, exact: false, failed: true };
  if (Math.abs(area - sum) <= tolerance) return { ...unchanged, tolerance };
  const reasons = [];
  if (contacts.self) reasons.push(REASON_SELF_CROSSING);
  if (contacts.between) reasons.push(REASON_OVERLAP_UNION);
  return {
    area,
    sum,
    exact: true,
    changed: true,
    reason: reasons.join('+'),
    polygons,
    tolerance,
  };
}

/** Whether (x, y) lies in a region returned by netRegion (even-odd over its rings). */
export function pointInPolygons(polygons, x, y) {
  let inside = false;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
  }
  return inside;
}
