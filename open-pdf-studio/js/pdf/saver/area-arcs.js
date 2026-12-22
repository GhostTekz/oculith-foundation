// Curved edges of an area markup (measured area, filled area) in the file.
//
// An arc edge is a quadratic Bézier (annotations/arc-points.js): the point
// that ends it carries `arc: true` and a `bulge`, and its control point lies
// on the perpendicular through the middle of the chord at bulge × chord from
// it (so the curve stands bulge × chord / 2 off the chord at its middle;
// this is not the bulge of a DXF polyline). The area is measured over 16
// straight steps along each curve.
//
// A filled area keeps its vertices in /Vertices and /OPS_Holes, with the arcs
// beside them as parallel arrays:
//
//   /OPS_ArcFlags, /OPS_ArcBulges          one entry per outer vertex
//   /OPS_HoleArcFlags, /OPS_HoleArcBulges  one array per ring of /OPS_Holes
//
// written only when a ring has a curved edge.
//
// A measured area carries a number, so its standard keys must describe the
// shape that number was measured over, for every reader: an earlier version
// of this editor and other programs read /Vertices (and this editor's
// /OPS_Holes) as straight edges and know nothing of the arc keys. A curved
// measured area therefore writes the 16 steps of each curve into /Vertices
// and /OPS_Holes, and keeps its own vertices, arcs and bulges in
//
//   /OPS_CurveV1   JSON { "v": 1, "rings": [...], "model": [...] }
//
// `rings`: the outline, then the rings of /OPS_Holes in their order, each a
// list of [x, y] (page space, as /Vertices) or [x, y, bulge] for the point
// that ends a curved edge. `model`: the same rings as [x, y] exactly as the
// drawing held them. On open the rings are expanded again and compared with
// /Vertices and /OPS_Holes: equal (to the rounding of a page-space round
// trip) gives the curved model back; anything else means another program or
// an earlier version changed the shape, and the standard keys are read as
// the straight polygon they are. A measured area without the key reads the
// parallel arrays above (written for it by one earlier version), and without
// those its straight edges. A straight area is saved as it always was.
//
// A curved measured area saved before any of these keys is in its file as
// its bare vertices with the number of the curved shape, and nothing else of
// the curve: it reads as a straight area and cannot be told from one. (The
// markup's box was taken over the curve, but also over its label, so a box
// wider than the vertices proves nothing.)
//
// A ring of fewer than three points is no ring: it is not written, and the
// arcs of the rings after it keep their place.
//
// The appearance stream draws the same curve: a quadratic Bézier is exactly
// the cubic whose control points lie two thirds of the way from each end to
// the quadratic's control point.

import { PDFName, PDFString, PDFHexString } from 'pdf-lib';
import { arcControlPoint, expandArcPoints } from '../../annotations/arc-points.js';
import { sameToRounding } from '../exact-values.js';

export const CURVE_KEY = 'OPS_CurveV1';
const CURVE_VERSION = 1;
// Far above any real area (about 60 characters a vertex); a longer text is
// not this editor's.
const CURVE_TEXT_MAX = 64 * 1024 * 1024;
const DEFAULT_BULGE = 0.3;

/**
 * The bulge written for an arc point: its own finite number, the default
 * when it carries none, and null when its number is not finite (NaN or an
 * infinity describes no curve: the edge is saved as the straight edge).
 */
function storedBulge(pt) {
  if (typeof pt.bulge !== 'number') return DEFAULT_BULGE;
  return Number.isFinite(pt.bulge) ? pt.bulge : null;
}
/** Does `pt` end a curved edge the file can hold? */
const isArc = (pt) => !!pt && pt.arc === true && storedBulge(pt) !== null;
const hasArc = (ring) => Array.isArray(ring) && ring.some(isArc);

/** A ring as the file means it: every curved edge with its stored bulge. */
function fileRing(ring) {
  return ring.map((pt) => (isArc(pt) ? { x: pt.x, y: pt.y, arc: true, bulge: storedBulge(pt) } : { x: pt.x, y: pt.y }));
}

/** The straight steps the area of `ring` is measured over (the ring itself when it has no curve). */
const chordRing = (ring) => (hasArc(ring) ? expandArcPoints(fileRing(ring)) : ring);

/** The rings of `holes` that are written to /OPS_Holes: those of three points or more. */
export function fileHoles(holes) {
  return Array.isArray(holes) ? holes.filter((ring) => Array.isArray(ring) && ring.length >= 3) : [];
}

/**
 * `ann` as it is saved: an area whose curved edge has a bulge that is no
 * finite number gets that edge straight (the markup is kept and the save
 * goes on); every other markup is returned as it is.
 */
export function withFileArcs(ann) {
  if (!ann || (ann.type !== 'measureArea' && ann.type !== 'filledArea')) return ann;
  const broken = (ring) => Array.isArray(ring)
    && ring.some((pt) => !!pt && pt.arc === true && storedBulge(pt) === null);
  const mend = (ring) => (broken(ring)
    ? ring.map((pt) => {
      if (!pt || pt.arc !== true || storedBulge(pt) !== null) return pt;
      const { arc: _arc, bulge: _bulge, ...straight } = pt;
      return straight;
    })
    : ring);
  const holes = Array.isArray(ann.holes) ? ann.holes : null;
  if (!broken(ann.points) && !(holes && holes.some(broken))) return ann;
  return { ...ann, points: mend(ann.points), ...(holes ? { holes: holes.map(mend) } : {}) };
}

/** Flags and bulges of one ring, and whether it has a curved edge at all. */
function ringArcs(ring) {
  const flags = [];
  const bulges = [];
  let any = false;
  for (const pt of ring) {
    const arc = isArc(pt);
    flags.push(arc ? 1 : 0);
    bulges.push(arc ? storedBulge(pt) : 0);
    if (arc) any = true;
  }
  return { flags, bulges, any };
}

/**
 * Writes the arc keys of a filled area on `annotDict`, for the rings of
 * `ann.holes` that are written to /OPS_Holes (fileHoles), in that order.
 */
export function writeAreaArcs(annotDict, ann, context) {
  const holes = fileHoles(ann.holes);
  if (holes.length > 0) {
    const rings = holes.map(ringArcs);
    if (rings.some((r) => r.any)) {
      annotDict.set(PDFName.of('OPS_HoleArcFlags'), context.obj(rings.map((r) => context.obj(r.flags))));
      annotDict.set(PDFName.of('OPS_HoleArcBulges'), context.obj(rings.map((r) => context.obj(r.bulges))));
    }
  }
  const outer = ringArcs(ann.points || []);
  if (outer.any) {
    annotDict.set(PDFName.of('OPS_ArcFlags'), context.obj(outer.flags));
    annotDict.set(PDFName.of('OPS_ArcBulges'), context.obj(outer.bulges));
  }
}

/**
 * Puts the arcs read from the file (loader/color-extraction.js) back on the
 * outer ring `points`, in place. Flags that do not match the vertices one to
 * one are not ours to apply: the ring stays straight.
 */
export function applyOuterArcs(points, extra) {
  const flags = extra && extra.opsArcFlags;
  if (!flags || flags.length !== points.length) return points;
  const bulges = extra.opsArcBulges;
  for (let i = 0; i < points.length; i++) {
    if (flags[i]) {
      points[i].arc = true;
      points[i].bulge = (bulges && bulges[i] != null) ? bulges[i] : 0.3;
    }
  }
  return points;
}

/**
 * The arc of point `pi` of ring `hi` of the holes read from /OPS_Holes: {}
 * or { arc, bulge }. The arc arrays count every ring of the file, so a ring
 * the read dropped (fewer than three points) is counted by its place there
 * (`extra.holeFileIndex`), and flags that do not match the ring's points one
 * to one are not applied.
 */
export function holeArc(extra, hi, pi) {
  if (!extra) return {};
  const at = Array.isArray(extra.holeFileIndex) ? extra.holeFileIndex[hi] : hi;
  const flags = extra.opsHoleArcFlags && extra.opsHoleArcFlags[at];
  const ring = extra.holes && extra.holes[hi];
  if (!flags || !ring || flags.length !== ring.length || !flags[pi]) return {};
  const bulges = extra.opsHoleArcBulges && extra.opsHoleArcBulges[at];
  return { arc: true, bulge: (bulges && bulges[pi] != null) ? bulges[pi] : 0.3 };
}

// ── /OPS_CurveV1: a curved measured area ────────────────────────────────────

/**
 * The rings of a measured area as its standard keys hold them: `outer` for
 * /Vertices and `holes` for /OPS_Holes, each curve as the straight steps it
 * is measured over. A straight area gives its own rings.
 */
export function measuredAreaFile(ann) {
  return { outer: chordRing(ann.points), holes: fileHoles(ann.holes).map(chordRing) };
}

// A number as JSON holds it exactly: the shortest text that reads back as
// the same number, and the sign of a negative zero (JSON.stringify drops it).
const numberText = (n) => (Object.is(n, -0) ? '-0' : String(n));
const listText = (list, item) => `[${list.map(item).join(',')}]`;

/** `rings` as the record holds them: [x, y] or, for the end of a curved edge, [x, y, bulge]. */
const ringsText = (rings, X, Y) => listText(rings, (ring) => listText(fileRing(ring), (pt) => listText(
  pt.arc ? [X(pt.x), Y(pt.y), pt.bulge] : [X(pt.x), Y(pt.y)], numberText)));

/**
 * Writes /OPS_CurveV1 on the dictionary of a measured area that has a curved
 * edge (nothing for a straight one). `ann` is the markup in the frame `X`
 * and `Y` turn to page space; `model` is the same markup as the drawing
 * holds it.
 */
export function writeAreaCurve(annotDict, ann, model, X, Y) {
  const rings = [ann.points, ...fileHoles(ann.holes)];
  if (!rings.some(hasArc)) return;
  let text = `{"v":${CURVE_VERSION},"rings":${ringsText(rings, X, Y)}`;
  const own = model ? [model.points, ...fileHoles(model.holes)] : [];
  const finite = (pt) => !!pt && Number.isFinite(pt.x) && Number.isFinite(pt.y);
  if (own.length === rings.length && own.every((ring, i) => Array.isArray(ring)
      && ring.length === rings[i].length && ring.every(finite))) {
    text += `,"model":${listText(own, (ring) => listText(ring, (pt) => listText([pt.x, pt.y], numberText)))}`;
  }
  annotDict.set(PDFName.of(CURVE_KEY), PDFString.of(`${text}}`));
}

/**
 * The curve record of the dictionary's /OPS_CurveV1 object: { rings, model },
 * `rings` as point lists ({ x, y } in page space, with `arc` and `bulge` on
 * the point that ends a curved edge), `model` as lists of [x, y] or null.
 * Null for anything that is not a whole record of this version.
 */
export function readAreaCurve(raw) {
  return parseCurve(raw instanceof PDFString || raw instanceof PDFHexString ? raw.decodeText() : null);
}

function parseCurve(text) {
  if (typeof text !== 'string' || !text || text.length > CURVE_TEXT_MAX) return null;
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== 'object' || data.v !== CURVE_VERSION) return null;
  if (!Array.isArray(data.rings) || data.rings.length === 0) return null;
  const rings = [];
  for (const ring of data.rings) {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    const points = [];
    for (const v of ring) {
      if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3) || !v.every(Number.isFinite)) return null;
      points.push(v.length === 3 ? { x: v[0], y: v[1], arc: true, bulge: v[2] } : { x: v[0], y: v[1] });
    }
    rings.push(points);
  }
  const model = Array.isArray(data.model) && data.model.length === rings.length
    && data.model.every((ring, i) => Array.isArray(ring) && ring.length === rings[i].length
      && ring.every((v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)))
    ? data.model : null;
  return { rings, model };
}

const sameRing = (read, kept) => read.length === kept.length
  && read.every((p, i) => sameToRounding(p.x, kept[i].x) && sameToRounding(p.y, kept[i].y));

/**
 * The curved rings of `curve` in the editor's coordinates, when their
 * straight steps are the rings the standard keys hold (`fileRings`: the
 * outline from /Vertices, then the holes); null when the shape in the
 * standard keys is another one.
 */
function curveInApp(curve, toApp) {
  return curve.rings.map((ring) => ring.map((pt) => {
    const [x, y] = toApp(pt.x, pt.y);
    return pt.arc ? { x, y, arc: true, bulge: pt.bulge } : { x, y };
  }));
}

function restoreCurve(curve, fileRings, toApp) {
  if (curve.rings.length !== fileRings.length) return null;
  const rings = curveInApp(curve, toApp);
  if (!rings.every((ring, i) => sameRing(fileRings[i], chordRing(ring)))) return null;
  // The numbers the drawing held, where the page-space round trip gave them
  // back to rounding (a turned page gives other coordinates: those stay).
  const kept = curve.model;
  if (kept && rings.every((ring, i) => ring.every((p, j) => sameToRounding(p.x, kept[i][j][0]) && sameToRounding(p.y, kept[i][j][1])))) {
    rings.forEach((ring, i) => ring.forEach((p, j) => { p.x = kept[i][j][0]; p.y = kept[i][j][1]; }));
  }
  return rings;
}

// ── The rounding of a polygon another writer saved ──────────────────────────
// A writer that does not know /OPS_CurveV1 may save /Vertices and /OPS_Holes
// with fewer decimals. Past the rounding of a page-space round trip the kept
// curve no longer fits and the polygon is read as it is; its area is then
// not exactly the area the stored number was measured over, without the
// shape having been changed. How far apart the two can be follows from the
// decimals the file holds:
//
//   Each coordinate is off by at most d = step / 2 (step: one unit of the
//   last decimal written). Let q be the ring in the file and p = q - e the
//   ring before rounding, |e.x| and |e.y| at most d for every vertex. The
//   shoelace area is bilinear in the vertices, so
//
//     A(p) - A(q) = -1/2 SUM e_i x (q_i+1 - q_i-1) + 1/2 SUM e_i x e_i+1
//
//   For a vector v, |e x v| <= d (|v.x| + |v.y|), and q_i+1 - q_i-1 is the
//   sum of the two edges at vertex i, so the first sum is at most
//   1/2 d SUM (L1 of both edges at i) = d * P1, with P1 the perimeter of q
//   measured as |dx| + |dy| along each edge. |e_i x e_i+1| <= 2 d^2, so the
//   second is at most n d^2 for n vertices. Hence
//
//     |A(p) - A(q)| <= d * P1 + n * d^2          (per ring)
//
// and for rings that are nested or apart, whose net area is the sum of
// their ring areas with a sign, the sum of this over the rings. Nothing is
// added to it: a coordinate with more decimals makes the step smaller, and
// a polygon written in full has a bound far below anything a label shows.

/** One unit of the last decimal of `x` as the file writes it (the shortest text of the number). */
function lastDecimalStep(x) {
  const [mantissa, exponent] = String(Math.abs(x)).split('e');
  const point = mantissa.indexOf('.');
  const decimals = (point < 0 ? 0 : mantissa.length - point - 1) - (exponent ? Number(exponent) : 0);
  return 10 ** -Math.max(0, decimals);
}

/**
 * The coarsest rounding the coordinates `numbers` can have had: one unit of
 * the last decimal of the number with the most decimals. Null without numbers.
 */
export function coordinateStep(numbers) {
  let step = null;
  for (const x of numbers) {
    if (!Number.isFinite(x)) return null;
    const s = lastDecimalStep(x);
    if (step === null || s < step) step = s;
  }
  return step;
}

/**
 * Whether the rings in the file are the straight steps of the kept curve
 * written with fewer decimals: the same rings with the same number of
 * points, every coordinate within `d` (the editor's units: half a step of
 * the last decimal) of the step it stands for. Only then is the difference
 * between their area and the area the stored number was measured over the
 * rounding bounded below; a shape changed in any other way (a point moved
 * further, one added or removed, a ring changed) is compared with the
 * arithmetic bound alone.
 */
function roundedCurve(curve, fileRings, toApp, d) {
  if (!(d > 0) || curve.rings.length !== fileRings.length) return false;
  const near = (a, b) => Math.abs(a - b) <= d * (1 + 1e-9) || sameToRounding(a, b);
  return curveInApp(curve, toApp).every((ring, i) => {
    const steps = chordRing(ring);
    const file = fileRings[i];
    return steps.length === file.length && file.every((p, j) => near(p.x, steps[j].x) && near(p.y, steps[j].y));
  });
}

/**
 * The most rounding slack a measured area can carry (page units squared in
 * the editor's units): the bound derived above for coordinates rounded to
 * whole page units, the coarsest rounding coordinateStep can find. A slack
 * read from a file (/OPS_OutlineNoteV1) is held to it, so a file cannot
 * widen the comparison of its own number without bound.
 */
export function slackCeiling(rings, unitsPerPageUnit = 1) {
  return roundingSlack(rings, 1, unitsPerPageUnit);
}

/**
 * The bound derived above for `rings` (point lists in the editor's
 * coordinates), whose coordinates were written with `step` in page space;
 * `unitsPerPageUnit`: the editor's units to one page-space unit.
 */
export function roundingSlack(rings, step, unitsPerPageUnit = 1) {
  if (!(step > 0) || !(unitsPerPageUnit > 0)) return 0;
  const d = (step / 2) * unitsPerPageUnit;
  let slack = 0;
  for (const ring of rings) {
    let p1 = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      p1 += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    }
    slack += d * p1 + ring.length * d * d;
  }
  return slack;
}

/**
 * The rings of a measured area read from the file: `points` (the outline)
 * and `holes` (null without any). `outer` is /Vertices in the editor's
 * coordinates, `extra` what loader/color-extraction.js read, `toApp` turns a
 * page-space point into [x, y] of the editor.
 *
 *   - /OPS_CurveV1 whose straight steps are the shape in the file: the
 *     curved rings, as they were drawn;
 *   - /OPS_CurveV1 that no longer fits (`stale: true`): the shape in the
 *     file, straight. Its arcs describe a shape the file no longer holds.
 *     `slack` is then how far the area of that shape can lie from the area
 *     before its coordinates were rounded (`extra.polygonStep`, see above),
 *     where every coordinate is within that rounding of the curve's steps
 *     (else 0);
 *   - no /OPS_CurveV1: the parallel arc arrays, else straight edges.
 */
export function measuredAreaRings(outer, extra, toApp) {
  const holes = (extra && Array.isArray(extra.holes) ? extra.holes : []).map((ring) => ring.map((pt) => {
    const [x, y] = toApp(pt.x, pt.y);
    return { x, y };
  }));
  const curve = extra && extra.opsCurve;
  if (curve) {
    const rings = restoreCurve(curve, [outer, ...holes], toApp);
    if (rings) return { points: rings[0], holes: rings.length > 1 ? rings.slice(1) : null, stale: false };
    const [ox, oy] = toApp(0, 0);
    const [ux, uy] = toApp(1, 0);
    const unit = Math.hypot(ux - ox, uy - oy);
    // The rounding bound only where the file holds the curve's steps,
    // rounded; any other change is compared with the arithmetic bound alone.
    const rounded = extra.polygonStep > 0 && roundedCurve(curve, [outer, ...holes], toApp, (extra.polygonStep / 2) * unit);
    const slack = rounded ? roundingSlack([outer, ...holes], extra.polygonStep, unit) : 0;
    return { points: outer, holes: holes.length ? holes : null, stale: true, slack };
  }
  applyOuterArcs(outer, extra);
  holes.forEach((ring, hi) => ring.forEach((pt, pi) => Object.assign(pt, holeArc(extra, hi, pi))));
  return { points: outer, holes: holes.length ? holes : null, stale: false };
}

/**
 * The cubic of the arc edge from `prev` into `pt`: its two control points.
 * Exactly the curve the screen draws with the quadratic control point.
 */
export function arcCubic(prev, pt) {
  const cp = arcControlPoint(prev, pt);
  return {
    c1: { x: prev.x + (2 / 3) * (cp.x - prev.x), y: prev.y + (2 / 3) * (cp.y - prev.y) },
    c2: { x: pt.x + (2 / 3) * (cp.x - pt.x), y: pt.y + (2 / 3) * (cp.y - pt.y) },
  };
}

/**
 * The edges of a closed ring in drawing order: the edge into each point after
 * the first, then the closing edge into the first. `arc`: a curved edge.
 */
export function ringEdges(ring) {
  const edges = [];
  const n = ring.length;
  for (let i = 1; i <= n; i++) {
    const to = ring[i % n];
    edges.push({ from: ring[i - 1], to, arc: isArc(to) });
  }
  return edges;
}

/**
 * Where the curved edges of a ring reach furthest in x and in y: the points
 * of each curve where it turns back, which can lie outside the box of the
 * vertices. A straight ring has none.
 */
export function arcExtremes(ring) {
  const out = [];
  if (!Array.isArray(ring) || ring.length < 2) return out;
  for (const { from, to, arc } of ringEdges(ring)) {
    if (!arc) continue;
    const cp = arcControlPoint(from, to);
    for (const k of ['x', 'y']) {
      const d = from[k] - 2 * cp[k] + to[k];
      if (d === 0) continue;
      const t = (from[k] - cp[k]) / d;
      if (!(t > 0 && t < 1)) continue;
      const u = 1 - t;
      out.push({
        x: u * u * from.x + 2 * u * t * cp.x + t * t * to.x,
        y: u * u * from.y + 2 * u * t * cp.y + t * t * to.y,
      });
    }
  }
  return out;
}

// ── The same record in an XFDF export (annotations/xfdf.js) ─────────────────
// XFDF has no curved edge and no cut-out for a polygon: its <vertices> are
// the outline, each curve as its straight steps, and the rings themselves
// travel in an attribute of this editor, in the drawing's own coordinates.

/** The outline of an area as XFDF <vertices> hold it. */
export function areaOutline(ann) {
  return chordRing(ann.points);
}

/** The rings of an area for the XFDF attribute; null for a straight area without further rings. */
export function areaRingsText(ann) {
  const rings = [ann.points, ...fileHoles(ann.holes)];
  if (rings.length === 1 && !hasArc(rings[0])) return null;
  const same = (v) => v;
  return `{"v":${CURVE_VERSION},"rings":${ringsText(rings, same, same)}}`;
}

/**
 * The rings of an area from the XFDF attribute `text`: { points, holes },
 * when `outline` (the <vertices>) is still the straight steps of its
 * outline; null otherwise (another program changed the shape: the vertices
 * are the polygon).
 */
export function areaRingsFromText(text, outline) {
  const curve = parseCurve(text);
  if (!curve || !sameRing(outline, chordRing(curve.rings[0]))) return null;
  return { points: curve.rings[0], holes: curve.rings.slice(1) };
}
