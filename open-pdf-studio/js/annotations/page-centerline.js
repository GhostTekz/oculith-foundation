// The middle line of a long outline, in page points: a cable tray or a duct
// bank drawn by its two edges becomes one line to measure, with its corners,
// tees and crossings. Nothing here is stored.
//
// The outline is filled with triangles between its edges. The middle of every
// side that joins two of them lies half way between the walls, so those
// middles, joined up, run down the middle. The short spurs into the corners
// are cut away, each stretch is made straight again, and stretches meet where
// their lines do.
//
// As in page-overlay.js the desktop geometry engine (GEOS) answers when it is
// active (open-pdf-geos/src/centerline.rs) and the routine below otherwise:
// the same steps on other triangles, held to one set of worked answers in
// open-pdf-geos/tests/centerline-cases.json.

import { askEngine, dist, holds, openRing, shapeRegion } from './page-overlay.js';
import { triangles } from './page-planning.js';

/** Edges are cut into pieces of this share of the usual width, so no triangle reaches along the run. */
const PIECE = 1 / 3;
/** An outline cut into more pieces than this is not a run. */
const MOST_PIECES = 6000;
/** How far, in pieces, the points of a wall are set outwards. */
const BULGE = 1e-7;
/** A triangle this flat lies along a wall. */
const SLIVER = 1e-6;
/** A spur shorter than this many widths leads into a corner. */
const SPUR = 1.05;
/** A line may stray this share of the width before it counts as a corner. */
const STRAY = 0.06;
/** A stretch this many widths long gives its direction to the corner beside it. */
const STRETCH = 0.6;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const lengthOf = (line) => line.reduce((sum, p, i) => sum + (i ? dist(line[i - 1], p) : 0), 0);
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

const toSegment = (p, a, b) => {
  const d = sub(b, a), long = dot(d, d), t = long ? Math.max(0, Math.min(1, dot(sub(p, a), d) / long)) : 0;
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1]);
};
const wallGap = (rings, p) => rings.reduce((near, ring) => ring.reduce((n, a, i) => Math.min(n, toSegment(p, a, ring[(i + 1) % ring.length])), near), Infinity);

const areaOf = (ring) => ring.reduce((sum, p, i) => sum + cross(p, ring[(i + 1) % ring.length]), 0) / 2;

// Points along one wall would lie on one line only nearly, some to each side
// of it. They are set a hair outwards instead, so the wall is always the edge.
const pieces = (rings, step) => rings.map((ring, r) => {
  const out = (areaOf(ring) > 0) === (r === 0) ? 1 : -1;
  return ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length], long = dist(a, b), n = Math.max(1, Math.ceil(long / step)), d = sub(b, a);
    return Array.from({ length: n }, (_, k) => {
      const t = k / n, bulge = long ? (out * BULGE * step * 4 * t * (1 - t)) / long : 0;
      return [a[0] + d[0] * t + d[1] * bulge, a[1] + d[1] * t - d[0] * bulge];
    });
  });
});

/** The triangles between the walls: corner numbers into the outline's own points, cut finer until every wall is a side. */
function filled(rings, step) {
  for (let turn = 0; turn < 5; turn++, step /= 2) {
    const cut = pieces(rings, step), points = cut.flat();
    if (points.length > MOST_PIECES) break;
    const found = triangles(points).filter((t) => {
      const c = [0, 1].map((k) => (points[t[0]][k] + points[t[1]][k] + points[t[2]][k]) / 3);
      return rings.filter((ring) => holds(ring, c)).length % 2 === 1;
    });
    const sides = new Set(found.flatMap(([a, b, c]) => [sideOf(a, b), sideOf(b, c), sideOf(c, a)]));
    let from = 0;
    const whole = cut.every((ring) => { const start = from; from += ring.length; return ring.every((_, i) => sides.has(sideOf(start + i, start + ((i + 1) % ring.length)))); });
    // What the points of one wall enclose is no ground.
    if (whole) return { points, found: found.filter((t) => { const [a, b, c] = t.map((i) => points[i]); return Math.abs(cross(sub(b, a), sub(c, a))) > SLIVER * Math.max(dist(a, b), dist(b, c), dist(c, a)) * step; }) };
  }
  throw new Error('This outline is too complex for a middle line.');
}
const sideOf = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);

/** The middles joined up: `spots`, and for each the spots it is joined to. */
function middles({ points, found }) {
  const owners = new Map();
  found.forEach((t, i) => { for (let k = 0; k < 3; k++) { const s = sideOf(t[k], t[(k + 1) % 3]); if (!owners.has(s)) owners.set(s, []); owners.get(s).push(i); } });
  const spots = [], joined = [], spotOf = new Map();
  const spot = (p) => { spots.push(p); joined.push(new Set()); return spots.length - 1; };
  const join = (a, b) => { joined[a].add(b); joined[b].add(a); };
  for (const t of found) {
    const inner = [];
    for (let k = 0; k < 3; k++) {
      const s = sideOf(t[k], t[(k + 1) % 3]);
      if (owners.get(s).length < 2) continue;
      if (!spotOf.has(s)) spotOf.set(s, spot(middle(points[t[k]], points[t[(k + 1) % 3]])));
      inner.push(spotOf.get(s));
    }
    if (inner.length === 2) join(inner[0], inner[1]);
    if (inner.length === 3) { const c = spot([0, 1].map((k) => (points[t[0]][k] + points[t[1]][k] + points[t[2]][k]) / 3)); for (const i of inner) join(c, i); }
  }
  return { spots, joined };
}

/** The runs of a graph between its ends and junctions, then the loops without any. */
function chains({ joined }) {
  const out = [], seen = new Set(), key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  const walk = (a, b) => {
    const chain = [a, b];
    seen.add(key(a, b));
    while (chain.at(-1) !== a && joined[chain.at(-1)].size === 2) {
      const next = [...joined[chain.at(-1)]].find((n) => !seen.has(key(chain.at(-1), n)));
      if (next === undefined) break;
      seen.add(key(chain.at(-1), next)); chain.push(next);
    }
    return chain;
  };
  joined.forEach((set, a) => { if (set.size !== 2) for (const b of [...set].sort((p, q) => p - q)) if (!seen.has(key(a, b))) out.push(walk(a, b)); });
  joined.forEach((set, a) => { for (const b of [...set].sort((p, q) => p - q)) if (!seen.has(key(a, b))) out.push(walk(a, b)); });
  return out;
}

/** Cut the spurs, and make one junction of two that stand within a width of each other. */
function pruned(graph, rings) {
  const { spots, joined } = graph, at = (chain) => chain.map((i) => spots[i]);
  const part = (a, b) => { joined[a].delete(b); joined[b].delete(a); };
  const width = (i) => 2 * wallGap(rings, spots[i]);
  for (let again = true; again;) {
    again = false;
    const all = chains(graph);
    for (const chain of all) {
      const [first, last] = [chain[0], chain.at(-1)], ends = [joined[first].size, joined[last].size];
      if (Math.min(...ends) !== 1 || Math.max(...ends) < 3) continue;
      if (lengthOf(at(chain)) > SPUR * width(ends[0] === 1 ? last : first)) continue;
      for (let i = 1; i < chain.length; i++) part(chain[i - 1], chain[i]);
      again = true;
    }
    if (again) continue;
    for (const chain of all) {
      const [first, last] = [chain[0], chain.at(-1)];
      if (first === last || joined[first].size < 3 || joined[last].size < 3 || lengthOf(at(chain)) > SPUR * Math.max(width(first), width(last))) continue;
      for (let i = 1; i < chain.length; i++) part(chain[i - 1], chain[i]);
      const c = middle(spots[first], spots[last]);
      for (const n of [...joined[last]]) { part(last, n); if (n !== first) { joined[first].add(n); joined[n].add(first); } }
      spots[first] = c;
      again = true;
      break;
    }
  }
}

/** The corners of `line` it cannot do without: nothing left out strays more than `stray`. */
function corners(line, stray) {
  const keep = new Set([0, line.length - 1]), todo = [[0, line.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    let far = -1, most = stray;
    for (let i = a + 1; i < b; i++) { const d = toSegment(line[i], line[a], line[b]); if (d > most) { most = d; far = i; } }
    if (far > 0) { keep.add(far); todo.push([a, far], [far, b]); }
  }
  return [...keep].sort((a, b) => a - b);
}

/** The straight that lies closest to `points`: `{ p, u }`, or null for one spot. */
function through(points) {
  const n = points.length, p = [0, 1].map((k) => points.reduce((s, q) => s + q[k], 0) / n);
  let xx = 0, xy = 0, yy = 0;
  for (const q of points) { const d = sub(q, p); xx += d[0] * d[0]; xy += d[0] * d[1]; yy += d[1] * d[1]; }
  if (!(xx + yy > 0)) return null;
  const turn = Math.atan2(2 * xy, xx - yy) / 2, u = [Math.cos(turn), Math.sin(turn)];
  return { p, u: dot(u, sub(points[n - 1], points[0])) < 0 ? [-u[0], -u[1]] : u };
}

/** Where straights meet: the spot nearest to all of them, or null when they run the same way. */
function meeting(straights) {
  let a = 0, b = 0, c = 0, x = 0, y = 0;
  for (const { p, u } of straights) {
    const [nx, ny] = [-u[1], u[0]], d = nx * p[0] + ny * p[1];
    a += nx * nx; b += nx * ny; c += ny * ny; x += nx * d; y += ny * d;
  }
  const det = a * c - b * b;
  return det > 0.01 * (a + c) * (a + c) ? [(c * x - b * y) / det, (a * y - b * x) / det] : null;
}

/** A run cut into long straights and what lies between them: `[{ line, from, to } | { point }]`. */
function stretches(line, width) {
  const keep = corners(line, STRAY * width), out = [];
  for (let k = 0; k + 1 < keep.length; k++) {
    const [from, to] = [keep[k], keep[k + 1]], long = dist(line[from], line[to]);
    if (long >= STRETCH * width) {
      // Near a corner the middles already leave the straight: they do not decide its direction.
      const off = Math.min(0.75 * width, 0.3 * long), inner = line.slice(from, to + 1).filter((p) => dist(p, line[from]) >= off && dist(p, line[to]) >= off);
      const straight = (inner.length > 1 && through(inner)) || through([line[from], line[to]]);
      out.push({ ...straight, a: line[from], b: line[to] });
    } else out.push({ point: line[to] });
  }
  return out;
}

const drop = (straight, q) => { const t = dot(sub(q, straight.p), straight.u); return [straight.p[0] + straight.u[0] * t, straight.p[1] + straight.u[1] * t]; };

/** The corners between a run's stretches, without its two ends. */
function bends(parts, width) {
  const out = [];
  let before = null, between = [];
  for (const part of parts) {
    if (part.point) { between.push(part.point); continue; }
    if (before) {
      const at = meeting([before, part]), near = at && dist(at, before.b) <= 1.5 * width && dist(at, part.a) <= 1.5 * width;
      const ends = [drop(before, before.b), drop(part, part.a)], gap = lengthOf([before.b, ...between]);
      if (near) out.push(at);
      // A bend drawn wide keeps its own points; a change of width between two straights is no bend, only a step when they are not in line.
      else if (gap > 1.5 * width || Math.abs(cross(before.u, part.u)) > 0.1) out.push(ends[0], ...between.slice(0, -1), ends[1]);
      else if (dist(drop(before, part.a), ends[1]) > STRAY * width) out.push(...ends);
    }
    before = part; between = [];
  }
  return out;
}

/** The end of a straight carried on to the wall it runs into, or the spot itself. */
function toWall(rings, p, u, width) {
  let best = Infinity;
  for (const ring of rings) ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], e = sub(b, a), k = cross(u, e);
    if (Math.abs(k) < 1e-12) return;
    const t = cross(sub(a, p), e) / k, s = cross(sub(a, p), u) / k;
    if (t >= -1e-9 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, t);
  });
  return best <= 1.5 * width ? [p[0] + u[0] * best, p[1] + u[1] * best] : p;
}

function face(rings) {
  const around = rings.reduce((s, r) => s + lengthOf([...r, r[0]]), 0);
  const area = rings.reduce((s, r, i) => s + (i ? -1 : 1) * Math.abs(areaOf(r)), 0);
  const usual = (2 * area) / around;
  if (!(usual > 0)) return [];
  const graph = middles(filled(rings, usual * PIECE));
  const widest = 2 * Math.max(...graph.spots.map((p) => wallGap(rings, p)));
  pruned(graph, rings);
  const { spots, joined } = graph;
  const runs = chains(graph).map((chain) => {
    const line = chain.map((i) => spots[i]), width = 2 * median(line.map((p) => wallGap(rings, p)));
    return { chain, line, width, loop: chain[0] === chain.at(-1) && joined[chain[0]].size === 2 };
  });
  for (const run of runs) {
    if (run.loop) {
      // Start a loop in the middle of its longest straight, so no corner is lost there.
      const ring = run.line.slice(0, -1), keep = corners(run.line, STRAY * run.width);
      let best = 0;
      for (let k = 1; k + 1 < keep.length; k++) if (dist(run.line[keep[k]], run.line[keep[k + 1]]) > dist(run.line[keep[best]], run.line[keep[best + 1]])) best = k;
      const start = Math.floor((keep[best] + keep[best + 1]) / 2) % ring.length;
      run.line = [...ring.slice(start), ...ring.slice(0, start + 1)];
    }
    run.parts = stretches(run.line, run.width);
  }
  // Where runs meet: the spot nearest to the straights that come in.
  const meet = new Map();
  for (const run of runs) if (!run.loop) for (const [end, part] of [[run.chain[0], run.parts[0]], [run.chain.at(-1), run.parts.at(-1)]]) {
    if (joined[end].size < 2) continue;
    if (!meet.has(end)) meet.set(end, { straights: [], width: 0 });
    const m = meet.get(end);
    m.width = Math.max(m.width, run.width);
    // The last long stretch, when only a short one lies between it and the junction.
    const near = part.point ? (part === run.parts[0] ? run.parts.slice(0, 3) : run.parts.slice(-3).reverse()).find((s) => !s.point) : part;
    if (near) m.straights.push(near);
  }
  for (const [end, m] of meet) { const at = meeting(m.straights); m.at = at && dist(at, spots[end]) <= 1.5 * m.width ? at : spots[end]; }
  const made = runs.map((run) => {
    const long = run.parts.filter((s) => !s.point), between = bends(run.parts, run.width);
    // An end goes on to the wall it runs into; short pieces beside it only led to a corner.
    const end = (i, straight, at, way) => meet.get(i)?.at || (straight ? toWall(rings, drop(straight, at), [way * straight.u[0], way * straight.u[1]], run.width) : spots[i]);
    const line = (run.loop ? [...between, ...between.slice(0, 1)] : [end(run.chain[0], long[0], long[0]?.a, -1), ...between, end(run.chain.at(-1), long.at(-1), long.at(-1)?.b, 1)])
      .filter((p, i, all) => !i || dist(p, all[i - 1]) > 1e-9);
    return { points: line, width: run.width, length: lengthOf(line) };
  }).filter((run) => run.points.length > 1);
  return made.reduce((sum, run) => sum + run.length, 0) < 2 * widest ? [] : made;
}

// Whichever triangles were drawn, a line runs from its left end and the lines
// come in the order of their first corners.
const byPlace = (a, b) => (Math.abs(a[0] - b[0]) > 1e-6 ? a[0] - b[0] : Math.abs(a[1] - b[1]) > 1e-6 ? a[1] - b[1] : 0);
function fromTheLeft(run) {
  const { points } = run;
  if (dist(points[0], points.at(-1)) > 1e-9) return byPlace(points[0], points.at(-1)) <= 0 ? run : { ...run, points: [...points].reverse() };
  const ring = points.slice(0, -1);
  let start = 0;
  ring.forEach((p, i) => { if (byPlace(p, ring[start]) < 0) start = i; });
  let turned = [...ring.slice(start), ...ring.slice(0, start)];
  if (turned.length > 2 && byPlace(turned[1], turned.at(-1)) > 0) turned = [turned[0], ...turned.slice(1).reverse()];
  return { ...run, points: [...turned, turned[0]] };
}

/** The built-in routine, with the engine command it stands in for. */
export const BUILT_IN = Object.freeze({
  geos_centerlines: ({ shape }) => shapeRegion(shape).flatMap((poly) => face(poly.map(openRing))).map(fromTheLeft).sort((a, b) => byPlace(a.points[0], b.points[0]) || byPlace(a.points[1], b.points[1])),
});

/**
 * The middle lines of `shape` (`{ parts, holes }`): `[{ points, width, length }]`,
 * one for each run between ends, tees and crossings. A run that closes on
 * itself ends on its first point. An outline less than
 * two widths long has none.
 */
export const centerlines = ({ parts, holes = [] }) => askEngine(BUILT_IN, 'geos_centerlines', { shape: { parts, holes } });
