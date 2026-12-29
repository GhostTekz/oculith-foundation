// Planning geometry on a sheet, in page points: points grouped by distance,
// outlines around groups, the area nearest to each point, what lies out of
// reach of every point, the largest clear circle and rectangle in a room, the
// tightest rectangle around a shape, and lines pulled onto points. Nothing
// here is stored: callers show, export or apply the answer.
//
// As in page-overlay.js, the desktop geometry engine (GEOS) answers when it is
// active and the built-in routines below otherwise;
// open-pdf-geos/tests/planning-cases.json holds both to one set of worked
// numbers.

import { askEngine, boolean, capsule, checkedLine, checkedRing, closed, dist, finitePair, openRing, region, regionAnswer, same, shapeRegion, unionAll } from './page-overlay.js';
import { multiPolygonArea } from './area-region.js';

/** Sides of the reach around a point: finer than a corner, since a reach is compared with a distance. */
const REACH_SIDES = 128;
const EMPTY = Object.freeze({ area: 0, perimeter: 0, faces: [] });

const checkedPoints = (points) => {
  if (!Array.isArray(points) || !points.every(finitePair)) throw new Error('A point needs two numbers.');
  return points;
};
const positive = (value, what) => { if (!(value > 0) || !Number.isFinite(value)) throw new Error(`${what} must be more than zero.`); };
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** The corners of the convex outline around `points`, counter-clockwise when y points up. */
export function convexRing(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]).filter((p, i, all) => !i || !same(p, all[i - 1]));
  if (sorted.length < 3) return sorted;
  const half = (list) => {
    const out = [];
    for (const p of list) { while (out.length > 1 && cross(out.at(-2), out.at(-1), p) <= 0) out.pop(); out.push(p); }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

// Everything within `r` of one point.
const disc = ([x, y], r, sides) => Array.from({ length: sides }, (_, i) => {
  const t = (2 * Math.PI * i) / sides;
  return [x + r * Math.cos(t), y + r * Math.sin(t)];
});

/** The region of `ring` (one, two or more corners) grown by `r` with round corners. */
function grown(ring, r) {
  if (ring.length === 1) return [[closed(disc(ring[0], r, 32))]];
  const parts = ring.length > 2 ? [region([ring], [0])] : [];
  ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; if (!same(p, q) && (ring.length > 2 || !i)) parts.push([[closed(capsule(p, q, r))]]); });
  return unionAll(parts);
}

// The triangles of `points` with no point inside any triangle's circle. Points
// are added from left to right, so each new one lies outside the outline so
// far: it is joined to the sides it sees, then sides are turned until no
// circle holds a point.
export function triangles(points) {
  const order = points.map((_, i) => i).sort((a, b) => points[a][0] - points[b][0] || points[a][1] - points[b][1]);
  const at = (i) => points[i];
  const first = order.findIndex((k, i) => i > 1 && cross(at(order[0]), at(order[1]), at(k)) !== 0);
  if (first < 0) return [];
  const far = new Map(); // side "u,v" of a triangle, counter-clockwise: its third corner
  const add = (a, b, c) => { far.set(`${a},${b}`, c); far.set(`${b},${c}`, a); far.set(`${c},${a}`, b); };
  const holdsPoint = (a, b, c, d) => {
    const [p, q, r, s] = [at(a), at(b), at(c), at(d)];
    const ax = p[0] - s[0], ay = p[1] - s[1], bx = q[0] - s[0], by = q[1] - s[1], cx = r[0] - s[0], cy = r[1] - s[1];
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    return ax * (by * c2 - b2 * cy) - ay * (bx * c2 - b2 * cx) + a2 * (bx * cy - by * cx) > 1e-12 * Math.max(a2, b2, c2) ** 2;
  };
  const turn = (sides) => {
    while (sides.length) {
      const [u, v] = sides.pop();
      const w = far.get(`${u},${v}`), x = far.get(`${v},${u}`);
      if (w === undefined || x === undefined || !holdsPoint(u, v, w, x)) continue;
      far.delete(`${u},${v}`); far.delete(`${v},${u}`);
      add(u, x, w); add(x, v, w);
      sides.push([u, x], [x, v], [v, w], [w, u]);
    }
  };
  // The run on one line that comes first, joined to the first point beside it.
  const top = order[first], up = cross(at(order[0]), at(order[1]), at(top)) > 0;
  const run = up ? order.slice(0, first) : order.slice(0, first).reverse();
  for (let i = 0; i + 1 < run.length; i++) add(run[i], run[i + 1], top);
  let outline = [...run, top];
  for (const p of order.slice(first + 1)) {
    const seen = outline.map((u, i) => cross(at(u), at(outline[(i + 1) % outline.length]), at(p)) < 0);
    const n = outline.length, start = seen.findIndex((s, i) => s && !seen[(i + n - 1) % n]);
    let i = start;
    const sides = [];
    for (; seen[i % n]; i++) { const u = outline[i % n], v = outline[(i + 1) % n]; add(v, u, p); sides.push([u, v]); }
    // From the last side seen round to the first one, then the new point.
    const next = [p];
    for (let k = i % n; ; k = (k + 1) % n) { next.push(outline[k]); if (k === start) break; }
    outline = next;
    turn(sides);
  }
  const out = [];
  for (const [side, c] of far) { const [a, b] = side.split(',').map(Number); if (a < b && a < c) out.push([a, b, c]); }
  return out;
}

// The outline that follows the points inwards: the triangles between them,
// taken away from the outside while their outer side is longer than the limit
// and the outline stays in one piece through every point.
function tightRing(points, ratio) {
  const tris = triangles(points);
  if (!tris.length) return convexRing(points);
  const sides = new Map();
  const key = (u, v) => (u < v ? `${u},${v}` : `${v},${u}`);
  tris.forEach((t, i) => { for (let k = 0; k < 3; k++) { const s = key(t[k], t[(k + 1) % 3]); if (!sides.has(s)) sides.set(s, new Set()); sides.get(s).add(i); } });
  const lengthOf = (s) => { const [u, v] = s.split(',').map(Number); return dist(points[u], points[v]); };
  const lengths = [...sides.keys()].map(lengthOf);
  const shortest = Math.min(...lengths), longest = Math.max(...lengths), limit = ratio === 1 ? longest : ratio * (longest - shortest) + shortest;
  const outer = (s) => sides.get(s)?.size === 1;
  const onEdge = new Map(); // how many outer sides meet at a point
  const count = (s, by) => { for (const p of s.split(',')) onEdge.set(p, (onEdge.get(p) || 0) + by); };
  for (const s of sides.keys()) if (outer(s)) count(s, 1);
  const queue = [...sides.keys()].filter(outer).map((s) => [lengthOf(s), s]);
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0]);
    const [length, s] = queue.pop();
    if (length <= limit || !outer(s)) continue;
    const [i] = sides.get(s), t = tris[i];
    const others = [key(t[0], t[1]), key(t[1], t[2]), key(t[2], t[0])].filter((o) => o !== s);
    // The far corner must be inside still, or the outline would meet itself there or lose it.
    const far = t.find((p) => !s.split(',').includes(String(p)));
    if (others.some(outer) || onEdge.get(String(far))) continue;
    sides.delete(s); count(s, -1);
    for (const o of others) { sides.get(o).delete(i); count(o, 1); queue.push([lengthOf(o), o]); }
  }
  const next = new Map();
  tris.forEach((t, i) => { for (let k = 0; k < 3; k++) { const u = t[k], v = t[(k + 1) % 3], s = key(u, v); if (outer(s) && sides.get(s).has(i)) { for (const [p, q] of [[u, v], [v, u]]) { if (!next.has(p)) next.set(p, []); next.get(p).push(q); } } } });
  const start = next.keys().next().value, ring = [start];
  for (let before = null, at = start; ;) {
    const to = next.get(at).find((p) => p !== before);
    if (to === start) return ring.map((p) => points[p]);
    ring.push(to); before = at; at = to;
  }
}

// A region without the obstacles and the gap around them.
function freeGround(shape, { rings = [], lines = [], gap = 0 }) {
  if (!Number.isFinite(gap) || gap < 0 || (lines.length && !gap)) throw new Error('A drawn line needs a gap.');
  const ground = shapeRegion(shape);
  const taken = [
    ...rings.map((ring) => (gap ? grown(checkedRing(ring), gap) : region([ring], [0]))),
    ...lines.flatMap((line) => { const p = checkedLine(line); return p.slice(1).map((q, i) => [[closed(capsule(p[i], q, gap))]]); }),
  ];
  return taken.length ? boolean('difference', ground, unionAll(taken)) : ground;
}

const toSegment = (x, y, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, long = dx * dx + dy * dy;
  const t = long ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / long)) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};

// How far a point lies inside a polygon with holes; negative outside it.
function depthIn(rings, x, y) {
  let inside = false, near = Infinity;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    near = Math.min(near, toSegment(x, y, a, b));
  }
  return inside ? near : -near;
}

// The largest circle in a region: squares split into four wherever a better
// middle could still lie in them.
function inscribed(polygons, tolerance) {
  let best = null;
  for (const poly of polygons) {
    if (!(multiPolygonArea([poly]) > 0)) continue;
    const rings = poly.map(openRing);
    const xs = rings[0].map((p) => p[0]), ys = rings[0].map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    const half = Math.min(w, h) / 2;
    if (!(half > 0)) continue;
    const cells = [];
    const offer = (x, y, size) => {
      const radius = depthIn(rings, x, y);
      if (radius > (best?.radius ?? 0)) best = { x, y, radius };
      if (radius + size * Math.SQRT2 > (best?.radius ?? 0) + tolerance) { cells.push({ x, y, size, most: radius + size * Math.SQRT2 }); up(cells); }
    };
    for (let x = x0 + half; x < x0 + w + half; x += 2 * half) for (let y = y0 + half; y < y0 + h + half; y += 2 * half) offer(x, y, half);
    while (cells.length) {
      const cell = take(cells);
      if (cell.most <= (best?.radius ?? 0) + tolerance) break;
      const s = cell.size / 2;
      for (const [dx, dy] of [[-s, -s], [s, -s], [-s, s], [s, s]]) offer(cell.x + dx, cell.y + dy, s);
    }
  }
  return best;
}

// A heap with the cell of most promise first.
function up(heap) {
  for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p].most >= heap[i].most) return; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
}
function take(heap) {
  const top = heap[0], last = heap.pop();
  if (heap.length) {
    heap[0] = last;
    for (let i = 0; ;) {
      let big = i;
      for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k].most > heap[big].most) big = k;
      if (big === i) break;
      [heap[big], heap[i]] = [heap[i], heap[big]]; i = big;
    }
  }
  return top;
}

const halfTurn = (degrees) => { const t = ((degrees % 180) + 180) % 180; return 180 - t < 1e-9 ? 0 : t; };

/** The built-in routines, each with the engine command it stands in for. */
export const BUILT_IN = Object.freeze({
  geos_cluster_points: ({ points, reach, least }) => {
    positive(reach, 'The distance'); checkedPoints(points);
    if (!Number.isInteger(least) || least < 1) throw new Error('A group needs a size.');
    // Squares of one reach: a neighbour lies in the same square or beside it.
    const squares = new Map(), squareOf = (v) => Math.floor(v / reach);
    points.forEach(([x, y], i) => { const k = `${squareOf(x)},${squareOf(y)}`; if (!squares.has(k)) squares.set(k, []); squares.get(k).push(i); });
    const near = (i) => {
      const [x, y] = points[i], out = [];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of squares.get(`${squareOf(x) + dx},${squareOf(y) + dy}`) || []) if (dist(points[i], points[k]) <= reach) out.push(k);
      return out;
    };
    const parent = points.map((_, i) => i), grouped = points.map(() => false), core = points.map(() => false);
    const root = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    points.forEach((_, i) => {
      const around = near(i);
      if (around.length < least) return;
      core[i] = grouped[i] = true;
      // A point between two groups stays with the first one that took it.
      for (const k of around) if (!grouped[k] || core[k]) { grouped[k] = true; parent[root(k)] = root(i); }
    });
    const number = new Map();
    return points.map((_, i) => { if (!grouped[i]) return null; const r = root(i); if (!number.has(r)) number.set(r, number.size); return number.get(r); });
  },

  geos_hull: ({ points, tightness, margin }) => {
    if (!checkedPoints(points).length) throw new Error('An outline needs a point.');
    if (!Number.isFinite(margin) || margin < 0) throw new Error('A margin cannot be negative.');
    if (tightness !== null && !(tightness >= 0 && tightness <= 1)) throw new Error('Tightness runs from 0 to 1.');
    let ring = convexRing(points);
    if (tightness !== null && ring.length > 2) ring = tightRing(points.filter((p, i) => points.findIndex((q) => same(p, q)) === i), tightness);
    if (margin) return regionAnswer(grown(ring, margin));
    return ring.length < 3 ? { ...EMPTY, perimeter: ring.length === 2 ? dist(ring[0], ring[1]) : 0 } : regionAnswer(region([ring], [0]));
  },

  geos_nearest_areas: ({ points, shape }) => {
    checkedPoints(points);
    const ground = shapeRegion(shape);
    const corners = [...ground.flat(2), ...points];
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const x0 = Math.min(...xs) - 1, x1 = Math.max(...xs) + 1, y0 = Math.min(...ys) - 1, y1 = Math.max(...ys) + 1;
    return points.map((p, i) => {
      if (points.findIndex((q) => same(p, q)) !== i) return { ...EMPTY };
      // The sheet cut half way to each other point, the nearest first, until
      // the next one is too far to take any more of what is left.
      let cell = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      for (const q of points.filter((o) => !same(o, p)).sort((a, b) => dist(p, a) - dist(p, b))) {
        if (dist(p, q) > 2 * Math.max(...cell.map((c) => dist(p, c)))) break;
        const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2, dx = q[0] - p[0], dy = q[1] - p[1];
        const side = (c) => (c[0] - mx) * dx + (c[1] - my) * dy;
        const next = [];
        cell.forEach((a, k) => {
          const b = cell[(k + 1) % cell.length], sa = side(a), sb = side(b);
          if (sa <= 0) next.push(a);
          if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) { const t = sa / (sa - sb); next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
        });
        cell = next;
        if (cell.length < 3) return { ...EMPTY };
      }
      return regionAnswer(boolean('intersection', ground, [[closed(cell)]]));
    });
  },

  geos_out_of_reach: ({ shape, points, reach }) => {
    positive(reach, 'The reach'); checkedPoints(points);
    const ground = shapeRegion(shape);
    return regionAnswer(points.length ? boolean('difference', ground, unionAll(points.map((p) => [[closed(disc(p, reach, REACH_SIDES))]]))) : ground);
  },

  geos_clear_ground: ({ shape, obstacles }) => regionAnswer(freeGround(shape, obstacles)),

  geos_largest_circle: ({ shape, obstacles, tolerance }) => {
    positive(tolerance, 'The tolerance');
    return inscribed(freeGround(shape, obstacles), tolerance);
  },

  geos_rectangle_spot: ({ shape, obstacles, length, width, angles, tolerance }) => {
    positive(length, 'The length'); positive(width, 'The width'); positive(tolerance, 'The tolerance');
    if (!angles.every(Number.isFinite)) throw new Error('A rectangle needs an angle.');
    const free = freeGround(shape, obstacles);
    const rings = free.flatMap((poly) => poly.map(openRing));
    let best = null;
    for (const angle of angles) {
      const cos = Math.cos((angle * Math.PI) / 180), sin = Math.sin((angle * Math.PI) / 180);
      const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => { const l = (s * length) / 2, w = (t * width) / 2; return [l * cos - w * sin, l * sin + w * cos]; });
      // Where the middle cannot be: each edge of the clear ground swept by the rectangle.
      const swept = rings.flatMap((ring) => ring.map((a, i) => { const b = ring[(i + 1) % ring.length]; return [[closed(convexRing(corners.flatMap(([x, y]) => [[a[0] + x, a[1] + y], [b[0] + x, b[1] + y]])))]]; }));
      if (!swept.length) continue;
      const place = inscribed(boolean('difference', free, unionAll(swept)), tolerance);
      if (place && place.radius > (best ? best.slack + tolerance : 0)) best = { x: place.x, y: place.y, angle, slack: place.radius };
    }
    return best;
  },

  geos_tight_rectangle: ({ points }) => {
    const ring = convexRing(checkedPoints(points));
    if (ring.length < 2) throw new Error('A rectangle needs two points.');
    let best = null;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length], d = dist(a, b), ux = (b[0] - a[0]) / d, uy = (b[1] - a[1]) / d;
      const along = ring.map(([x, y]) => x * ux + y * uy), across = ring.map(([x, y]) => y * ux - x * uy);
      const l0 = Math.min(...along), l1 = Math.max(...along), w0 = Math.min(...across), w1 = Math.max(...across);
      const area = (l1 - l0) * (w1 - w0);
      if (best && area >= best.area) return;
      const corner = (l, w) => [l * ux - w * uy, l * uy + w * ux];
      const turn = (Math.atan2(uy, ux) * 180) / Math.PI;
      best = { area, corners: [corner(l0, w0), corner(l1, w0), corner(l1, w1), corner(l0, w1)], length: Math.max(l1 - l0, w1 - w0), width: Math.min(l1 - l0, w1 - w0), angle: halfTurn(l1 - l0 >= w1 - w0 ? turn : turn + 90) };
    });
    const { corners, length, width, angle } = best;
    return { corners, length, width, angle };
  },

  geos_snap_line: ({ line, targets, reach }) => {
    positive(reach, 'The snap distance'); checkedPoints(targets);
    const out = checkedLine(line).map((p) => [...p]);
    for (const target of targets) {
      let near = -1;
      out.forEach((p, i) => { if (dist(p, target) <= reach && (near < 0 || dist(p, target) < dist(out[near], target))) near = i; });
      if (near >= 0 && !targets.some((t) => t !== target && same(t, out[near]))) out[near] = [...target];
    }
    for (const target of targets) {
      if (out.some((p) => same(p, target))) continue;
      let near = -1, gap = Infinity;
      for (let i = 0; i + 1 < out.length; i++) { const d = toSegment(target[0], target[1], out[i], out[i + 1]); if (d <= reach && d < gap) { gap = d; near = i; } }
      if (near >= 0) out.splice(near + 1, 0, [...target]);
    }
    const left = out.filter((p, i) => !i || !same(p, out[i - 1]));
    if (left.length < 2) throw new Error('The whole line lies on one point.');
    return left;
  },
});

const ask = (command, args) => askEngine(BUILT_IN, command, args);
const plain = ({ parts, holes }) => ({ parts, holes: holes || [] });
const around = ({ rings = [], lines = [], gap = 0 } = {}) => ({ rings, lines, gap });
/** Room to move when looking for a middle, in page points: a thousandth of an inch on paper. */
const TOLERANCE = 0.072;

/** The group number of each point, or null: `least` points within `reach`, itself included, start or grow a group. */
export const clusterPoints = (points, reach, least) => (points.length ? ask('geos_cluster_points', { points, reach, least }) : Promise.resolve([]));

/** The outline around `points`, `margin` outside them; `tightness` null is convex, 0 (tightest) to 1 follows the points inwards: `{ area, perimeter, faces }`. */
export const hullAround = (points, { tightness = null, margin = 0 } = {}) => ask('geos_hull', { points, tightness, margin });

/** For each point the part of `shape` nearer to it than to any other. */
export const nearestAreas = (points, shape) => (points.length ? ask('geos_nearest_areas', { points, shape: plain(shape) }) : Promise.resolve([]));

/** The part of `shape` farther than `reach` from every point. */
export const outOfReach = (shape, points, reach) => ask('geos_out_of_reach', { shape: plain(shape), points, reach });

/** The part of `shape` at least `gap` from every obstacle (`{ rings, lines, gap }`). */
export const clearGround = (shape, obstacles) => ask('geos_clear_ground', { shape: plain(shape), obstacles: around(obstacles) });

/** The largest circle in `shape` clear of the obstacles, or null: `{ x, y, radius }`. */
export const largestCircle = async (shape, obstacles, tolerance = TOLERANCE) => (await ask('geos_largest_circle', { shape: plain(shape), obstacles: around(obstacles), tolerance })) ?? null;

/** Where a `length` by `width` rectangle fits at one of `angles`, with the most room to move, or null: `{ x, y, angle, slack }`. */
export const rectangleSpot = async (shape, obstacles, { length, width, angles }, tolerance = TOLERANCE) => (await ask('geos_rectangle_spot', { shape: plain(shape), obstacles: around(obstacles), length, width, angles, tolerance })) ?? null;

/** The rectangle of least area around `points`, at any angle: `{ corners, length, width, angle }`. */
export const tightRectangle = (points) => ask('geos_tight_rectangle', { points });

/**
 * `line` pulled onto `targets` within `reach`: the nearest corner moves onto a
 * target, and a target beside a stretch becomes a corner there. Of several
 * targets at one corner only the nearest counts.
 */
export function snapLine(line, targets, reach) {
  const wanted = new Set();
  const corners = new Set();
  for (const p of line) {
    const near = targets.filter((t) => dist(t, p) <= reach);
    near.forEach((t) => corners.add(t));
    if (near.length) wanted.add(near.reduce((a, b) => (dist(b, p) < dist(a, p) ? b : a)));
  }
  for (const t of targets) if (!corners.has(t) && line.some((p, i) => i && toSegment(t[0], t[1], line[i - 1], p) <= reach)) wanted.add(t);
  return wanted.size ? ask('geos_snap_line', { line, targets: [...wanted], reach }) : Promise.resolve(line);
}
