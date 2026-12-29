// Overlay geometry on a sheet, in page points: which outlines hold a point,
// one region cut by layers of outlines, the corridor along drawn runs, a
// buffer around linework, what a shape overlaps, and linework noded where it
// meets. Nothing here is stored: callers show or export the answer.
//
// The desktop geometry engine (GEOS) answers when it is active
// (core/geos-engine.js). The built-in routines below give the same answers
// without it, in the browser, on the tablet and in a build that has none;
// open-pdf-geos/tests/overlay-cases.json holds both to one set of worked
// numbers. Points are [x, y] pairs and rings leave out the repeated first
// point, as the geos_* commands take them.

import polygonClipping from 'polygon-clipping';
import { invoke } from '../core/platform.js';
import { loadGeosStatus } from '../core/geos-engine.js';
import { multiPolygonArea, regionMultiPolygon } from './area-region.js';

/** Sides of a round corner per half circle, as the engine's buffers have. */
const HALF_ROUND_SIDES = 16;

export const finitePair = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
export const same = (a, b) => a[0] === b[0] && a[1] === b[1];
export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function checkedRing(ring) {
  if (!Array.isArray(ring) || ring.length < 3 || !ring.every(finitePair)) throw new Error('An outline needs three points.');
  return ring;
}

export function checkedLine(line) {
  if (!Array.isArray(line) || !line.every(finitePair)) throw new Error('A line needs two points.');
  const out = line.filter((p, i) => !i || !same(p, line[i - 1]));
  if (out.length < 2) throw new Error('A line needs two points.');
  return out;
}

export function region(rings, depths) {
  const made = regionMultiPolygon(rings.map((ring) => checkedRing(ring).map(([x, y]) => ({ x, y }))), depths);
  if (!made) throw new Error('This outline is too complex to measure.');
  return made;
}
export const shapeRegion = ({ parts, holes = [] }) => {
  if (!parts?.length) throw new Error('A shape needs an outline.');
  return region([...parts, ...holes], shapeDepths(parts, holes));
};

// The nesting depth of each ring, kept even for a part and odd for a hole
// (the role decides whether a ring adds or removes, the depth only the order).
function shapeDepths(parts, holes) {
  const rings = [...parts, ...holes];
  return rings.map((ring, i) => {
    const depth = rings.filter((other, k) => k !== i && ring.every((p) => holds(other, p))).length;
    const odd = i >= parts.length;
    return depth % 2 === (odd ? 1 : 0) ? depth : depth + 1;
  });
}

// The polygon boolean gives up on some inputs where crossings fall on one
// point: tried again with the second shape moved by a billionth of the sheet.
export function boolean(op, a, b) {
  if (!a.length || !b.length) return op === 'intersection' ? [] : op === 'union' ? [...a, ...b] : a;
  try {
    return polygonClipping[op](a, b);
  } catch {
    let extent = 1;
    for (const poly of b) for (const ring of poly) for (const p of ring) extent = Math.max(extent, Math.abs(p[0]), Math.abs(p[1]));
    const move = extent * 1e-9;
    return polygonClipping[op](a, b.map((poly) => poly.map((ring) => ring.map(([x, y]) => [x + move, y + move / 2]))));
  }
}

export function unionAll(polygons) {
  // Pairs, then pairs of pairs: far fewer edges per step than one growing shape.
  let level = polygons;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? boolean('union', level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0] || [];
}

/** Whether `ring` holds `p`; a point on its edge is held. */
export function holds(ring, [x, y]) {
  let winding = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    const side = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (side === 0 && x >= Math.min(ax, bx) && x <= Math.max(ax, bx) && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
    if (ay <= y) { if (by > y && side > 0) winding += 1; } else if (by <= y && side < 0) winding -= 1;
  }
  return winding !== 0;
}

/** Where the segment `a`-`b` meets the edges of `rings`: sorted shares (0 to 1) along it. */
export function lineCuts(a, b, rings) {
  const cuts = [];
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const minX = Math.min(a[0], b[0]), maxX = Math.max(a[0], b[0]), minY = Math.min(a[1], b[1]), maxY = Math.max(a[1], b[1]);
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [px, py] = ring[j], [qx, qy] = ring[i];
      if (Math.min(px, qx) > maxX || Math.max(px, qx) < minX || Math.min(py, qy) > maxY || Math.max(py, qy) < minY) continue;
      const ex = qx - px, ey = qy - py;
      const across = rx * ey - ry * ex;
      if (across === 0) {
        // Along the edge: it starts and stops counting at the edge's corners.
        const long = rx * rx + ry * ry;
        if (long > 0 && rx * (py - a[1]) - ry * (px - a[0]) === 0) {
          for (const [cx, cy] of [ring[j], ring[i]]) {
            const t = ((cx - a[0]) * rx + (cy - a[1]) * ry) / long;
            if (t > 0 && t < 1) cuts.push(t);
          }
        }
        continue;
      }
      const t = ((px - a[0]) * ey - (py - a[1]) * ex) / across;
      const u = ((px - a[0]) * ry - (py - a[1]) * rx) / across;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
  }
  return [...new Set(cuts)].sort((p, q) => p - q);
}

const perimeterOf = (polygons) => polygons.reduce((sum, poly) => sum + poly.reduce((s, ring) => {
  for (let i = 0; i + 1 < ring.length; i++) s += dist(ring[i], ring[i + 1]);
  return s;
}, 0), 0);
export const openRing = (ring) => (ring.length > 1 && same(ring[0], ring.at(-1)) ? ring.slice(0, -1) : ring);
export const regionAnswer = (polygons) => ({
  area: multiPolygonArea(polygons),
  perimeter: perimeterOf(polygons),
  faces: polygons.map((poly) => ({ shell: openRing(poly[0]), holes: poly.slice(1).map(openRing), area: multiPolygonArea([poly]) })),
});

/** The rectangle of full `width` along a segment, square at its ends. */
function strip(a, b, width) {
  const d = dist(a, b);
  if (!(d > 0)) throw new Error('A corridor needs a segment with length.');
  const nx = (-(b[1] - a[1]) / d) * (width / 2), ny = ((b[0] - a[0]) / d) * (width / 2);
  return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
}

/** Everything within `r` of a segment, its ends round. */
export function capsule(a, b, r) {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const arc = (c, from) => Array.from({ length: HALF_ROUND_SIDES + 1 }, (_, i) => {
    const t = from + (Math.PI * i) / HALF_ROUND_SIDES;
    return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  });
  return [...arc(b, angle - Math.PI / 2), ...arc(a, angle + Math.PI / 2)];
}

export const closed = (ring) => [...ring, ring[0]];

/** The built-in routines, each with the engine command it stands in for. */
export const BUILT_IN = Object.freeze({
  geos_locate_points: ({ rings, points }) => rings.map((ring) => { checkedRing(ring); return points.map((p) => holds(ring, p)); }),

  geos_split_shapes: ({ shapes, layers }) => {
    if (!shapes.length) throw new Error('There is nothing to cut.');
    let pieces = [{ zones: [], region: unionAll(shapes.map(shapeRegion)) }];
    for (const layer of layers) {
      const zones = layer.map((ring) => region([ring], [0]));
      const next = [];
      for (const piece of pieces) {
        let rest = piece.region;
        zones.forEach((zone, index) => {
          const hit = boolean('intersection', rest, zone);
          if (!(multiPolygonArea(hit) > 0)) return;
          rest = boolean('difference', rest, zone);
          next.push({ zones: [...piece.zones, index], region: hit });
        });
        next.push({ zones: [...piece.zones, null], region: rest });
      }
      pieces = next;
    }
    return pieces.map((p) => ({ zones: p.zones, area: multiPolygonArea(p.region) })).filter((p) => p.area > 0);
  },

  geos_corridor: ({ segments, width, extra }) => {
    if (!(width > 0) || !Number.isFinite(width)) throw new Error('A corridor needs a width.');
    if (!segments.length && !extra.length) throw new Error('A corridor needs a segment.');
    return regionAnswer(unionAll([
      ...segments.map(([a, b]) => [[closed(strip(a, b, width))]]),
      ...extra.map((ring) => region([ring], [0])),
    ]));
  },

  geos_buffer: ({ lines, rings, distance }) => {
    if (!(distance > 0) || !Number.isFinite(distance)) throw new Error('A buffer needs a distance.');
    if (!lines.length && !rings.length) throw new Error('A buffer needs a line or an outline.');
    const parts = [];
    for (const line of lines) {
      const points = checkedLine(line);
      for (let i = 0; i + 1 < points.length; i++) parts.push([[closed(capsule(points[i], points[i + 1], distance))]]);
    }
    for (const ring of rings) {
      parts.push(region([ring], [0]));
      ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; if (!same(p, q)) parts.push([[closed(capsule(p, q, distance))]]); });
    }
    return regionAnswer(unionAll(parts));
  },

  geos_overlaps: ({ shape, items }) => {
    const over = shapeRegion(shape);
    const rings = over.flatMap((poly) => poly.map(openRing));
    const inShape = (p) => over.some((poly) => holds(openRing(poly[0]), p) && !poly.slice(1).some((hole) => holds(openRing(hole), p)));
    return items.map((item) => {
      if (item.ring) {
        const hit = boolean('intersection', over, region([item.ring], [0]));
        const area = multiPolygonArea(hit);
        return { area, length: 0, at: area > 0 ? middleOf(hit) : null };
      }
      const line = checkedLine(item.line);
      let length = 0, best = 0, at = null;
      for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i], b = line[i + 1], long = dist(a, b);
        const stops = [0, ...lineCuts(a, b, rings), 1];
        for (let k = 0; k + 1 < stops.length; k++) {
          const t = (stops[k] + stops[k + 1]) / 2, mid = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          if (!inShape(mid)) continue;
          const part = (stops[k + 1] - stops[k]) * long;
          length += part;
          if (part > best) { best = part; at = mid; }
        }
      }
      return { area: 0, length, at };
    });
  },

  geos_node_lines: ({ lines }) => mergeLines(nodeSegments(lines.map(checkedLine))),
});

// A point inside a region: the middle of its widest stretch, half way up its largest part.
function middleOf(polygons) {
  const poly = polygons.reduce((a, b) => (multiPolygonArea([b]) > multiPolygonArea([a]) ? b : a));
  const ys = [...new Set(poly[0].map((p) => p[1]))].sort((a, b) => a - b);
  let gap = 0, y = ys[0];
  for (let i = 0; i + 1 < ys.length; i++) if (ys[i + 1] - ys[i] > gap) { gap = ys[i + 1] - ys[i]; y = (ys[i] + ys[i + 1]) / 2; }
  const xs = [];
  for (const ring of poly) for (let i = 0; i + 1 < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    if ((ay > y) !== (by > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
  }
  xs.sort((a, b) => a - b);
  let wide = 0, x = poly[0][0][0];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > wide) { wide = xs[i + 1] - xs[i]; x = (xs[i] + xs[i + 1]) / 2; }
  return [x, y];
}

const keyOf = (p) => `${p[0]},${p[1]}`;

/** Every segment of `lines`, cut where another crosses it or ends on it, each once. */
function nodeSegments(lines) {
  const segments = [];
  for (const line of lines) for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    segments.push({ a, b, minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]), minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]), at: [] });
  }
  segments.sort((p, q) => p.minX - q.minX);
  const put = (s, t, p) => { if (t > 0 && t < 1 && !same(p, s.a) && !same(p, s.b)) s.at.push({ t, p }); };
  segments.forEach((s, i) => {
    for (let k = i + 1; k < segments.length && segments[k].minX <= s.maxX; k++) {
      const o = segments[k];
      if (o.minY > s.maxY || o.maxY < s.minY) continue;
      const rx = s.b[0] - s.a[0], ry = s.b[1] - s.a[1], ex = o.b[0] - o.a[0], ey = o.b[1] - o.a[1];
      const across = rx * ey - ry * ex;
      const shareOn = (seg, p) => {
        const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1];
        return (dx * (p[1] - seg.a[1]) - dy * (p[0] - seg.a[0])) === 0 ? ((p[0] - seg.a[0]) * dx + (p[1] - seg.a[1]) * dy) / (dx * dx + dy * dy) : NaN;
      };
      // An end lying on the other line cuts it at that exact point.
      let touched = false;
      for (const p of [o.a, o.b]) { const t = shareOn(s, p); if (t >= 0 && t <= 1) { put(s, t, p); touched = true; } }
      for (const p of [s.a, s.b]) { const t = shareOn(o, p); if (t >= 0 && t <= 1) { put(o, t, p); touched = true; } }
      if (touched || across === 0) continue;
      const t = ((o.a[0] - s.a[0]) * ey - (o.a[1] - s.a[1]) * ex) / across, u = ((o.a[0] - s.a[0]) * ry - (o.a[1] - s.a[1]) * rx) / across;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const p = [s.a[0] + rx * t, s.a[1] + ry * t];
      put(s, t, p); put(o, u, p);
    }
  });
  const seen = new Map();
  for (const s of segments) {
    const stops = [s.a, ...s.at.sort((p, q) => p.t - q.t).map((n) => n.p), s.b];
    for (let i = 0; i + 1 < stops.length; i++) {
      if (same(stops[i], stops[i + 1])) continue;
      const [p, q] = [keyOf(stops[i]), keyOf(stops[i + 1])];
      seen.set(p < q ? `${p}|${q}` : `${q}|${p}`, [stops[i], stops[i + 1]]);
    }
  }
  return [...seen.values()];
}

/** Segments joined end to end wherever exactly two of them meet. */
function mergeLines(segments) {
  const at = new Map();
  segments.forEach((s, i) => { for (const p of s) { const k = keyOf(p); if (!at.has(k)) at.set(k, []); at.get(k).push(i); } });
  const used = new Set();
  const walk = (i, from) => {
    const line = [from];
    let p = from;
    for (;;) {
      used.add(i);
      const [a, b] = segments[i];
      p = keyOf(a) === keyOf(p) ? b : a;
      line.push(p);
      const meet = at.get(keyOf(p));
      const next = meet.length === 2 ? meet.find((k) => k !== i) : undefined;
      if (next === undefined || used.has(next)) return line;
      i = next;
    }
  };
  const out = [];
  for (const [, meet] of at) if (meet.length !== 2) for (const i of meet) {
    if (used.has(i)) continue;
    const p = segments[i].find((q) => at.get(keyOf(q)) === meet);
    out.push(walk(i, p));
  }
  segments.forEach((s, i) => { if (!used.has(i)) out.push(walk(i, s[0])); }); // closed loops
  return out;
}

// Ask the engine when it is active, else (or when it fails) the built-in routine.
export async function askEngine(builtIn, command, args, call = invoke) {
  if ((await loadGeosStatus()).active) {
    try {
      const answer = await call(command, args);
      if (answer !== null && answer !== undefined) return answer;
    } catch (error) {
      console.warn(`[geometry] ${command} failed; the built-in routine is used:`, error?.message || error);
    }
  }
  return builtIn[command](args);
}
const ask = (command, args) => askEngine(BUILT_IN, command, args);

/** For each ring, whether it holds each point (`[[bool, …], …]`); on the edge counts. */
export const locatePoints = (rings, points) => (rings.length && points.length ? ask('geos_locate_points', { rings, points }) : Promise.resolve(rings.map(() => [])));

const plain = ({ parts, holes }) => ({ parts, holes: holes || [] });

/**
 * The union of `shapes` (each `{ parts, holes }`) cut by `layers` (each a
 * list of rings, the first one winning where two overlap): `[{ zones, area
 * }]`, `zones` the index per layer or null outside. The areas add up to the
 * union's own.
 */
export const splitShapes = (shapes, layers) => ask('geos_split_shapes', { shapes: shapes.map(plain), layers });

/** The ground under runs of full `width` (`segments` `[[a, b], …]`) with `extra` rings, each part counted once: `{ area, perimeter, faces }`. */
export const corridor = (segments, width, extra = []) => ask('geos_corridor', { segments, width, extra });

/** Everything within `distance` of the lines and rings: `{ area, perimeter, faces }`. */
export const bufferAround = ({ lines = [], rings = [] }, distance) => ask('geos_buffer', { lines, rings, distance });

/** What of each item (`{ ring }` or `{ line }`) lies in `shape`: `[{ area, length, at }]`. */
export const overlapsWith = (shape, items) => (items.length ? ask('geos_overlaps', { shape: plain(shape), items }) : Promise.resolve([]));

/** `lines` split where they cross or end on each other, joined again where just two ends meet. */
export const nodeLines = (lines) => (lines.length ? ask('geos_node_lines', { lines }) : Promise.resolve([]));
