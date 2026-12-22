// Crossings as snap points, and the choice between snap points.
//
// A column grid is drawn as long lines, often one path per line and often
// dashed or broken around the grid bubbles, so the point a user aims at on
// a grid (where two lines cross) is no vertex of the drawing: it has to be
// computed. This module finds the crossings of the line segments (and the
// ellipses of circle markups) that pass near the pointer, and picks the
// snap point among all candidates (vertices, midpoints, centres, crossings).
//
// Pure (no DOM, no app state) so the node tests cover the geometry.
//
// - Bounded: only segments that come within reach of the pointer take
//   part, nearest first, and at most cap*(cap-1)/2 pairs (cap =
//   INTERSECTION_SEGMENT_CAP) are tested per pointer move. Pairs that
//   cannot cross do not count: segments are sorted by direction, and two
//   within MIN_CROSSING_ANGLE_DEG of each other are never tested for a
//   crossing. Dense hatching near the pointer used to fill a cap on
//   segments with parallel lines and push out the two lines whose
//   crossing the user aimed at.
// - Parallel and collinear segments have no crossing (no single point).
// - An apparent crossing: two lines that would cross if one of them went
//   on a little (a dashed grid line whose gap falls on the crossing, a line
//   stopped short of another). It counts when the crossing is no further
//   than `gap` beyond the end of each segment, and it is marked `apparent`.
// - A broken line: a line drawn as separate pieces in a row (a dashed or
//   centre line written out dash by dash). The ends where one piece stops
//   and the next goes on are no corner anybody aims at; for a finger they
//   count no more than a midpoint, so the crossing in the gap wins.

/**
 * Sets the work per pointer move: at most cap*(cap-1)/2 pairs that can
 * cross are tested, and the nearest `cap` segments are also compared for
 * broken lines (brokenLineJoin).
 */
export const INTERSECTION_SEGMENT_CAP = 48;
/** Lines crossing at less than this angle (degrees) have no reliable crossing point. */
export const MIN_CROSSING_ANGLE_DEG = 0.5;
const MIN_SIN = Math.sin((MIN_CROSSING_ANGLE_DEG * Math.PI) / 180);
// Direction bins a little narrower than MIN_CROSSING_ANGLE_DEG: two
// segments in one bin are closer in direction than that, so
// segmentCrossing would give null for them.
const DIRECTION_BIN_RAD = 0.999 * ((MIN_CROSSING_ANGLE_DEG * Math.PI) / 180);
const ELLIPSE_BIN = 'ellipse';
// Inner steps per call at most, pairs skipped for their group included.
const STEPS_PER_PAIR = 8;

/** The direction bin of an item, ELLIPSE_BIN, or null for a point. */
function directionBin(it) {
  if (it.kind === 'ellipse') return ELLIPSE_BIN;
  const dx = it.x2 - it.x1;
  const dy = it.y2 - it.y1;
  if (!(Math.hypot(dx, dy) > 0)) return null;
  let a = Math.atan2(dy, dx);
  if (a < 0) a += Math.PI;
  if (a >= Math.PI) a -= Math.PI;
  return Math.floor(a / DIRECTION_BIN_RAD);
}
/**
 * An order of segments and ellipses by their own coordinates alone (a
 * segment before an ellipse), for the choices that would otherwise follow
 * the order the items arrived in.
 */
function compareItems(a, b) {
  const ae = a.kind === 'ellipse';
  const be = b.kind === 'ellipse';
  if (ae !== be) return ae ? 1 : -1;
  const keys = ae ? ELLIPSE_KEYS : SEGMENT_KEYS;
  for (const key of keys) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  return 0;
}
const SEGMENT_KEYS = ['x1', 'y1', 'x2', 'y2'];
const ELLIPSE_KEYS = ['cx', 'cy', 'rx', 'ry'];

/** Two snap points closer than this (page points) are the same point. */
export const COINCIDENT_PT = 1e-3;
// A crossing this close (page points) past a segment's end is on it:
// floating-point slack for a line that ends exactly on another.
const ON_SEGMENT_PT = 1e-6;

/** Distance from (px, py) to the segment (x1, y1)-(x2, y2). */
export function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Where two segments cross: { x, y, apparent } or null. `gap` (page
 * points, default 0) lets the crossing lie that far beyond the end of
 * either segment; such a crossing is `apparent: true`. Parallel, collinear
 * and nearly parallel (under MIN_CROSSING_ANGLE_DEG) segments give null.
 */
export function segmentCrossing(a, b, gap = 0) {
  const dx1 = a.x2 - a.x1;
  const dy1 = a.y2 - a.y1;
  const dx2 = b.x2 - b.x1;
  const dy2 = b.y2 - b.y1;
  const len1 = Math.hypot(dx1, dy1);
  const len2 = Math.hypot(dx2, dy2);
  if (!(len1 > 0) || !(len2 > 0)) return null;
  const denom = dx1 * dy2 - dy1 * dx2;
  if (!(Math.abs(denom) >= MIN_SIN * len1 * len2)) return null;
  const ex = b.x1 - a.x1;
  const ey = b.y1 - a.y1;
  const t = (ex * dy2 - ey * dx2) / denom;
  const u = (ex * dy1 - ey * dx1) / denom;
  // How far past each segment's ends the crossing lies, in page points.
  const past1 = (t < 0 ? -t : t > 1 ? t - 1 : 0) * len1;
  const past2 = (u < 0 ? -u : u > 1 ? u - 1 : 0) * len2;
  const past = Math.max(past1, past2);
  if (past > Math.max(gap, ON_SEGMENT_PT)) return null;
  // The crossing from the parameter on the longer segment: the shorter one
  // amplifies the rounding of t more.
  const x = len1 >= len2 ? a.x1 + t * dx1 : b.x1 + u * dx2;
  const y = len1 >= len2 ? a.y1 + t * dy1 : b.y1 + u * dy2;
  return { x, y, apparent: past > ON_SEGMENT_PT };
}

/**
 * Where a segment crosses an axis-aligned ellipse (centre cx, cy, radii rx,
 * ry): up to two points [{ x, y }], on the segment only.
 */
export function segmentEllipseCrossings(s, e) {
  if (!(e.rx > 0) || !(e.ry > 0)) return [];
  // Scale the ellipse to the unit circle.
  const ax = (s.x1 - e.cx) / e.rx;
  const ay = (s.y1 - e.cy) / e.ry;
  const bx = (s.x2 - s.x1) / e.rx;
  const by = (s.y2 - s.y1) / e.ry;
  const qa = bx * bx + by * by;
  if (!(qa > 0)) return [];
  const qb = 2 * (ax * bx + ay * by);
  const qc = ax * ax + ay * ay - 1;
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return [];
  const root = Math.sqrt(disc);
  const out = [];
  for (const t of disc === 0 ? [-qb / (2 * qa)] : [(-qb - root) / (2 * qa), (-qb + root) / (2 * qa)]) {
    if (t < -1e-12 || t > 1 + 1e-12) continue;
    out.push({ x: s.x1 + t * (s.x2 - s.x1), y: s.y1 + t * (s.y2 - s.y1) });
  }
  return out;
}

// Two pieces of one broken line: parallel, on the same line, apart by at
// most `gap`. Returns the two facing ends [{x, y}, {x, y}] or null.
const SAME_LINE_PT = 0.05;
export function brokenLineJoin(a, b, gap) {
  const dx = a.x2 - a.x1;
  const dy = a.y2 - a.y1;
  const len = Math.hypot(dx, dy);
  const len2 = Math.hypot(b.x2 - b.x1, b.y2 - b.y1);
  if (!(len > 0) || !(len2 > 0) || !(gap > 0)) return null;
  const ux = dx / len;
  const uy = dy / len;
  // Parallel, and b's ends on a's line.
  if (Math.abs(ux * (b.y2 - b.y1) - uy * (b.x2 - b.x1)) > MIN_SIN * len2) return null;
  const off = (x, y) => Math.abs((x - a.x1) * uy - (y - a.y1) * ux);
  if (off(b.x1, b.y1) > SAME_LINE_PT || off(b.x2, b.y2) > SAME_LINE_PT) return null;
  const along = (x, y) => (x - a.x1) * ux + (y - a.y1) * uy;
  const tb1 = along(b.x1, b.y1);
  const tb2 = along(b.x2, b.y2);
  const bLo = Math.min(tb1, tb2);
  const bHi = Math.max(tb1, tb2);
  const bAt = (t) => (t === tb1 ? { x: b.x1, y: b.y1 } : { x: b.x2, y: b.y2 });
  if (bLo >= len) {
    const g = bLo - len;
    return g > 0 && g <= gap ? [{ x: a.x2, y: a.y2 }, bAt(bLo)] : null;
  }
  if (bHi <= 0) {
    const g = -bHi;
    return g > 0 && g <= gap ? [{ x: a.x1, y: a.y1 }, bAt(bHi)] : null;
  }
  return null;
}

/**
 * The crossings near the pointer (px, py) as snap candidates
 * [{ x, y, type: 'intersection', apparent? }], each within `radius` of the
 * pointer. `items` are segments { x1, y1, x2, y2, group? } and ellipses
 * { kind: 'ellipse', cx, cy, rx, ry, group? }; two items of the same
 * (non-null) group (one markup) are not crossed with each other.
 * Options: `gap` (apparent crossings, page points, default 0), `cap`, and
 * `breaks`: an array that receives the facing ends of broken lines near the
 * pointer (for pickSnapCandidate). `markDrawing`: a crossing of two items
 * without a group (the drawing's own lines) gets `drawing: true`, for a
 * pick that tells the drawing from markups (pickSnapCandidate `drawingFirst`
 * and `aimAtEnds`).
 */
export function crossingCandidates(px, py, items, radius, { gap = 0, cap = INTERSECTION_SEGMENT_CAP, breaks = null, markDrawing = false } = {}) {
  if (!Array.isArray(items) || items.length < 2 || !(radius > 0)) return [];
  const reach = radius + Math.max(0, gap);
  const near = [];
  for (const it of items) {
    if (!it) continue;
    let d;
    if (it.kind === 'ellipse') {
      // Distance to the ellipse outline, closely enough for a filter.
      const k = Math.hypot((px - it.cx) / it.rx, (py - it.cy) / it.ry);
      d = Math.abs(k - 1) * Math.min(it.rx, it.ry);
    } else {
      d = distanceToSegment(px, py, it.x1, it.y1, it.x2, it.y2);
    }
    // k: the item's place in the order the items came.
    if (d <= reach) near.push({ it, d, k: near.length });
  }
  if (near.length < 2) return [];
  // Nearest first; at the same distance by the items' own coordinates, so
  // the segments that fall inside the cap do not depend on the order the
  // items came in.
  near.sort((p, q) => p.d - q.d || compareItems(p.it, q.it));
  const out = [];
  const r2 = radius * radius;
  const keep = (x, y, apparent, a, b) => {
    const dx = x - px;
    const dy = y - py;
    if (dx * dx + dy * dy > r2) return;
    const c = apparent ? { x, y, type: 'intersection', apparent: true } : { x, y, type: 'intersection' };
    if (markDrawing && a.group == null && b.group == null) c.drawing = true;
    out.push(c);
  };
  // Each segment, nearest first, against the nearer ones in other
  // direction bins: a pair is tested when its farther segment comes up, so
  // the pairs of the nearest `cap` segments all come before the budget
  // runs out, as with a cap on segments. Within one bin only broken lines
  // are looked for, among the nearest `cap` segments.
  const budget = (cap * (cap - 1)) / 2;
  const maxSteps = STEPS_PER_PAIR * budget;
  const bins = new Map();
  let tests = 0;
  let steps = 0;
  outer: for (let i = 0; i < near.length; i++) {
    const a = near[i].it;
    const ka = near[i].k;
    const ab = directionBin(a);
    if (ab === null) continue;
    for (const [bb, list] of bins) {
      const sameDirection = bb === ab;
      if (sameDirection && (ab === ELLIPSE_BIN || !breaks || i >= cap)) continue;
      if (ab === ELLIPSE_BIN && bb === ELLIPSE_BIN) continue; // ellipse with ellipse: not worth it here
      for (const { it: b, k: kb } of list) {
        if (++steps > maxSteps) break outer;
        if (a.group != null && a.group === b.group) continue;
        if (sameDirection) {
          if (a.group == null && b.group == null) {
            const join = brokenLineJoin(b, a, gap);
            if (join) breaks.push(join[0], join[1]);
          }
          continue;
        }
        if (tests >= budget) break outer;
        tests++;
        const ae = a.kind === 'ellipse';
        const be = b.kind === 'ellipse';
        if (ae || be) {
          for (const p of segmentEllipseCrossings(ae ? b : a, ae ? a : b)) keep(p.x, p.y, false, a, b);
          continue;
        }
        // Crossed in the order the items came, not nearest first: the
        // arithmetic is not symmetric to the last bit, and the nearer of
        // two lines depends on where the pointer is. So one crossing gives
        // one stored point from whichever side it is aimed at.
        const c = kb < ka ? segmentCrossing(b, a, gap) : segmentCrossing(a, b, gap);
        if (c) keep(c.x, c.y, c.apparent, a, b);
        else if (breaks && a.group == null && b.group == null) {
          const join = brokenLineJoin(b, a, gap);
          if (join) breaks.push(join[0], join[1]);
        }
      }
    }
    let list = bins.get(ab);
    if (!list) bins.set(ab, (list = []));
    list.push(near[i]);
  }
  return out;
}

// ── The choice among snap points ────────────────────────────────────────

/** The kind of a candidate for the choice: an apparent crossing apart. */
export function snapKind(c) {
  return c.type === 'intersection' && c.apparent ? 'apparent' : c.type;
}

// For a finger (a fingertip lands several pixels off what it aims at, and a
// short segment's midpoint is often nearer than the corner meant): the
// points a user aims at come first, anywhere inside the snap radius.
const TOUCH_TIER = Object.freeze({
  endpoint: 0, corner: 0, intersection: 0,
  apparent: 1, center: 1, quadrant: 1,
  midpoint: 2,
});
// For a pen or the mouse the nearest point wins; an apparent crossing gives
// way to a real point at the same distance and a little closer.
const APPARENT_WEIGHT = 1.25;
const STORED = new Set(['endpoint', 'corner']);
// Two candidates of the same tier at exactly the same score (two endpoints
// equally far from the pointer, or two kinds of point on one spot): the
// choice follows the candidates' own coordinates and kind, never the order
// they arrived in. That order differs between the index of a region and of
// the whole page, and between an index loaded at once and in slices, so
// "the first one wins" let the snap point change under a still pointer.
const TIE_KIND_ORDER = ['endpoint', 'corner', 'intersection', 'center', 'quadrant', 'midpoint', 'apparent'];
function tieKindRank(kind) {
  const i = TIE_KIND_ORDER.indexOf(kind);
  return i < 0 ? TIE_KIND_ORDER.length : i;
}

/**
 * Whether candidate `c` comes before `d` when tier and score are equal:
 * lower x, then lower y, then the kind (TIE_KIND_ORDER, other kinds after
 * it by name). Candidates equal on all of these give the same snap point.
 */
export function snapTieBefore(c, d) {
  if (c.x !== d.x) return c.x < d.x;
  if (c.y !== d.y) return c.y < d.y;
  const kc = snapKind(c);
  const kd = snapKind(d);
  if (kc === kd) return false;
  const rc = tieKindRank(kc);
  const rd = tieKindRank(kd);
  if (rc !== rd) return rc < rd;
  return String(kc) < String(kd);
}

/**
 * The snap point for a pointer at (px, py) among `candidates` within
 * `radius`: { x, y, type, snapped: true, apparent? } or
 * { x: px, y: py, snapped: false }. `pointer` is 'touch', 'pen' or 'mouse'.
 * Points that coincide (within COINCIDENT_PT) are one point: a vertex of
 * the drawing or a markup wins over a crossing computed at the same spot,
 * so the stored point is the exact vertex. An exact tie is settled by
 * snapTieBefore, whatever order the candidates are in. `breaks` (crossingCandidates):
 * the ends of the pieces of broken lines, which a finger gets only when
 * nothing better is in reach. `options.aimAtEnds`: a pick that aims at a
 * dimension's ends (Calibrate, the scale check, every measuring tool) ranks the points as for a
 * finger, whatever the pointer: ends, corners and crossings first (with a
 * mouse or pen an apparent crossing among them, weighted as usual).
 * `options.drawingFirst`: a pick that sets a scale from the drawing
 * (Calibrate, the scale check) takes the drawing's points (`drawing: true`
 * on the candidate) before every other point (markups, placed vertices),
 * in the order above among themselves; the others snap only when no point
 * of the drawing is in reach. Any other pick ignores `drawing`.
 * A pick that aims at ends (`aimAtEnds`, every measuring tool) also reads
 * `drawing`: a point that is not the drawing's (a markup point, a crossing
 * with a markup, a placed vertex, the 2D cursor) takes part only when it is
 * as near as the nearest point of the drawing in reach (within
 * COINCIDENT_PT), or nearer (the pointer's own nearness: for a mouse or pen
 * an apparent crossing weighted as above). Ends first lifts an end over a nearer midpoint because on a
 * drawing that midpoint is often a terminator tick's; it must not lift the
 * end of a markup drawn beside a line over the line's own point under the
 * pointer. So the drawing's points are ranked as if the farther markups were
 * not there, and a markup end the pointer is nearest to still wins.
 */
export function pickSnapCandidate(px, py, candidates, radius, pointer = 'mouse', breaks = null, options = null) {
  let best = null;
  let bestGroup = Infinity;
  let bestTier = Infinity;
  let bestScore = Infinity;
  const touch = pointer === 'touch';
  const endsFirst = touch || options?.aimAtEnds === true;
  const drawingFirst = options?.drawingFirst === true;
  const isBreak = (c) => !!breaks && breaks.length > 0 && breaks.some((b) => b.x === c.x && b.y === c.y);
  const scoreOf = (c, d) => (!touch && snapKind(c) === 'apparent' ? d * APPARENT_WEIGHT : d);
  // Aiming at ends: how near the drawing's nearest point in reach is
  // (Infinity when none is, or none is marked: then nothing changes).
  let drawingReach = Infinity;
  if (options?.aimAtEnds === true) {
    for (const c of candidates || []) {
      if (!c || c.drawing !== true || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
      const d = Math.hypot(px - c.x, py - c.y);
      if (!(d <= radius)) continue;
      const score = scoreOf(c, d);
      if (score < drawingReach) drawingReach = score;
    }
  }
  // Within COINCIDENT_PT counts as as near: a markup end stored on the
  // drawing's nearest point takes part from whichever side it is aimed at.
  const outOfTurn = (c, score) => c.drawing !== true && score > drawingReach + COINCIDENT_PT;
  for (const c of candidates || []) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
    const d = Math.hypot(px - c.x, py - c.y);
    if (!(d <= radius)) continue;
    const kind = snapKind(c);
    const score = scoreOf(c, d);
    // A point not of the drawing, farther than the drawing's nearest point.
    if (outOfTurn(c, score)) continue;
    // Aiming at ends with a mouse or pen: an apparent crossing ranks with the
    // real points (a dimension line that stops short of its extension line
    // ends there) and keeps the mouse's weighting; for a finger it waits.
    let tier = endsFirst ? (!touch && kind === 'apparent' ? 0 : (TOUCH_TIER[kind] ?? 1)) : 0;
    if (endsFirst && tier === 0 && kind === 'endpoint' && isBreak(c)) tier = TOUCH_TIER.midpoint;
    // 0 for every candidate unless the pick takes the drawing first.
    const group = drawingFirst && c.drawing !== true ? 1 : 0;
    if (group < bestGroup || (group === bestGroup && (tier < bestTier
      || (tier === bestTier && (score < bestScore || (score === bestScore && snapTieBefore(c, best))))))) {
      best = c; bestGroup = group; bestTier = tier; bestScore = score;
    }
  }
  if (!best) return { x: px, y: py, snapped: false };
  if (!STORED.has(best.type)) {
    let stored = null;
    let storedD = Infinity;
    for (const c of candidates) {
      if (!c || !STORED.has(c.type)) continue;
      // A point of the drawing stays one: no markup vertex stands in for it.
      if (drawingFirst && bestGroup === 0 && c.drawing !== true) continue;
      // Nor does one that was too far to take part.
      if (outOfTurn(c, Math.hypot(px - c.x, py - c.y))) continue;
      const d = Math.hypot(c.x - best.x, c.y - best.y);
      if (d <= COINCIDENT_PT && (d < storedD || (d === storedD && snapTieBefore(c, stored)))) { stored = c; storedD = d; }
    }
    if (stored) best = stored;
  }
  const out = { x: best.x, y: best.y, type: best.type, snapped: true };
  if (best.apparent) out.apparent = true;
  return out;
}
