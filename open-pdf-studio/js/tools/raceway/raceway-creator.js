// Creates conduit / cable tray runs (annotations/raceway.js) as measurePerimeter
// annotations with measureKind 'raceway', through the same creator as the
// Perimeter tool, so they calibrate via getMeasureScale, appear in the
// Measurements panel, Markups List and Quantities, and save/reopen as
// /PolyLine measurements (raceway data in /OPS_MeasureExtra).

import { state, getActiveDocument } from '../../core/state.js';
import { createMeasurePerimeterAnnotation } from '../annotation-creators.js';
import { refreshMeasureExtras } from '../../annotations/measurement.js';
import { normalizeRaceway, racewayLabel } from '../../annotations/raceway.js';
import { pipeService, ductService } from '../../annotations/runs/services.js';

/**
 * Default colours per kind: conduit blue, tray green, wireway violet
 * (preferences racewayConduitColor, racewayTrayColor, racewayWirewayColor).
 */
export const RACEWAY_COLORS = Object.freeze({ conduit: '#1c7ed6', tray: '#2b8a3e', wireway: '#7048e8' });

/** Colour of a new run of this kind (`rw` may give a service colour, see runColor). */
export function racewayColor(kind, prefs = state.preferences || {}) {
  const key = RACEWAY_COLORS[kind] ? kind : 'conduit';
  const v = prefs[`raceway${key[0].toUpperCase()}${key.slice(1)}Color`];
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : RACEWAY_COLORS[key];
}

/** Colour of a new run: a pipe takes its service's colour, the others their kind's. */
export function runColor(rw, prefs = state.preferences || {}) {
  if (rw?.kind === 'pipe') return pipeService(rw.service).color;
  if (rw?.kind === 'duct') return ductService(rw.service).color;
  return racewayColor(rw?.kind, prefs);
}

/** A run through `points` (annotation space) on `page`. */
export function createRacewayAnnotation(points, raceway, page = getActiveDocument()?.currentPage || 1) {
  const rw = normalizeRaceway(raceway);
  const ann = createMeasurePerimeterAnnotation(points.map((p) => ({ x: p.x, y: p.y })));
  if (!ann) return null;
  const color = runColor(rw);
  Object.assign(ann, {
    page,
    measureKind: 'raceway',
    raceway: rw,
    color, strokeColor: color,
    lineWidth: rw.kind === 'conduit' ? 1 : 0.75,
    borderStyle: 'solid',
    startHead: 'none', endHead: 'none',
    // The size label as subject: the legend, Markups List and Quantities
    // group runs by it ('3/4" EMT', '24" Ladder tray, 4" rail').
    subject: racewayLabel(rw),
  });
  refreshMeasureExtras(ann);
  return ann;
}
