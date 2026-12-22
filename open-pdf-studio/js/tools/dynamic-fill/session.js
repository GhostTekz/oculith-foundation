// Dynamic Fill session: the fills and temporary boundary lines of the active
// tool, its options, and Apply / Clear. The canvas tool
// (tools/dynamic-fill-tool.js), the options bar (DynamicFillBar.jsx) and the
// overlay pass in rendering.js all read this one module.
//
// Fills live on one page at a time. Boundary lines only steer the fill; they
// never reach the PDF and are cleared after Apply.

import { isThousandsGroup } from '../../core/typed-decimal.js';
import { entryDecimalMark } from '../../core/typed-number.js';
import { createSignal } from 'solid-js';
import { state, getActiveDocument } from '../../core/state.js';
import {
  regionContains, polylineSegments, DYNAMIC_FILL_OUTPUTS, boundarySegments as weightedSegments,
  findFillRegion, regionArea,
} from './fill-region.js';
import * as engine from './fill-engine.js';
import { exactClosedFace } from './fill-exact.js';
import { PackedBoundarySegments, isPackedSegments, withExtraSegments } from './packed-segments.js';

export const DYNAMIC_FILL_MODES = Object.freeze(['fill', 'boundary']);
export const MAX_GAP = 200;
export const MAX_MIN_WEIGHT = 10;
export const DEFAULT_FILL_COLOR = '#0096ff';
export const DEFAULT_BOUNDARY_COLOR = '#e8590c';

const HEX = /^#[0-9a-f]{6}$/i;
const clampWeight = (v) => Math.max(0, Math.min(MAX_MIN_WEIGHT, Number(v) || 0));

/**
 * A typed setting (the gap, the minimum line weight): the number, or `kept`
 * when the text is none. An emptied field stored 0 before, and the setting
 * the user had was gone.
 */
export function typedSetting(value, kept) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : kept;
  const s = String(value ?? '').trim();
  // 1,000 where the decimal mark is a point is no number here either.
  const mark = entryDecimalMark();
  if (mark !== 'either' && isThousandsGroup(s, mark)) return kept;
  const point = s.replace(',', '.');
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(point) ? Number(point) : kept;
}
const colour = (v, fallback) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : fallback);

const prefs = () => state.preferences || {};

/** Known outputs in display order; empty or unknown → ['area']. */
export function normaliseOutputs(list) {
  const set = new Set(Array.isArray(list) ? list : [list]);
  const out = DYNAMIC_FILL_OUTPUTS.filter((id) => set.has(id));
  return out.length ? out : ['area'];
}

function initialOptions() {
  const p = prefs();
  const outputs = normaliseOutputs(p.dynamicFillOutputs ?? p.dynamicFillOutput);
  const gap = Number(p.dynamicFillGap);
  return {
    outputs, gap: gap >= 0 && gap <= MAX_GAP ? gap : 0, mode: 'fill',
    // the external editor Dynamic Fill Settings: preview colours, and hiding the markups
    // while the tool is active (view only; printing and saving keep them).
    fillColor: colour(p.dynamicFillColor, DEFAULT_FILL_COLOR),
    boundaryColor: colour(p.dynamicFillBoundaryColor, DEFAULT_BOUNDARY_COLOR),
    hideMarkups: p.dynamicFillHideMarkups === true,
    // the external editor Edge Sensitivity: stroked lines thinner than this (pt) are not
    // boundaries. 0 = every painted line counts.
    minWeight: clampWeight(p.dynamicFillMinWeight),
    // Name for Space output (the external editor asks it in the Create menu); '' = the
    // translated default. Not remembered: each takeoff names its own rooms.
    spaceName: '',
  };
}

const [options, setOptionsSignal] = createSignal(initialOptions());
// fills/boundaries counts, the last message key and busy flag for the bar.
const [status, setStatus] = createSignal({ fills: 0, boundaries: 0, drafting: false, message: '', messageParams: null, busy: false });
export { options, status };

const session = {
  page: null,
  docId: null,
  regions: [],      // fill-region.js results
  boundaries: [],   // finished boundary polylines [[{x,y}...]]
  draft: [],        // boundary being drawn
  hover: null,      // cursor point while drawing a boundary
};
let requestToken = 0;

function sync(message, messageParams = null) {
  setStatus((s) => ({
    ...s,
    fills: session.regions.length,
    boundaries: session.boundaries.length,
    drafting: session.draft.length > 0,
    ...(message !== undefined ? { message, messageParams } : {}),
  }));
}

function redraw() {
  import('../../annotations/rendering.js').then((m) => {
    if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous();
    else m.redrawAnnotations();
  }).catch(() => {});
}

/** Toggle one output on or off (at least one stays on). */
export function toggleOutput(id) {
  const cur = options().outputs;
  const next = cur.includes(id) ? cur.filter((o) => o !== id) : [...cur, id];
  if (next.length) setOptions({ outputs: next });
}

/**
 * Change outputs/gap/mode/settings (`output: id` is short for
 * `outputs: [id]`). Everything but the mode is remembered in preferences.
 */
export function setOptions(patch) {
  const { output, ...rest } = patch;
  const next = { ...options(), ...rest };
  next.gap = typedSetting(next.gap, options().gap);
  next.minWeight = typedSetting(next.minWeight, options().minWeight);
  if (output !== undefined) next.outputs = [output];
  next.outputs = normaliseOutputs(next.outputs);
  if (!DYNAMIC_FILL_MODES.includes(next.mode)) next.mode = 'fill';
  next.gap = Math.max(0, Math.min(MAX_GAP, Number(next.gap) || 0));
  next.fillColor = colour(next.fillColor, DEFAULT_FILL_COLOR);
  next.boundaryColor = colour(next.boundaryColor, DEFAULT_BOUNDARY_COLOR);
  next.hideMarkups = next.hideMarkups === true;
  next.minWeight = clampWeight(next.minWeight);
  next.spaceName = typeof next.spaceName === 'string' ? next.spaceName.slice(0, 80) : '';
  if (next.mode !== 'boundary') { session.draft = []; session.hover = null; }
  setOptionsSignal(next);
  const p = prefs();
  if (String(p.dynamicFillOutputs) !== String(next.outputs) || p.dynamicFillGap !== next.gap
    || p.dynamicFillColor !== next.fillColor || p.dynamicFillBoundaryColor !== next.boundaryColor
    || (p.dynamicFillHideMarkups === true) !== next.hideMarkups
    || clampWeight(p.dynamicFillMinWeight) !== next.minWeight) {
    p.dynamicFillOutputs = [...next.outputs];
    delete p.dynamicFillOutput;
    p.dynamicFillGap = next.gap;
    p.dynamicFillColor = next.fillColor;
    p.dynamicFillBoundaryColor = next.boundaryColor;
    p.dynamicFillHideMarkups = next.hideMarkups;
    p.dynamicFillMinWeight = next.minWeight;
    import('../../core/preferences.js').then((m) => m.savePreferences?.()).catch(() => {});
  }
  sync();
  redraw();
}

// A new document or page starts a clean session.
function bindTo(page) {
  const docId = getActiveDocument()?.id ?? null;
  if (session.page === page && session.docId === docId) return;
  session.page = page;
  session.docId = docId;
  session.regions = [];
  session.boundaries = [];
  session.draft = [];
  session.hover = null;
}

function boundarySegments() {
  return session.boundaries.flatMap((b) => polylineSegments(b));
}

/**
 * Fill the region under (x, y) on `page`.
 * additive false: the region replaces the fills.
 * additive true (Shift/Ctrl+click): add it, or remove the fill already under
 * the click.
 * additive 'paint' (dragging with the button held): add it; a point inside
 * an existing fill does nothing.
 * `loadEdges(page)` resolves to the page's vector segments, or the page's
 * packed snap geometry (injected for tests).
 */
export async function fillAt(page, x, y, additive, loadEdges = defaultLoadEdges) {
  bindTo(page);
  if (additive === 'paint' && session.regions.some((r) => regionContains(r, x, y))) {
    return { status: 'inside' };
  }
  if (additive === true) {
    const hit = session.regions.findIndex((r) => regionContains(r, x, y));
    if (hit >= 0) {
      session.regions.splice(hit, 1);
      sync('removed');
      redraw();
      return { status: 'removed' };
    }
  }
  const token = ++requestToken;
  setStatus((s) => ({ ...s, busy: true }));
  let edges;
  try {
    edges = await loadEdges(page);
  } finally {
    if (token === requestToken) setStatus((s) => ({ ...s, busy: false }));
  }
  if (token !== requestToken || session.page !== page) return { status: 'stale' };
  if (!edges) { sync('extractFailed'); return { status: 'extractFailed' }; }
  if (!edgeCount(edges)) { sync('noVector'); return { status: 'noVector' }; }
  const loaded = edges;
  edges = weighted(edges);
  const boundaries = boundarySegments();
  const { gap } = options();
  // In a Web Worker where available (fill-engine.js): the page stays live.
  setStatus((s) => ({ ...s, busy: true }));
  let result;
  try {
    result = await engine.fill(edges, { x, y }, { gap, boundaries }, additive === 'paint');
  } finally {
    if (token === requestToken) setStatus((s) => ({ ...s, busy: false }));
  }
  if (token !== requestToken || session.page !== page) return { status: 'stale' };
  if (additive === 'paint' && session.regions.some((r) => regionContains(r, x, y))) return { status: 'inside' };
  if (result.status !== 'ok') {
    // While painting, crossing a line or the outside is part of the stroke.
    if (additive !== 'paint') { sync(result.status); redraw(); }
    return result;
  }
  // One polygonize after a committed click. Paint stays the flood, and so does a gap.
  if (additive !== 'paint') {
    const flood = result;
    try {
      const invoke = globalThis.window?.__TAURI__?.core?.invoke;
      const lines = isPackedSegments(edges) ? withExtraSegments(edges, boundaries) : edges.concat(boundaries);
      result = await exactClosedFace(lines, { x, y }, flood, invoke);
    } catch {
      result = flood;
    }
    if (token !== requestToken || session.page !== page) return { status: 'stale' };
  }
  if (additive) session.regions.push(result);
  else session.regions = [result];
  sync('');
  redraw();
  // A click (not paint): say so when thinner lines split the region.
  if (additive !== 'paint') {
    pendingHint = splitHint(loaded, result, { x, y }, { gap, boundaries }, page, token).catch(() => {});
  }
  return result;
}

// ── What split the region ───────────────────────────────────────────────
// A fill stops at every line that bounds it: a room crossed by an egress
// path, furniture or a hatch line is filled up to that line, and its area
// is the part around the click (finding: a 1696 SF room gave 1475 ft²).
// The region shown is what the linework closes, and it stays so. But when
// the lines that stop it include thinner stroked lines than others near
// it, the fill is tried again without them, and when that gives a larger
// closed region the bar says so: which line weight, and how large the
// region is without it. The person decides (Settings ▸ Ignore lines
// thinner than, Shift+click the other part, or a boundary line).

const MAX_SPLIT_PROBES = 3;
let pendingHint = Promise.resolve();
/** For tests: the hint of the last click has been worked out. */
export const settleSplitHint = () => pendingHint;
// Grown by less than this share of the region: furniture or a symbol, not a split.
const SPLIT_GROWTH = 0.02;

/** The distinct weights of stroked-only lines near `box` that bound a fill at `min`, ascending. */
function strokeWeightsNear(loaded, box, min) {
  const weights = new Set();
  const near = (x1, y1, x2, y2) => Math.max(x1, x2) >= box.minX && Math.min(x1, x2) <= box.maxX
    && Math.max(y1, y2) >= box.minY && Math.min(y1, y2) <= box.maxY;
  const take = (pen) => {
    if (pen && pen.paint === 's' && Number.isFinite(pen.w) && pen.w > 0 && !(min > 0 && pen.w < min)) {
      weights.add(Math.round(pen.w * 1e6) / 1e6);
    }
  };
  if (isPackedGeometry(loaded)) {
    const { ec, epen, pens, edgeCount } = loaded;
    for (let i = 0; i < edgeCount; i++) {
      const o = i * 4;
      if (epen[i] >= 0 && near(ec[o], ec[o + 1], ec[o + 2], ec[o + 3])) take(pens[epen[i]]);
    }
  } else {
    for (const s of loaded) if (near(s.x1, s.y1, s.x2, s.y2)) take(s);
  }
  return [...weights].sort((a, b) => a - b);
}

// The page's lines near the region that bound a fill at `min`, as segment
// objects: only those (a window three times the region's size), so a probe
// neither sends the page to the worker again nor makes an object per edge
// of the page. A region that grows past the window is open for the probe.
function probeSegments(loaded, box, min) {
  const out = [];
  const near = (x1, y1, x2, y2) => Math.max(x1, x2) >= box.minX && Math.min(x1, x2) <= box.maxX
    && Math.max(y1, y2) >= box.minY && Math.min(y1, y2) <= box.maxY;
  const bounds = (pen) => !pen || (pen.paint !== 'n' && !(min > 0 && pen.paint === 's' && Number.isFinite(pen.w) && pen.w < min));
  if (isPackedGeometry(loaded)) {
    const { ec, epen, pens, edgeCount } = loaded;
    for (let i = 0; i < edgeCount; i++) {
      const o = i * 4;
      if (!near(ec[o], ec[o + 1], ec[o + 2], ec[o + 3])) continue;
      if (bounds(epen[i] >= 0 ? pens[epen[i]] : null)) out.push({ x1: ec[o], y1: ec[o + 1], x2: ec[o + 2], y2: ec[o + 3] });
    }
  } else {
    for (const s of loaded) if (near(s.x1, s.y1, s.x2, s.y2) && bounds(s)) out.push(s);
  }
  return out;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Without lines thinner than which weight the click fills a larger closed region; null when none. */
export async function splitProbe(loaded, region, seed, opts, min = 0) {
  if (!region?.outer?.length || !(region.area > 0)) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of region.outer) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  const pad = Math.max(1, (region.cell || 0) * 4);
  const weights = strokeWeightsNear(loaded, { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }, min);
  const reach = Math.max(maxX - minX, maxY - minY);
  const window = { minX: minX - reach, minY: minY - reach, maxX: maxX + reach, maxY: maxY + reach };
  let found = null;
  for (let k = 0; k < weights.length && k < MAX_SPLIT_PROBES; k++) {
    // Lines of this weight and thinner are left out; the next weight stays.
    const threshold = k + 1 < weights.length ? weights[k + 1] : Math.ceil((weights[k] + 0.01) * 20) / 20;
    await pause(); // the page stays live between probes
    const probe = findFillRegion(probeSegments(loaded, window, threshold), seed, opts);
    if (probe.status !== 'ok') break;
    if (regionArea(probe) > region.area * (1 + SPLIT_GROWTH)) found = { weight: threshold, region: probe };
  }
  return found;
}

async function splitHint(loaded, result, seed, opts, page, token) {
  const found = await splitProbe(loaded, result, seed, opts, options().minWeight);
  if (!found || token !== requestToken || session.page !== page || !session.regions.includes(result)) return;
  const { calculateArea, formatMeasurement } = await import('../../annotations/measurement.js');
  if (token !== requestToken || !session.regions.includes(result)) return;
  const area = formatMeasurement(calculateArea(found.region.outer, found.region.holes, page));
  const weight = String(Math.round(found.weight * 1000) / 1000);
  sync('split', { weight, area });
}

/**
 * Encircling (the external editor: a drag that closes on itself fills everything inside
 * the outline): add every closed region that lies wholly inside `loop`.
 * Regions the loop cuts through are left as they are. Returns the number of
 * regions added.
 */
export async function fillInside(page, loop, loadEdges = defaultLoadEdges) {
  bindTo(page);
  const token = ++requestToken;
  setStatus((st) => ({ ...st, busy: true }));
  try {
    const loaded = await loadEdges(page);
    if (token !== requestToken || session.page !== page) return 0;
    if (!loaded) { sync('extractFailed'); return 0; }
    if (!edgeCount(loaded)) { sync('noVector'); return 0; }
    const edges = weighted(loaded);
    const boundaries = boundarySegments();
    const { gap } = options();
    const found = await engine.inside(edges, loop, session.regions, { gap, boundaries });
    if (token !== requestToken || session.page !== page) return 0;
    // The engine skipped seeds in the fills passed in, so these are new.
    session.regions.push(...found);
    const added = found.length;
    sync(added ? '' : 'nothingInside');
    redraw();
    return added;
  } finally {
    if (token === requestToken) setStatus((st) => ({ ...st, busy: false }));
  }
}

// The page's kept snap geometry, packed (pdf-snap-geometry.js): its edges
// are read from the packed numbers (packed-segments.js), not made objects.
async function defaultLoadEdges(page) {
  const m = await import('../pdf-snap-extractor.js');
  const geometry = await m.ensurePdfVectorGeometry(page);
  if (!geometry) return null;
  return isPackedGeometry(geometry) ? geometry : geometry.edges;
}

const isPackedGeometry = (g) => !Array.isArray(g) && g?.ec instanceof Float64Array && g.epen instanceof Int32Array;

/** The number of edges a loadEdges result holds (an array or a packed geometry). */
const edgeCount = (loaded) => (isPackedGeometry(loaded) ? loaded.edgeCount : loaded.length);

// The page's boundary segments for the current line-weight setting; the
// same array (or packed list) while nothing changes, so the gap-bridge cache
// and the worker's copy hold.
let weightCache = { src: null, min: -1, out: null };
function weighted(edges) {
  const min = options().minWeight;
  if (weightCache.src !== edges || weightCache.min !== min) {
    weightCache = { src: edges, min, out: isPackedGeometry(edges) ? new PackedBoundarySegments(edges, min) : weightedSegments(edges, min) };
  }
  return weightCache.out;
}

/** Boundary mode: add a point (double-click or Enter finishes the line). */
export function addBoundaryPoint(page, x, y) {
  bindTo(page);
  const last = session.draft[session.draft.length - 1];
  if (last && Math.hypot(last.x - x, last.y - y) < 1e-6) return;
  session.draft.push({ x, y });
  sync('');
  redraw();
}

export function setBoundaryHover(page, x, y) {
  if (session.page !== page || !session.draft.length) return false;
  session.hover = { x, y };
  return true;
}

/** Finish the boundary being drawn (two points or more). */
export function finishBoundary() {
  if (session.draft.length >= 2) session.boundaries.push(session.draft);
  session.draft = [];
  session.hover = null;
  sync('');
  redraw();
}

/** Backspace: the last boundary point, else the last fill. */
export function undoLast() {
  if (session.draft.length) session.draft.pop();
  else if (session.regions.length) session.regions.pop();
  else if (session.boundaries.length) session.boundaries.pop();
  else return false;
  sync('');
  redraw();
  return true;
}

export function clearFills() {
  session.regions = [];
  sync('');
  redraw();
}

export function clearBoundaries() {
  session.boundaries = [];
  session.draft = [];
  session.hover = null;
  sync('');
  redraw();
}

export function clearAll() {
  session.regions = [];
  session.boundaries = [];
  session.draft = [];
  session.hover = null;
  sync('');
  redraw();
}

/** Esc / tool switch: drop everything. */
export function cancel() {
  ++requestToken;
  clearAll();
  setStatus((s) => ({ ...s, message: '', busy: false }));
}

export const hasFills = () => session.regions.length > 0;

/**
 * Apply: create the chosen markup(s) from the fills, record them as one
 * undoable add each, and clear fills and boundary lines.
 */
export async function apply() {
  if (!session.regions.length) return [];
  const doc = getActiveDocument();
  if (!doc || (session.docId != null && doc.id !== session.docId)) { cancel(); return []; }
  const [{ createDynamicFillAnnotations }, { recordAdd }] = await Promise.all([
    import('./outputs.js'), import('../../core/undo-manager.js'),
  ]);
  let spaceName = options().spaceName.trim();
  if (!spaceName && options().outputs.includes('space')) {
    spaceName = await import('../../i18n/config.js')
      .then((m) => m.default.t('common:dynamicFill.spaceDefault'))
      .catch(() => '') || 'Space';
    if (spaceName === 'common:dynamicFill.spaceDefault' || spaceName === 'dynamicFill.spaceDefault') spaceName = 'Space';
  }
  const anns = createDynamicFillAnnotations(session.regions, options().outputs, session.page, { spaceName });
  for (const ann of anns) {
    doc.annotations.push(ann);
    recordAdd(ann);
  }
  clearAll();
  sync(anns.length ? 'applied' : '');
  return anns;
}

/** What the overlay pass draws for `page` (null when nothing). */
export function overlayFor(page) {
  if (session.page !== page) return null;
  if (!session.regions.length && !session.boundaries.length && !session.draft.length) return null;
  return {
    regions: session.regions,
    boundaries: session.boundaries,
    draft: session.draft,
    hover: session.hover,
  };
}

/** For tests. */
export function _session() { return session; }
