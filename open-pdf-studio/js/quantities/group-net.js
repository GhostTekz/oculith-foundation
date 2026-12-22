// Schedule totals of area takeoffs that overlap.
//
// THE RULE: a total is the sum of its rows, in every build. Each row is the
// area of its own takeoff, so a total can be checked by adding up the rows,
// and takeoffs of different kinds overlap on purpose (a floor finish and
// the room it lies in). A build that linked the desktop geometry engine
// used to unite same-page shapes in the totals; it no longer does, so
// every build gives the same total.
//
// What is said instead: when two area takeoffs of the same kind (the same
// label, within one subtotal group) on the same page and at the same scale
// overlap by more than rounding, the schedule names both rows (by their
// number in the schedule) and the area they share (`overlaps`, schedule-templates.js
// overlapNote). Nothing about any value or total changes. The shared area
// comes from the editor's own polygon boolean (area-region.js), within a
// work budget; an outline too heavy for it, or one the boolean gives up
// on, is named as a possible overlap with no area (`approximate`).

import { state } from '../core/state.js';
import { buildSchedule } from './engine.js';
import { normaliseerMeting, typeName } from './categories.js';
import { shapeRings } from '../annotations/geos-area.js';
import { getMeasureScale } from '../annotations/measurement.js';
import { outlineKey, vlakPolygons } from '../annotations/vlak-ringen.js';
import { areaTolerance, sharedArea, COMMIT_WORK_BUDGET } from '../annotations/area-region.js';
import { veelhoekGrondvorm } from '../pdf/saver/veelhoek-grondvorm.js';

const RING_TYPES = new Set(['measureArea', 'filledArea', 'polygon', 'cloudPolyline', 'box']);
// Pairs looked at per schedule at most (after the box test): a schedule of
// a few hundred rows on one sheet stays quick.
const MAX_PAIRS = 4000;
// The note gives the shared area to two decimals of the column's unit.
const SHOWN_STEP = 0.01;

// While a shape is dragged, drawn or resized, no new outline is compared:
// only what was measured before is named, and the release measures again.
function pointerIsLive() {
  return !!(state.isDragging || state.isDrawing || state.isResizing);
}

const regionCache = new Map();
const pairCache = new Map();

export function clearGroupNetCache() {
  regionCache.clear();
  pairCache.clear();
}

/** Nothing is waited for any more: the totals are the row sums at once. */
export function settleGroupNet() {
  return Promise.resolve();
}

function scaleOf(el) {
  if (el.type === 'measureArea') {
    const points = el.points || [];
    if (points.length === 0) return null;
    const cx = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const cy = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    const scale = getMeasureScale(el.page, cx, cy);
    if (!(scale?.pixelsPerUnit > 0) || !scale.unit) return null;
    return { ppu: scale.pixelsPerUnit, unit: scale.unit };
  }
  if (el.__pxPerUnit == null) return { ppu: 1, unit: 'pt' };
  if (!(el.__pxPerUnit > 0) || !el.__unit) return null;
  return { ppu: el.__pxPerUnit, unit: el.__unit };
}

function boxRing(el) {
  const { x, y, width, height } = el;
  if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  const x0 = Math.min(x, x + width), y0 = Math.min(y, y + height);
  const x1 = Math.max(x, x + width), y1 = Math.max(y, y + height);
  if (x1 === x0 || y1 === y0) return null;
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

// The outline a row's area is measured over: points and holes.
function outlineOf(el) {
  if (el.type === 'box') {
    const ring = boxRing(el);
    return ring ? { points: ring, holes: undefined } : null;
  }
  if (Array.isArray(el.points) && el.points.length >= 3) return { points: el.points, holes: el.holes };
  if (el.type === 'polygon' && shapeRings(el)) {
    const ring = veelhoekGrondvorm(el);
    return ring.length >= 3 ? { points: ring, holes: undefined } : null;
  }
  return null;
}

// The row's region, its box and vertices; `heavy` when it could not be resolved.
function regionOf(el, live) {
  const outline = outlineOf(el);
  if (!outline) return null;
  const key = `${el.type}:${outlineKey(outline.points, outline.holes)}`;
  let kept = regionCache.get(key);
  if (!kept) {
    if (live) return null;
    const resolved = vlakPolygons(outline.points, outline.holes, COMMIT_WORK_BUDGET);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of [outline.points, ...(Array.isArray(outline.holes) ? outline.holes : [])]) {
      if (!Array.isArray(ring)) continue;
      for (const p of ring) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      }
    }
    kept = { key, box: { minX, minY, maxX, maxY }, polygons: resolved?.polygons || null,
      rings: resolved?.rings || null, vertices: resolved?.vertices || 0 };
    if (regionCache.size > 2000) regionCache.clear();
    regionCache.set(key, kept);
  }
  return kept;
}

const boxesMeet = (a, b) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

function rowName(row) {
  const el = row.el || {};
  return String(el.label || el.measureName || el.subject || typeName(el.type) || '').trim();
}

// The area two rows share in page units squared, null when it could not be
// measured, 0 when it is no more than rounding.
function shared(a, b, live) {
  if (!a.polygons || !b.polygons) return null;
  if (a.vertices + b.vertices > COMMIT_WORK_BUDGET) return null;
  const key = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
  if (pairCache.has(key)) return pairCache.get(key);
  if (live) return undefined;
  let area = sharedArea(a.polygons, b.polygons);
  if (area !== null) {
    const bound = areaTolerance([...a.rings, ...b.rings], area);
    if (area <= bound) area = 0;
  }
  if (pairCache.size > 20000) pairCache.clear();
  pairCache.set(key, area);
  return area;
}

/**
 * The overlapping pairs of a schedule: rows of one label, one group, one
 * page and one scale whose areas share more than rounding. [{ group, page,
 * label, rows: [i, j], area, unit, approximate }]: `rows` the rows' numbers
 * in the schedule (from 1, in order through the groups), `area` in the
 * column's unit (null with `approximate` when it could not be measured).
 */
export function scheduleOverlaps(result) {
  const overlaps = [];
  let looked = 0;
  let number = 0;
  const live = pointerIsLive();
  for (const group of result?.groups || []) {
    const byPage = new Map();
    for (const row of group.rows || []) {
      number += 1;
      const el = row.el;
      if (!el || el.extMeasure || !RING_TYPES.has(el.type)) continue;
      if (!(typeof row.vals?.area === 'number' && Number.isFinite(row.vals.area))) continue;
      const scale = scaleOf(el);
      const region = scale && regionOf(el, live);
      if (!region || !Number.isFinite(region.box.minX)) continue;
      const page = el.page || 1;
      const label = rowName(row);
      const key = `${page}\u0000${label}`;
      const list = byPage.get(key) || [];
      list.push({ row, number, page, label, scale, region });
      byPage.set(key, list);
    }
    for (const list of byPage.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const p = list[i], q = list[j];
          if (p.scale.ppu !== q.scale.ppu || p.scale.unit !== q.scale.unit) continue;
          if (!boxesMeet(p.region.box, q.region.box)) continue;
          if (++looked > MAX_PAIRS) return overlaps;
          const pixels = shared(p.region, q.region, live);
          if (pixels === 0 || pixels === undefined) continue;
          const measured = pixels === null ? null : normaliseerMeting(pixels / (p.scale.ppu * p.scale.ppu), `${p.scale.unit}²`);
          // Less than the note shows (two decimals) is a seam, not a floor drawn twice.
          if (measured && measured.value < SHOWN_STEP / 2) continue;
          overlaps.push({
            group: group.key ?? null, page: p.page, label: p.label, rows: [p.number, q.number],
            area: measured ? measured.value : null,
            unit: measured ? measured.unit : '',
            ...(measured ? {} : { approximate: true }),
          });
        }
      }
    }
  }
  return overlaps;
}

/**
 * Build a schedule: totals are the sums of the rows; `overlaps` names the
 * rows of one group that overlap (absent when none). `invoke` is accepted
 * for the callers that pass one and is not used: no engine changes a total.
 */
export function scheduleWithGroupNet(elements, cfg, _invoke) {
  const result = buildSchedule(elements, cfg || {});
  const overlaps = scheduleOverlaps(result);
  return overlaps.length ? { ...result, overlaps } : result;
}

/** The same schedule (kept for callers that awaited the engine's union). */
export async function refineScheduleGroupNet(elements, cfg, invoke) {
  return scheduleWithGroupNet(elements, cfg, invoke);
}
