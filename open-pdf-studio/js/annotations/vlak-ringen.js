// Ringindeling voor vlak-annotaties (measureArea / filledArea).
//
// Een vlak bestaat uit de buitenring `points` plus nul of meer extra ringen in
// `holes`. Die extra ringen telden vroeger allemaal als gat: de vulling ging
// met de even-oneven-regel en de oppervlakte trok elke ring af. Voor een donut
// klopt dat, maar voor een tweede deel naast of over het eerste niet — de
// gedeelde overlap viel uit de vulling en twee gelijke delen naast elkaar
// kwamen op 0 uit (GitHub #457).
//
// DE REGEL — één regel voor scherm, oppervlakte, hoeveelheden, raakvlak en de
// appearance die bij het opslaan in het bestand komt:
//
//   * Een ring die binnen een ONEVEN aantal andere ringen ligt is een gat: hij
//     trekt af.
//   * Elke andere ring is een extra DEEL: hij telt op. Een ring los naast de
//     buitenring hoort daar dus bij in plaats van er een hap uit te nemen.
//   * "Binnen" betekent: elk hoekpunt van de ring ligt binnen of op de andere
//     ring. Een ring die er deels buiten steekt ligt er dus niet in.
//   * Rings that overlap without one enclosing the other are separate parts.
//     Their union is filled and their union is measured: a shared overlap
//     counts once. A ring that crosses itself covers all of its lobes. The
//     exact region and its area come from area-region.js; for rings that are
//     nested or apart it is the sum of the parts minus the cut-outs, as before.
//
// De niet-nul-regel werkt alleen als de ringen de goede kant op draaien:
// ringenRichten() geeft alle delen dezelfde draairichting en alle gaten de
// tegengestelde. De tekenlaag en de appearance-bouwer gebruiken die lijst.

import { unwrap } from 'solid-js/store';
import { expandArcPoints, hasArcPoints } from './arc-points.js';
import {
  netRegion, pointInPolygons, ringSumArea, flatUnionArea, areaTolerance, ringContacts, ringsMeetWithin,
  regionMultiPolygon,
  REASON_NESTED_ISLAND, REASON_RING_ROLES, REASON_OVERLAP_UNION, REASON_SELF_CROSSING,
  LIVE_WORK_BUDGET, COMMIT_WORK_BUDGET,
} from './area-region.js';

/** De ringen van een vlak: buitenring eerst, daarna de bruikbare extra ringen. */
export function vlakRingen(points, holes) {
  if (!Array.isArray(points) || points.length < 3) return [];
  const ringen = [points];
  if (Array.isArray(holes)) {
    for (const h of holes) if (Array.isArray(h) && h.length >= 3) ringen.push(h);
  }
  return ringen;
}

/** Ring met boogsegmenten uitgeklapt tot rechte stukjes (of ongewijzigd). */
function recht(ring) {
  return hasArcPoints(ring) ? expandArcPoints(ring) : ring;
}

/** Getekend oppervlak van één ring (schoenveterformule; teken = draairichting). */
export function ringOppervlak(ring) {
  const p = recht(ring);
  if (!p || p.length < 3) return 0;
  let som = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    som += a.x * b.y - b.x * a.y;
  }
  return som / 2;
}

/** Ligt (x,y) binnen deze ring? Rand telt als binnen (`marge` in px). */
function puntInRing(p, x, y, marge) {
  let binnen = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const xi = p[i].x, yi = p[i].y, xj = p[j].x, yj = p[j].y;
    // Op de rand: meteen "binnen", anders valt een gat dat de buitenrand
    // raakt willekeurig de ene of de andere kant op.
    if (marge > 0 && afstandTotLijn(x, y, xi, yi, xj, yj) <= marge) return true;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) {
      binnen = !binnen;
    }
  }
  return binnen;
}

function afstandTotLijn(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Marge waarbinnen een punt nog "op" de ring ligt: schaalt met de ringmaat. */
function randMarge(p) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const q of p) {
    if (q.x < minX) minX = q.x;
    if (q.x > maxX) maxX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.y > maxY) maxY = q.y;
  }
  return Math.max(maxX - minX, maxY - minY, 1) * 1e-9;
}

/** Winding number of a ring around (x, y): 0 is outside under the non-zero rule. */
function windingNumber(p, x, y) {
  let w = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const ax = p[j].x, ay = p[j].y, bx = p[i].x, by = p[i].y;
    if (ay <= y) {
      if (by > y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) > 0) w += 1;
    } else if (by <= y && (bx - ax) * (y - ay) - (x - ax) * (by - ay) < 0) w -= 1;
  }
  return w;
}

/** Is (x, y) covered by this ring under the non-zero rule? On the edge counts. */
function puntInRingGebied(p, x, y, marge) {
  if (marge > 0) {
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if (afstandTotLijn(x, y, p[i].x, p[i].y, p[j].x, p[j].y) <= marge) return true;
    }
  }
  return windingNumber(p, x, y) !== 0;
}

/** A ring's usable vertices: arcs expanded, a vertex with no number left out. */
function usable(ring) {
  const p = recht(ring);
  if (!p.some((q) => !q || Number.isNaN(q.x) || Number.isNaN(q.y))) return p;
  return p.filter((q) => q && !Number.isNaN(q.x) && !Number.isNaN(q.y));
}

/**
 * Nesting depth of each ring: the number of other rings that enclose it.
 * `straight` may pass the rings with their arcs already expanded.
 *
 *   * "Encloses" is judged as the region is filled, with the non-zero rule:
 *     a ring inside the centre of a star drawn in one stroke is inside it.
 *   * Two rings that enclose each other cover the same ground (the same
 *     ring entered twice). Neither is nested in the other, so a cut-out
 *     drawn twice is still one cut-out and a part drawn twice one part.
 *     The one exception is the outline itself (the first ring): a ring
 *     drawn onto it exactly lies in it, and cuts all of it away.
 */
export function ringDepths(ringen, straight = ringen.map(usable)) {
  if (ringen.length <= 1) return ringen.map(() => 0);
  const marges = straight.map(randMarge);
  const n = ringen.length;
  const encloses = Array.from({ length: n }, () => new Array(n).fill(false));
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (i === j || straight[i].length === 0 || straight[j].length < 3) continue;
      let all = true;
      for (const q of straight[i]) {
        if (!puntInRingGebied(straight[j], q.x, q.y, marges[j])) { all = false; break; }
      }
      encloses[j][i] = all;
    }
  }
  return ringen.map((_, i) => {
    let diepte = 0;
    for (let j = 0; j < n; j++) {
      if (j !== i && encloses[j][i] && (!encloses[i][j] || j === 0)) diepte++;
    }
    return diepte;
  });
}

/**
 * The depths the earlier rule gave: even-odd enclosure, and two rings on the
 * same ground each counted as nested in the other. Kept only to recognise a
 * value stored by that rule (earlierAreas).
 */
function earlierRingDepths(ringen, straight) {
  if (ringen.length <= 1) return ringen.map(() => 0);
  const marges = straight.map(randMarge);
  return ringen.map((_, i) => {
    let diepte = 0;
    for (let j = 0; j < ringen.length; j++) {
      if (j === i) continue;
      const buiten = straight[j], binnen = straight[i];
      let omsluit = true;
      for (const q of binnen) {
        if (!puntInRing(buiten, q.x, q.y, marges[j])) { omsluit = false; break; }
      }
      if (omsluit) diepte++;
    }
    return diepte;
  });
}

/**
 * Deelt de ringen in: `true` = deel (telt op), `false` = gat (trekt af).
 * Nestdiepte = het aantal andere ringen dat deze ring omsluit; even diep is
 * een deel, oneven diep een gat.
 */
export function ringenIndelen(ringen) {
  return ringDepths(ringen).map((diepte) => diepte % 2 === 0);
}

/**
 * The filled region of an area (area-region.js netRegion) from its drawn
 * rings: `area` in page units squared, `changed` and `reason` when it is not
 * the plain sum of the rings, `polygons` for that case, `exact: false` when
 * the area is only the ring sum (see netRegion), `invalid` for an outline
 * with an infinite coordinate.
 * `live: true` is for a preview while the pointer moves: a smaller work
 * budget, so a heavy outline answers with the ring sum at once.
 */
export function vlakRegion(points, holes, { live = false } = {}) {
  const ringen = vlakRingen(points, holes);
  if (ringen.length === 0) return { area: 0, sum: 0, exact: true, changed: false, reason: null, polygons: null, tolerance: 0 };
  // The hit test and the painter ask again for the same outline on every
  // pointer move and redraw: keep the last answer per outline, checked
  // against every coordinate so an edit in place is never served stale.
  const key = ringSignature(ringen);
  // The same outline whether it is asked for through the document's store
  // or as the plain object under it.
  const holder = points && typeof points === 'object' ? unwrap(points) : null;
  let kept = holder ? regionCache.get(holder) : null;
  if (!kept || kept.key !== key) {
    kept = { key, live: null, commit: null };
    if (holder) regionCache.set(holder, kept);
  }
  if (kept.commit) return kept.commit;
  if (live && kept.live) return kept.live;
  const straight = ringen.map(usable);
  const region = netRegion(straight, ringDepths(ringen, straight),
    { budget: live ? LIVE_WORK_BUDGET : COMMIT_WORK_BUDGET });
  if (live && region.overBudget) kept.live = region;
  else kept.commit = region;
  return region;
}

const regionCache = new WeakMap();

/**
 * The region the number of a measured area is taken over. The one place the
 * live value (measurement.js calculateArea), the stored value and the scale
 * found back from a stored value (pdf/saver/ext-natief.js schaalVanMeting)
 * read the area from, so the three cannot drift apart.
 */
export function measuredRegion(points, holes, options) {
  return vlakRegion(points, holes, options);
}

/**
 * A short fingerprint of every number of an outline (coordinates, arcs and
 * bulges, ring by ring): ties a total measured elsewhere to the outline it
 * was measured over. Null for an outline with no ring.
 */
export function outlineKey(points, holes) {
  const ringen = vlakRingen(points, holes);
  if (ringen.length === 0) return null;
  const text = ringSignature(ringen);
  // Two 32-bit FNV-1a sums with different offsets: 64 bits.
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * The desktop engine's page-unit total of a markup (`enginePixels`), while
 * it is the total of the outline the markup has now (`engineOutline` is that
 * outline's outlineKey). Null otherwise: no total, or the outline was
 * changed by any route since (a move, a scale, a vertex, an undo).
 */
export function engineTotal(ann) {
  if (!ann || typeof ann.enginePixels !== 'number' || !Number.isFinite(ann.enginePixels)) return null;
  if (typeof ann.engineOutline !== 'string' || ann.engineOutline !== outlineKey(ann.points, ann.holes)) return null;
  return ann.enginePixels;
}

/**
 * The region a measured area's number is taken over (measuredRegion), with
 * the desktop engine's total where the built-in routine could not measure
 * the outline exactly and the engine did (engineTotal). The live value, the
 * stored value and the scale found back from a stored value all read this.
 */
export function measuredRegionOf(ann, options) {
  const region = measuredRegion(ann?.points, ann?.holes, options);
  if (region.exact || region.invalid) return region;
  const engine = engineTotal(ann);
  return engine === null ? region : { ...region, area: engine, exact: true, engine: true };
}

/**
 * The rounding slack of an outline note (area-rule.js) that may widen the
 * comparison of a stored value with the area of its outline, page units
 * squared. The slack was derived for rings whose area is their plain sum
 * (pdf/saver/area-arcs.js roundingSlack: d * P1 + n * d^2, with d how far
 * each coordinate may have been moved by the rounding and P1 the rings'
 * perimeter measured as |dx| + |dy|), so d is at most slack / P1. Where the
 * rings come within the reach of that rounding of each other or of
 * themselves (2 * sqrt(2) * d: two points each moved by up to d on both
 * axes), the rings before rounding may have touched or crossed, their area
 * was then not that sum, and the slack says nothing: 0.
 */
export function outlineSlack(points, holes, slack) {
  if (!(Number.isFinite(slack) && slack > 0)) return 0;
  const straight = vlakRingen(points, holes).map(usable);
  let p1 = 0;
  for (const ring of straight) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      p1 += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    }
  }
  if (!(p1 > 0)) return 0;
  return ringsMeetWithin(straight, 2 * Math.SQRT2 * (slack / p1)) ? 0 : slack;
}

/**
 * The filled region of an area as a polygon-clipping multipolygon (the
 * region its number is measured over: vlakRegion), with its vertex count;
 * null when it cannot be resolved exactly within `budget`.
 */
export function vlakPolygons(points, holes, budget) {
  const ringen = vlakRingen(points, holes);
  if (ringen.length === 0) return null;
  const straight = ringen.map(usable);
  const polygons = regionMultiPolygon(straight, ringDepths(ringen, straight), budget);
  if (!polygons) return null;
  return { polygons, vertices: straight.reduce((n, r) => n + r.length, 0), rings: straight };
}

/**
 * Why the region of rings in contact is not the sum of the rings, as a
 * value-change reason: 'self-crossing', 'overlap-union', or both joined by
 * '+' ('overlap-union' when no contact is found within the count limit).
 */
export function contactReason(points, holes) {
  const straight = vlakRingen(points, holes).map(usable);
  const contacts = ringContacts(straight, 200000);
  const reasons = [];
  if (contacts.self) reasons.push(REASON_SELF_CROSSING);
  if (contacts.between) reasons.push(REASON_OVERLAP_UNION);
  return reasons.join('+') || REASON_OVERLAP_UNION;
}

function ringSignature(ringen) {
  const parts = [];
  for (const ring of ringen) {
    parts.push(ring.length);
    for (const p of ring) {
      parts.push(p.x, p.y);
      if (p.arc) parts.push('a', typeof p.bulge === 'number' ? p.bulge : '');
    }
  }
  return parts.join(',');
}

/**
 * What the earlier rules gave for these rings, to recognise a stored value:
 * `sum` (parts added, cut-outs subtracted, ring by ring, with the earlier
 * ring roles) and, where an island lies inside a cut-out, `flat` (all parts
 * united, then all cut-outs taken out: the island is lost). `rolesChanged`
 * says the earlier rule read a ring as a part that is a cut-out today or
 * the other way round. `tolerance` is the arithmetic bound.
 */
export function earlierAreas(points, holes) {
  const ringen = vlakRingen(points, holes);
  const straight = ringen.map(usable);
  const depths = earlierRingDepths(ringen, straight);
  const today = ringDepths(ringen, straight);
  const sum = ringSumArea(straight, depths);
  const out = {
    sum,
    flat: null,
    flatReason: REASON_NESTED_ISLAND,
    rolesChanged: depths.some((d, i) => d % 2 !== today[i] % 2),
    rolesReason: REASON_RING_ROLES,
    tolerance: areaTolerance(straight.filter((r) => r.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))), sum),
  };
  if (depths.some((d) => d >= 2)) out.flat = flatUnionArea(straight, depths);
  return out;
}

/**
 * Een ring in omgekeerde volgorde. Een boogsegment hoort bij het punt waar het
 * eindigt, dus de boogvlag schuift één plek op en de doorbuiging keert om —
 * zo beschrijft de omgekeerde ring exact dezelfde vorm.
 */
export function ringOmkeren(ring) {
  const n = ring.length;
  const om = [];
  for (let j = 0; j < n; j++) om.push(ring[(n - j) % n]);
  return om.map((p, j) => {
    const bron = om[(j - 1 + n) % n];
    const uit = { x: p.x, y: p.y };
    if (bron && bron.arc) {
      uit.arc = true;
      uit.bulge = -(typeof bron.bulge === 'number' ? bron.bulge : 0.3);
    }
    return uit;
  });
}

/**
 * De ringen van een vlak, gericht voor een niet-nul-vulling: alle delen draaien
 * dezelfde kant op, alle gaten de andere. Levert [{ points, additief }].
 * Zonder extra ringen komt de buitenring ongewijzigd terug.
 */
export function ringenRichten(points, holes, options) {
  const ringen = vlakRingen(points, holes);
  if (ringen.length === 0) return [];
  // Rings in contact whose region is not their plain sum: fill the region
  // itself, so the paint is exactly what is measured. Shells run one way
  // and their holes the other, as the non-zero fill needs.
  // `options.live` (the canvas, on every frame): a heavy outline that has
  // not been measured yet is painted as its drawn rings (vlakRegion).
  const region = vlakRegion(points, holes, options);
  if (region.changed) {
    return region.polygons.flatMap((polygon) => polygon.map((ring, index) => ({
      points: ring.slice(0, -1).map(([x, y]) => ({ x, y })),
      additief: index === 0,
    })));
  }
  if (ringen.length <= 1) return ringen.map(r => ({ points: r, additief: true }));
  const additief = ringenIndelen(ringen);
  // De buitenring bepaalt welke kant "op" is; de rest volgt.
  const heen = Math.sign(ringOppervlak(ringen[0])) || 1;
  return ringen.map((ring, i) => {
    const wil = additief[i] ? heen : -heen;
    const teken = Math.sign(ringOppervlak(ring));
    return {
      points: (teken === 0 || teken === wil) ? ring : ringOmkeren(ring),
      additief: additief[i],
    };
  });
}

/**
 * Net area in page units squared: the size of the filled region. Overlapping
 * parts count once, a ring that crosses itself counts all its lobes, an
 * island inside a cut-out counts. Never negative.
 */
export function nettoVlakOppervlak(points, holes, options) {
  return vlakRegion(points, holes, options).area;
}

/**
 * Ligt (x,y) in de vulling van het vlak? Telt precies zoals de vulling
 * geschilderd wordt: elk omsluitend deel +1, elk omsluitend gat -1, of de
 * berekende regio wanneer ringen elkaar raken of kruisen.
 */
export function puntInVlak(x, y, points, holes, options) {
  const ringen = vlakRingen(points, holes);
  if (ringen.length === 0) return false;
  const region = vlakRegion(points, holes, options);
  if (region.changed) return pointInPolygons(region.polygons, x, y);
  const additief = ringenIndelen(ringen);
  let wikkel = 0;
  for (let i = 0; i < ringen.length; i++) {
    if (puntInRing(recht(ringen[i]), x, y, 0)) wikkel += additief[i] ? 1 : -1;
  }
  return wikkel > 0;
}

/** Omhullende over álle ringen (dus ook de delen buiten de buitenring). */
export function vlakOmhullende(points, holes) {
  const ringen = vlakRingen(points, holes);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const ring of ringen) {
    for (const p of recht(ring)) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}
