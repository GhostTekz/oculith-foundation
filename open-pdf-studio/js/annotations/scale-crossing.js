// A measurement whose points lie under different scales.
//
// A scale region (a named viewport), an app viewport or a viewport from the
// PDF gives the part of the page it covers its own scale; the rest of the
// page has the page scale. The scale of a measurement used to be the one at
// a single point (a distance's midpoint, the centroid of an area or a
// polyline), so a length running from a 1:20 detail into the 1:100 plan was
// shown as one confident value. Here every vertex is looked up, with that
// reference point: when they do not all have the same physical scale the
// measurement is ambiguous, and it stays so until the user picks the scale
// that applies (stored on the markup as `measureScaleChoice`).
//
// No app state: the caller passes `scaleAt(x, y)` (getMeasureScale for the
// markup's page), so node tests the rule with synthetic geometry.

import { formatRatio, ratioFromPixelsPerUnit } from './scale-entry.js';

// Real units per metre, to compare scales kept in different units: 1:100
// in mm and 1:100 in m are the same drawing scale.
const UNITS_PER_METRE = Object.freeze({ mm: 1000, cm: 100, m: 1, in: 1 / 0.0254, ft: 1 / 0.3048 });

// Two scales within this relative difference are the same scale (the same
// ratio typed in two units, or read back from a PDF number format).
export const SAME_SCALE_TOLERANCE = 1e-9;

/** The measurement types whose scale is read from all their points. */
export const CROSSING_TYPES = Object.freeze(['measureDistance', 'measureArea', 'measurePerimeter']);

/**
 * PDF points per metre of a scale, or null for an uncalibrated one (page
 * points, an unknown unit).
 * @param {{pixelsPerUnit?:number, unit?:string, calibrated?:boolean}|null|undefined} scale
 */
export function pointsPerMetre(scale) {
  if (!scale || scale.calibrated === false) return null;
  const perMetre = UNITS_PER_METRE[scale.unit];
  const ppu = Number(scale.pixelsPerUnit);
  if (!perMetre || !(ppu > 0) || !Number.isFinite(ppu)) return null;
  return ppu * perMetre;
}

/** Whether two scales measure the same length the same (both uncalibrated counts as the same). */
export function sameScale(a, b) {
  const pa = pointsPerMetre(a);
  const pb = pointsPerMetre(b);
  if (pa == null || pb == null) return pa == null && pb == null;
  return Math.abs(pa - pb) <= SAME_SCALE_TOLERANCE * Math.max(pa, pb);
}

/**
 * Where a scale comes from, as a stable id for the markup's choice:
 * 'region:<id>' for a scale region, else the lookup's method ('page',
 * 'viewport', 'pdfViewport', 'scaleBar', 'document'), 'none' without a scale.
 */
export function scaleSourceId(scale) {
  if (!scale || scale.calibrated === false) return 'none';
  if (scale.regionId != null) return `region:${scale.regionId}`;
  return String(scale.method || 'page');
}

/** "1:100" for a calibrated scale, '' otherwise. */
export function scaleRatioText(scale) {
  if (pointsPerMetre(scale) == null) return '';
  return formatRatio(ratioFromPixelsPerUnit(scale.pixelsPerUnit, scale.unit));
}

/**
 * The words for one scale in a warning or a choice: "Detail 3 (1:20)",
 * "Page scale (1:100)", "No scale set".
 * @param {object} scale
 * @param {(key:string, fallback:string, vars?:object) => string} [t]
 */
export function scaleOptionLabel(scale, t = (_k, fallback, vars = {}) => fallback.replace(/\{\{(\w+)\}\}/gu, (_m, k) => String(vars[k] ?? ''))) {
  if (pointsPerMetre(scale) == null) return t('scaleCrossing.none', 'No scale set');
  const ratio = scaleRatioText(scale) || `${Number(scale.pixelsPerUnit.toPrecision(4))} pt/${scale.unit}`;
  if (scale.regionId != null) {
    const name = typeof scale.regionLabel === 'string' && scale.regionLabel.trim() ? scale.regionLabel.trim() : '';
    return name ? t('scaleCrossing.namedRegion', '{{name}} ({{ratio}})', { name, ratio })
      : t('scaleCrossing.region', 'Scale region ({{ratio}})', { ratio });
  }
  if (scale.method === 'viewport' || scale.method === 'pdfViewport') {
    return t('scaleCrossing.viewport', 'Viewport ({{ratio}})', { ratio });
  }
  return t('scaleCrossing.page', 'Page scale ({{ratio}})', { ratio });
}

/**
 * The points a measurement's scale is read from: its vertices (the outline
 * and every ring of an area) and its reference point (the midpoint or the
 * centroid the single-point lookup used), all on its own page.
 * @param {object} ann
 * @returns {{page:number, points:Array<{x:number,y:number}>, reference:{x:number,y:number}|null}}
 */
export function measurementSamplePoints(ann) {
  const page = ann?.page || 1;
  const ok = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  if (ann?.type === 'measureDistance') {
    const a = { x: ann.startX, y: ann.startY };
    const b = { x: ann.endX, y: ann.endY };
    if (!ok(a) || !ok(b)) return { page, points: [], reference: null };
    return { page, points: [a, b], reference: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }
  if ((ann?.type === 'measureArea' || ann?.type === 'measurePerimeter') && Array.isArray(ann.points)) {
    const outline = ann.points.filter(ok);
    const rings = ann.type === 'measureArea' && Array.isArray(ann.holes)
      ? ann.holes.flatMap((ring) => (Array.isArray(ring) ? ring.filter(ok) : [])) : [];
    return { page, points: [...outline, ...rings], reference: centroidOf(outline) };
  }
  return { page, points: [], reference: null };
}

/** The mean of the points (the reference point of an area or a polyline), or null. */
export function centroidOf(points) {
  if (!Array.isArray(points) || !points.length) return null;
  let sx = 0, sy = 0;
  for (const p of points) { sx += p.x; sy += p.y; }
  return { x: sx / points.length, y: sy / points.length };
}

/**
 * The different scales under `points`, in the order first met: one entry
 * per physical scale, with its source id, the scale and how many points
 * have it.
 * @param {Array<{x:number,y:number}>} points
 * @param {(x:number, y:number) => object} scaleAt
 */
export function distinctScales(points, scaleAt) {
  const found = [];
  for (const p of points) {
    const scale = scaleAt(p.x, p.y);
    const same = found.find((f) => sameScale(f.scale, scale));
    if (same) { same.count += 1; continue; }
    found.push({ id: scaleSourceId(scale), scale, count: 1 });
  }
  return found;
}

/**
 * Whether a stored choice names one of `options`: the same source (a scale
 * region by its id; another source by its kind and the same scale).
 * @param {{source?:string, ppm?:number}|null|undefined} choice
 * @param {Array<{id:string, scale:object}>} options
 */
export function chosenOption(choice, options) {
  if (!choice || typeof choice.source !== 'string') return null;
  return options.find((o) => {
    if (o.id !== choice.source) return false;
    if (o.id.startsWith('region:') || o.id === 'none') return true;
    const ppm = pointsPerMetre(o.scale);
    return ppm != null && Number.isFinite(choice.ppm)
      && Math.abs(ppm - choice.ppm) <= SAME_SCALE_TOLERANCE * Math.max(ppm, choice.ppm);
  }) || null;
}

/** The choice to store on a markup for an option of `crossingScale`. */
export function choiceFor(option) {
  if (!option) return null;
  const ppm = pointsPerMetre(option.scale);
  return { source: option.id, ...(ppm != null ? { ppm } : {}) };
}

/**
 * The scale of a measurement from all its points.
 * - every point (and the reference) under one scale: that scale;
 * - points under different scales and a valid choice: the chosen one,
 *   `crossing` true and `ambiguous` false;
 * - points under different scales and no valid choice: the scale at the
 *   reference point (as before), `ambiguous` true.
 * @param {{points:Array<{x:number,y:number}>, reference?:{x:number,y:number}|null,
 *   scaleAt:(x:number,y:number)=>object, choice?:object|null}} args
 * @returns {{scale:object, crossing:boolean, ambiguous:boolean, options:Array<{id:string, scale:object, count:number}>, chosen:object|null}}
 */
export function crossingScale({ points, reference = null, scaleAt, choice = null }) {
  const at = reference || points[0];
  const referenceScale = at ? scaleAt(at.x, at.y) : scaleAt(NaN, NaN);
  const samples = reference ? [reference, ...points] : points;
  const options = distinctScales(samples, scaleAt);
  if (options.length <= 1) {
    return { scale: referenceScale, crossing: false, ambiguous: false, options, chosen: null };
  }
  const chosen = chosenOption(choice, options);
  if (chosen) return { scale: chosen.scale, crossing: true, ambiguous: false, options, chosen };
  return { scale: referenceScale, crossing: true, ambiguous: true, options, chosen: null };
}

// The marker after an ambiguous value in its label, the Markups list and Properties.
export { AMBIGUOUS_MARK, markAmbiguous, hasAmbiguousMark, stripAmbiguousMark } from './ambiguous-mark.js';

/**
 * The scale column of an export for a crossing measurement: "ambiguous:
 * Detail 3 (1:20) / Page scale (1:100)" until a scale is chosen, then
 * "chosen: Detail 3 (1:20)"; '' when its points share one scale.
 * @param {ReturnType<typeof crossingScale>|null} resolved
 */
export function scaleNoteText(resolved) {
  if (!resolved?.crossing) return '';
  if (!resolved.ambiguous) return `chosen: ${scaleOptionLabel(resolved.scale)}`;
  return `ambiguous: ${resolved.options.map((o) => scaleOptionLabel(o.scale)).join(' / ')}`;
}

/**
 * The warning for a measurement whose points lie under different scales,
 * naming them: "Its points lie under 2 scales: Detail 3 (1:20) and Page
 * scale (1:100). The value uses Detail 3 (1:20) until you pick the scale
 * that applies." Empty when the measurement does not cross scales.
 * `filed`: the value shown is the one its file holds, by another rule than
 * today's (measurement.js showsFiledValue): the sentence then says that
 * instead of naming a scale the value does not use.
 * @param {ReturnType<typeof crossingScale>|null} resolved
 * @param {(key:string, fallback:string, vars?:object) => string} [t]
 * @param {{filed?:boolean}} [about]
 */
export function crossingWarning(resolved, t, { filed = false } = {}) {
  if (!resolved?.crossing) return '';
  const tr = t || ((_k, fallback, vars = {}) => fallback.replace(/\{\{(\w+)\}\}/gu, (_m, k) => String(vars[k] ?? '')));
  const names = resolved.options.map((o) => scaleOptionLabel(o.scale, tr));
  const list = names.length === 2 ? tr('scaleCrossing.pair', '{{a}} and {{b}}', { a: names[0], b: names[1] })
    : names.join(', ');
  const used = scaleOptionLabel(resolved.scale, tr);
  if (resolved.ambiguous && filed) {
    return tr('scaleCrossing.filed', 'Its points lie under {{count}} scales: {{list}}. The value is the one stored in the file; it is recalculated when you pick the scale that applies.',
      { count: names.length, list });
  }
  return resolved.ambiguous
    ? tr('scaleCrossing.ambiguous', 'Its points lie under {{count}} scales: {{list}}. The value uses {{used}} until you pick the scale that applies.',
      { count: names.length, list, used })
    : tr('scaleCrossing.chosen', 'Its points lie under {{count}} scales: {{list}}. The value uses {{used}}, as chosen.',
      { count: names.length, list, used });
}
