// Raceways: conduit and cable tray runs (docs/reference/editor/raceways.md).
//
// A run is a measurePerimeter annotation with measureKind 'raceway'. Its
// `points` are the corners the user clicked; its `raceway` object says what
// runs there:
//
//   { kind: 'conduit', conduitType: 'EMT', tradeSize: '3/4', trueSize: false,
//     radiusIn?: number }
//   { kind: 'tray', trayStyle: 'ladder' | 'basket', widthIn, railIn, rungIn,
//     radiusIn?: number }
//
// Marks on points (phase 3): `marks` { [pointIndex]: 'pull' | 'up' | 'down' }
// — a pull box / conduit body (no elbow there; NEC bends are counted per
// section between pull points), or the run turning up / down out of the
// plan (a 90° vertical bend, drawn with the riser / drop symbol). `tag` is a
// run ID such as a circuit number, shown in the label.
//
// `radii` { [pointIndex]: inches } gives single corners their own centre-line
// radius, where the run's one radius does not fit: the conduits of a rack
// bend round one centre, so the outer ones take a wider bend than the inner.
//
// Branches: `branchOf` { id, at: { x, y } } — the run starts on the centre
// line of another run of the same kind (annotation `id`, page point `at`).
// The fitting there is derived, never stored (branchJunction): a tee off the
// side, a cross with an opposite branch at the same point, a straight
// connection on the parent's end point, plus a reducer when the sizes differ.
//
// Every corner is an elbow: a circular arc tangent to both segments at the
// fitting's standard radius (conduit: centre-line radius of the standard
// factory elbow; tray: inside radius of the fitting).
// Physical sizes are in inches here, but nothing below assumes imperial: the
// caller passes `pxPerIn` (page points per inch at the run, from the page
// scale), and a metric catalog can be added the same way. Without a
// calibration (`pxPerIn` null) the takeoff is symbolic (sharp corners, lengths
// in page units); a conduit is drawn as a centre line and a cable tray as a
// schematic tray at SCHEMATIC_PX_PER_IN, so it still reads as cable tray.
//
// Everything here is pure (no app state), so the node tests drive it.

import { tableRow, testMark } from './code-tables.js';
import { normalizeConductors } from './conduit-fill.js';
import {
  TRADE_SIZES, CONDUIT_TYPES, CONDUIT_TYPE_IDS, BEND_RADIUS_IN, TRAY_STYLES, TRAY_STYLE_LABELS, TRAY_WIDTHS,
  RAIL_HEIGHTS, TRAY_DEFAULTS, TRAY_SUPPORT_FT, WIREWAY_TYPES, WIREWAY_TYPE_LABELS, WIREWAY_SUPPORT_FT,
} from './runs/electrical-catalog.js';
import { MARKS_BY_KIND, ALL_MARKS, SECTION_MARKS, VALVES, DAMPERS, verticalOf, fittingName, fittingRank } from './runs/fittings.js';
import {
  PIPE_MATERIALS, pipeSizes, pipeOD, pipeHangerFt, pipeElbowRadiusIn,
} from './runs/pipe-catalog.js';
import { PIPE_SERVICES, DUCT_SERVICES, pipeService, ductService, isDrainService } from './runs/services.js';
import {
  DUCT_SHAPES, DUCT_SHAPE_LABELS, ELBOW_STYLES, DUCT_HANGER_FT, ductPlanWidthIn, ductSectionIn2, ductElbowRadiusIn,
} from './runs/duct-catalog.js';

export {
  TRADE_SIZES, CONDUIT_TYPES, CONDUIT_TYPE_IDS, TRAY_STYLES, TRAY_STYLE_LABELS, TRAY_WIDTHS, RAIL_HEIGHTS,
  WIREWAY_TYPES, WIREWAY_TYPE_LABELS,
};

/** Run kinds. Conduit, tray and wireway are electrical raceways; pipe runs carry a service. */
export const RACEWAY_KINDS = Object.freeze(['conduit', 'tray', 'wireway', 'pipe', 'duct']);

/** The discipline of a run: electrical raceways, pipe by its service, duct mechanical. */
export function runDiscipline(rw) {
  if (rw?.kind === 'pipe') return pipeService(rw.service).discipline;
  if (rw?.kind === 'duct') return 'mechanical';
  return 'electrical';
}

/** Inches of a trade size string ('1-1/4' → 1.25). */
export function tradeSizeInches(size) {
  const m = String(size).match(/^(\d+)(?:-(\d+)\/(\d+))?$|^(\d+)\/(\d+)$/);
  if (!m) return null;
  if (m[4]) return Number(m[4]) / Number(m[5]);
  return Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
}

/** Trade sizes a conduit type comes in. */
export function conduitSizes(type) {
  const t = CONDUIT_TYPES[type];
  return t ? TRADE_SIZES.filter((s) => t.od[s] != null) : [];
}

export const DEFAULT_RUNG_IN = 9;
/** Basket mesh (in): 2" across the tray, 4" along it. */
export const BASKET_MESH_IN = Object.freeze({ across: 2, along: 4 });
/** Inside radius of a tray elbow (in); 12/24/36 are the common catalogue radii. */
export const TRAY_RADII_IN = Object.freeze([12, 24, 36]);
export const DEFAULT_TRAY_RADIUS_IN = 12;

/**
 * Drawing scale (page points per inch) of a cable tray or wireway on a sheet
 * without a scale: 1/8" = 1'-0" (1:96), so a 12" tray is drawn 9 pt wide and
 * a 24" one 18 pt. Only the drawing uses it; the takeoff stays in page points
 * with 'Scale not set', and the run is redrawn at its true width once the
 * sheet gets a scale.
 */
export const SCHEMATIC_PX_PER_IN = 0.75;

/** Kinds drawn as a band even without a scale (schematically). */
const BAND_KINDS = Object.freeze(['tray', 'wireway', 'duct']);

/**
 * Page points per inch a run is drawn at: the scale at the run, else (tray,
 * wireway) SCHEMATIC_PX_PER_IN; null = a single centre line.
 */
export function drawPxPerIn(raceway, pxPerIn) {
  const p = pos(pxPerIn);
  if (p) return p;
  return BAND_KINDS.includes(raceway?.kind) ? SCHEMATIC_PX_PER_IN : null;
}

/** Standard elbow angles (deflection at a corner, degrees). */
export const BEND_ANGLES = Object.freeze([30, 45, 60, 90]);
/** Every elbow angle any kind has (the bar's toggles). */
export const ALL_BEND_ANGLES = Object.freeze([11.25, 22.5, 30, 45, 60, 90]);
/**
 * The standard elbows of each kind: wireway elbows come in 45° and 90°;
 * pipe in 90°, 60°, 45°, 22-1/2° and 11-1/4° (quarter, sixth, eighth,
 * sixteenth and thirty-second bends).
 */
export const KIND_ANGLES = Object.freeze({
  conduit: BEND_ANGLES, tray: BEND_ANGLES, wireway: Object.freeze([45, 90]),
  pipe: Object.freeze([45, 60, 90, 22.5, 11.25]),
  duct: BEND_ANGLES,
});
/** Standard elbow angles of a run kind. */
export function kindAngles(kind) {
  return KIND_ANGLES[kind] || BEND_ANGLES;
}
/** NEC 344.26, 358.26 etc.: at most 360° of bends between pull points. */
export const NEC_MAX_BENDS = 360;

/** Every mark key (any kind); MARKS_BY_KIND says which a kind offers. */
export const MARK_KINDS = ALL_MARKS;
export const MAX_TAG_LENGTH = 40;

/** Clean marks: integer point indices → a known kind (of `kind`, when given). */
export function normalizeMarks(raw, kind = null) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const allowed = (kind && MARKS_BY_KIND[kind]) || ALL_MARKS;
  for (const [k, v] of Object.entries(raw)) {
    const i = Number(k);
    if (Number.isInteger(i) && i >= 0 && allowed.includes(v)) out[i] = v;
  }
  return out;
}

/** Clean corner radii: integer point indices → inches (centre line), up to 1200. */
export function normalizeRadii(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const i = Number(k);
    if (Number.isInteger(i) && i > 0 && pos(v) && v <= 1200) out[i] = Number(v);
  }
  return out;
}

/**
 * A run's settings after a corner went in at `index` (`by` 1) or out of it
 * (`by` -1): its marks and corner radii stay on the corners they were on.
 */
export function withCornerMoved(raceway, index, by) {
  const out = { ...raceway };
  for (const key of ['marks', 'radii']) {
    if (!raceway?.[key]) continue;
    out[key] = Object.fromEntries(Object.entries(raceway[key]).filter(([k]) => by > 0 || Number(k) !== index)
      .map(([k, v]) => [Number(k) >= index ? Number(k) + by : Number(k), v]));
  }
  return out;
}

const cleanTag = (t) => (typeof t === 'string' ? t.trim().slice(0, MAX_TAG_LENGTH) : '');

export const DEFAULT_CONDUIT = Object.freeze({ kind: 'conduit', conduitType: 'EMT', tradeSize: '3/4', trueSize: false });
export const DEFAULT_TRAY = Object.freeze({ kind: 'tray', trayStyle: 'ladder', widthIn: 12, railIn: 4, rungIn: DEFAULT_RUNG_IN });
export const DEFAULT_WIREWAY = Object.freeze({ kind: 'wireway', wirewayType: 'screw', widthIn: 4, heightIn: 4 });
export const DEFAULT_PIPE = Object.freeze({ kind: 'pipe', service: 'CW', material: 'CU-L', size: '3/4', trueSize: false });

export const DEFAULT_DUCT = Object.freeze({ kind: 'duct', service: 'SA', shape: 'rect', widthIn: 24, heightIn: 12, elbowStyle: 'radius' });

/** Slope units: inches per foot, or percent. */
export const SLOPE_UNITS = Object.freeze(['inft', 'pct']);

const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
// A size in inches from a file or a field: positive and at most 100 ft.
const size = (v) => { const n = pos(v); return n != null && n <= 1200 ? n : null; };

/** The most height, in feet, a run's risers and drops can add. */
export const MAX_VERT_FT = 2000;

/** A clean raceway object (defaults for anything missing or invalid). */
export function normalizeRaceway(raw = {}) {
  const kind = RACEWAY_KINDS.includes(raw?.kind) ? raw.kind : 'conduit';
  let out;
  if (kind === 'conduit') {
    const conduitType = CONDUIT_TYPES[raw.conduitType] ? raw.conduitType : DEFAULT_CONDUIT.conduitType;
    const sizes = conduitSizes(conduitType);
    const tradeSize = sizes.includes(String(raw.tradeSize)) ? String(raw.tradeSize)
      : (sizes.includes(DEFAULT_CONDUIT.tradeSize) ? DEFAULT_CONDUIT.tradeSize : sizes[0]);
    out = { kind, conduitType, tradeSize, trueSize: raw.trueSize === true };
  } else if (kind === 'tray') {
    const trayStyle = TRAY_STYLES.includes(raw.trayStyle) ? raw.trayStyle : DEFAULT_TRAY.trayStyle;
    const d = TRAY_DEFAULTS[trayStyle];
    out = {
      kind, trayStyle,
      widthIn: size(raw.widthIn) ?? d.widthIn,
      railIn: size(raw.railIn) ?? d.railIn,
      rungIn: size(raw.rungIn) ?? DEFAULT_RUNG_IN,
    };
    // Loading depth only when entered (trayLoadDepthIn gives the default).
    if (size(raw.loadDepthIn)) out.loadDepthIn = size(raw.loadDepthIn);
  } else if (kind === 'pipe') {
    out = normalizePipe(raw);
  } else if (kind === 'duct') {
    out = normalizeDuct(raw);
  } else {
    const wirewayType = WIREWAY_TYPES.includes(raw.wirewayType) ? raw.wirewayType : DEFAULT_WIREWAY.wirewayType;
    out = { kind, wirewayType, widthIn: size(raw.widthIn) ?? DEFAULT_WIREWAY.widthIn,
      heightIn: size(raw.heightIn) ?? size(raw.widthIn) ?? DEFAULT_WIREWAY.heightIn };
  }
  if (pos(raw.radiusIn)) out.radiusIn = pos(raw.radiusIn);
  // The height of a pipe's or duct's risers and drops, which a plan does not show.
  const vert = kind === 'pipe' || kind === 'duct' ? pos(raw.vertFt) : null;
  if (vert && vert <= MAX_VERT_FT) out.vertFt = vert;
  return withBranch(withExtras(out, raw), raw);
}

// A pipe: service, material, a size the material comes in; insulation and
// slope only when set.
function normalizePipe(raw) {
  const service = PIPE_SERVICES[raw.service] ? raw.service : DEFAULT_PIPE.service;
  const material = PIPE_MATERIALS[raw.material] ? raw.material : pipeService(service).material;
  const sizes = pipeSizes(material);
  const want = String(raw.size ?? '');
  const fallback = sizes.find((x) => (tradeSizeInches(x) ?? 0) >= 0.75) || sizes[0];
  const out = { kind: 'pipe', service, material, size: sizes.includes(want) ? want : fallback, trueSize: raw.trueSize === true };
  const ins = pos(raw.insulationIn);
  if (ins && ins <= 12) out.insulationIn = ins;
  const sv = pos(raw.slope?.value);
  if (sv && sv <= 100) out.slope = { value: sv, unit: SLOPE_UNITS.includes(raw.slope.unit) ? raw.slope.unit : 'inft' };
  return out;
}

// A duct: service, shape and its inside sizes, elbow style; entered material,
// gauge, liner and insulation only when set.
function normalizeDuct(raw) {
  const service = DUCT_SERVICES[raw.service] ? raw.service : DEFAULT_DUCT.service;
  const shape = DUCT_SHAPES.includes(raw.shape) ? raw.shape : DEFAULT_DUCT.shape;
  const out = { kind: 'duct', service, shape };
  if (shape === 'round') out.diaIn = size(raw.diaIn) ?? size(raw.widthIn) ?? 12;
  else {
    out.widthIn = size(raw.widthIn) ?? DEFAULT_DUCT.widthIn;
    out.heightIn = size(raw.heightIn) ?? DEFAULT_DUCT.heightIn;
  }
  out.elbowStyle = ELBOW_STYLES.includes(raw.elbowStyle) ? raw.elbowStyle : 'radius';
  const text = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  if (text(raw.material, 40)) out.material = text(raw.material, 40);
  if (text(raw.gauge, 12)) out.gauge = text(raw.gauge, 12);
  const liner = pos(raw.linerIn), ins = pos(raw.insulationIn);
  if (liner && liner <= 6) out.linerIn = liner;
  if (ins && ins <= 12) out.insulationIn = ins;
  return out;
}

/** Whether a run turns up or down at one of its points (a riser or drop mark). */
export const hasVerticalMark = (rw) => Object.values(rw?.marks || {}).some((m) => !!verticalOf(m));

/** Fall per unit of run of a slope ({ value, unit }): 1/4"/ft → 0.0208. */
export function slopeRatio(slope) {
  const v = pos(slope?.value);
  if (!v) return 0;
  return slope.unit === 'pct' ? v / 100 : v / 12;
}

/** A slope as text: '1/4"/ft', '2%'. */
export function slopeText(slope) {
  const v = pos(slope?.value);
  if (!v) return '';
  if (slope.unit === 'pct') return `${fmtIn(v)}%`;
  const frac = { 0.0625: '1/16', 0.125: '1/8', 0.25: '1/4', 0.375: '3/8', 0.5: '1/2', 0.75: '3/4' }[v];
  return `${frac || fmtIn(v)}"/ft`;
}

// Marks, tag and support spacing only when set, so a plain run stays as small as before.
function withExtras(out, raw) {
  const marks = normalizeMarks(raw?.marks, out.kind);
  if (Object.keys(marks).length) out.marks = marks;
  const radii = normalizeRadii(raw?.radii);
  if (Object.keys(radii).length) out.radii = radii;
  const tag = cleanTag(raw?.tag);
  if (tag) out.tag = tag;
  // Conductors in a conduit (conduit-fill.js), only when there are any.
  const conductors = out.kind === 'conduit' ? normalizeConductors(raw?.conductors) : [];
  if (conductors.length) out.conductors = conductors;
  const hangerFt = pos(raw?.hangerFt);
  if (hangerFt && hangerFt <= 100) out.hangerFt = hangerFt;
  return out;
}

// A branch's connection only when it is valid: { id, at: { x, y } }.
function withBranch(out, raw) {
  const branchOf = normalizeBranchOf(raw?.branchOf);
  if (branchOf) out.branchOf = branchOf;
  return out;
}

/** Support spacing (ft) of a conduit type and size in the company's code tables, or null. */
const tabledSupportFt = (rw) => tableRow('support_spacing', CONDUIT_TYPES[rw.conduitType]?.tableKey, rw.tradeSize)?.spacing_ft ?? null;

/**
 * Support (hanger, strap) spacing of a run in feet: the run's own, else the
 * company's code tables', else the default of its kind (electrical-catalog.js).
 */
export function supportSpacingFt(rw) {
  if (pos(rw?.hangerFt)) return pos(rw.hangerFt);
  if (rw?.kind === 'conduit') return tabledSupportFt(rw) ?? CONDUIT_TYPES[rw.conduitType]?.supportFt ?? 10;
  if (rw?.kind === 'wireway') return WIREWAY_SUPPORT_FT;
  if (rw?.kind === 'pipe') return pipeHangerFt(rw.material, rw.size);
  if (rw?.kind === 'duct') return DUCT_HANGER_FT;
  return TRAY_SUPPORT_FT;
}

/**
 * Supports along a run of `lengthFt` feet: one per spacing, rounded up (the
 * count an estimator carries; end supports at boxes are in the spacing).
 * Null without a physical length.
 */
export function supportCount(rw, lengthFt) {
  const L = Number(lengthFt);
  if (!Number.isFinite(L) || L <= 0) return null;
  return Math.ceil(L / supportSpacingFt(rw) - 1e-9);
}

/** Outside diameter (in) of a conduit raceway, or null. */
export function conduitOD(rw) {
  return CONDUIT_TYPES[rw?.conduitType]?.od[rw?.tradeSize] ?? null;
}

/**
 * Centre-line radius (in) of the elbows of a run: conduit = its own radius
 * or the Table 2 bend radius; tray = inside radius (own or 12") + half the
 * width, since a tray fitting's radius is measured to the inside rail;
 * wireway = a square elbow (inside radius 0) unless one is entered.
 */
export function centreRadiusIn(rw) {
  if (rw.kind === 'conduit') return pos(rw.radiusIn) ?? BEND_RADIUS_IN[rw.tradeSize] ?? 6;
  if (rw.kind === 'wireway') return pos(rw.radiusIn) ? pos(rw.radiusIn) + rw.widthIn / 2 : 0;
  if (rw.kind === 'pipe') return pos(rw.radiusIn) ?? pipeElbowRadiusIn(rw.material, rw.size);
  if (rw.kind === 'duct') return rw.elbowStyle === 'mitered' ? 0 : (pos(rw.radiusIn) ?? ductElbowRadiusIn(rw));
  return (pos(rw.radiusIn) ?? DEFAULT_TRAY_RADIUS_IN) + rw.widthIn / 2;
}

/** Overall width (in) drawn for a run at true size, or 0 for a single line. */
export function bandWidthIn(rw) {
  if (rw.kind === 'tray' || rw.kind === 'wireway') return rw.widthIn;
  if (rw.kind === 'pipe') return rw.trueSize ? (pipeOD(rw.material, rw.size) || 0) + 2 * (pos(rw.insulationIn) || 0) : 0;
  if (rw.kind === 'duct') return ductPlanWidthIn(rw) + 2 * (pos(rw.insulationIn) || 0);
  return rw.trueSize ? (conduitOD(rw) || 0) : 0;
}

/** Short label: '3/4" EMT', '24" Ladder tray, 4" rail', '4"×4" Wireway'. */
export function racewayLabel(rw) {
  if (rw.kind === 'conduit') return `${rw.tradeSize}" ${CONDUIT_TYPES[rw.conduitType]?.label || rw.conduitType}`;
  if (rw.kind === 'wireway') {
    return `${fmtIn(rw.widthIn)}"×${fmtIn(rw.heightIn)}" ${WIREWAY_TYPE_LABELS[rw.wirewayType] || 'Wireway'}`;
  }
  if (rw.kind === 'duct') {
    const sz = rw.shape === 'round' ? `${fmtIn(rw.diaIn)}"Ø` : `${fmtIn(rw.widthIn)}×${fmtIn(rw.heightIn)}${rw.shape === 'oval' ? ' oval' : ''}`;
    const extra = [
      rw.material ? rw.material + (rw.gauge ? ` ${/ga/i.test(rw.gauge) ? rw.gauge : `${rw.gauge} ga`}` : '') : (rw.gauge ? (/ga/i.test(rw.gauge) ? rw.gauge : `${rw.gauge} ga`) : ''),
      pos(rw.linerIn) ? `${fmtIn(rw.linerIn)}" liner` : '',
      pos(rw.insulationIn) ? `${fmtIn(rw.insulationIn)}" insul.` : '',
    ].filter(Boolean);
    return `${sz} ${ductService(rw.service).abbr}${extra.length ? `, ${extra.join(', ')}` : ''}`;
  }
  if (rw.kind === 'pipe') {
    const ins = pos(rw.insulationIn) ? `, ${fmtIn(rw.insulationIn)}" insul.` : '';
    return `${rw.size}" ${pipeService(rw.service).abbr}, ${PIPE_MATERIALS[rw.material]?.label || rw.material}${ins}`;
  }
  const style = TRAY_STYLE_LABELS[rw.trayStyle] || 'Ladder';
  return `${fmtIn(rw.widthIn)}" ${style} tray, ${fmtIn(rw.railIn)}" ${rw.trayStyle === 'singleRail' ? 'spine' : 'rail'}`;
}
const fmtIn = (v) => String(Number(Number(v).toFixed(3)));

// ── Geometry ──

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (v) => Math.hypot(v.x, v.y);
const unit = (v) => { const l = len(v); return l > 0 ? { x: v.x / l, y: v.y / l } : { x: 0, y: 0 }; };

/** Deflection (degrees, 0–180) and turn sign at corner b of a → b → c. */
export function deflectionAt(a, b, c) {
  const u1 = unit(sub(b, a)), u2 = unit(sub(c, b));
  const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
  const cross = u1.x * u2.y - u1.y * u2.x;
  return { deg: Math.acos(dot) * 180 / Math.PI, sign: cross >= 0 ? 1 : -1, u1, u2 };
}

/** The standard elbow angle a deflection is (within 0.5°), or null for a custom bend. */
export function standardAngle(deg, angles = BEND_ANGLES) {
  for (const a of angles) if (Math.abs(deg - a) <= 0.5) return a;
  return null;
}

/**
 * Snap the next segment's direction to a standard deflection from the
 * previous one: `prevDir` and `wanted` are vectors; returns the snapped unit
 * direction (straight on, or turned by 30/45/60/90° either way).
 */
export function snapBend(prevDir, wanted, angles = BEND_ANGLES) {
  const a0 = Math.atan2(prevDir.y, prevDir.x);
  const aw = Math.atan2(wanted.y, wanted.x);
  let d = (aw - a0) * 180 / Math.PI;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  let best = 0, bestErr = Math.abs(d);
  for (const a of angles) {
    for (const s of [a, -a]) {
      const err = Math.abs(d - s);
      if (err < bestErr) { bestErr = err; best = s; }
    }
  }
  const r = a0 + best * Math.PI / 180;
  return { x: Math.cos(r), y: Math.sin(r), deflection: best };
}

const ARC_STEPS_PER_90 = 12;

/**
 * The run's geometry. `pxPerIn`: page points per inch (null = uncalibrated:
 * sharp corners, symbolic). Returns
 *   centre      the centre line with every elbow as an arc (densified)
 *   corners     per corner: { at, deg, standard, radiusPx, clamped }
 *   straightPx  length of the straight parts, arcPx the elbows' arc length,
 *   developedPx their sum (the centre-line length you pull wire through)
 *   bendTotal   sum of the deflections (degrees)
 *   fittings    [{ angle: 90 | 45 | ... | 'custom', count }]
 */
export function racewayGeometry(points, raceway, pxPerIn, junction = null) {
  const rw = normalizeRaceway(raceway);
  // Repeated points dropped; marks follow their original index.
  const pts = [], markAt = [], ownRadius = [];
  (points || []).forEach((p, i) => {
    if (pts.length && len(sub(p, pts[pts.length - 1])) <= 1e-9) {
      if (rw.marks?.[i]) markAt[pts.length - 1] = rw.marks[i];
      if (rw.radii?.[i]) ownRadius[pts.length - 1] = rw.radii[i];
      return;
    }
    pts.push(p);
    markAt.push(rw.marks?.[i] || null);
    ownRadius.push(rw.radii?.[i] || null);
  });
  const out = { centre: pts.slice(), corners: [], arcs: [], straightPx: 0, arcPx: 0, developedPx: 0, bendTotal: 0, fittings: [],
    bendSections: [0], bendMax: 0, marks: [] };
  if (pts.length < 2) return out;
  const radiusPx = pxPerIn ? centreRadiusIn(rw) * pxPerIn : 0;
  const segLen = pts.slice(1).map((p, i) => len(sub(p, pts[i])));
  // Tangent length at each corner, clamped so neighbouring elbows fit on
  // their shared segment (half each).
  const corners = [];
  for (let i = 1; i < pts.length - 1; i++) {
    // A pull or junction box takes the corner: no elbow, no bend.
    if (SECTION_MARKS.includes(markAt[i])) continue;
    const d = deflectionAt(pts[i - 1], pts[i], pts[i + 1]);
    if (d.deg < 0.01) continue;
    const th = d.deg * Math.PI / 180;
    const wanted = ownRadius[i] && pxPerIn ? ownRadius[i] * pxPerIn : radiusPx;
    let r = wanted;
    let t = r * Math.tan(th / 2);
    const room = Math.min(segLen[i - 1], segLen[i]) / 2;
    let clamped = false;
    if (t > room) { t = room; r = t / Math.tan(th / 2); clamped = wanted > 0; }
    corners.push({ at: i, deg: d.deg, sign: d.sign, u1: d.u1, u2: d.u2, th, r, t, clamped });
  }
  const centre = [pts[0]];
  let arcPx = 0;
  // Pull-box corners stay sharp corners of the centre line (no elbow there).
  const sharp = [];
  for (let i = 1; i < pts.length - 1; i++) if (SECTION_MARKS.includes(markAt[i])) sharp.push({ at: i, pull: true });
  const steps = [...corners, ...sharp].sort((a, b) => a.at - b.at);
  for (const c of steps) {
    const P = pts[c.at];
    if (c.pull) { centre.push({ x: P.x, y: P.y }); continue; }
    const T1 = { x: P.x - c.u1.x * c.t, y: P.y - c.u1.y * c.t };
    centre.push(T1);
    if (c.r > 0) {
      // Centre of the arc: from T1 along the inward normal of the incoming leg.
      const n = { x: -c.u1.y * c.sign, y: c.u1.x * c.sign };
      const C = { x: T1.x + n.x * c.r, y: T1.y + n.y * c.r };
      const a0 = Math.atan2(T1.y - C.y, T1.x - C.x);
      const sweep = c.sign * c.th;
      const steps = Math.max(2, Math.ceil(ARC_STEPS_PER_90 * c.th / (Math.PI / 2)));
      for (let k = 1; k <= steps; k++) {
        const a = a0 + sweep * k / steps;
        centre.push({ x: C.x + c.r * Math.cos(a), y: C.y + c.r * Math.sin(a) });
      }
      arcPx += c.r * c.th;
      out.arcs.push({ cx: C.x, cy: C.y, r: c.r, a0, sweep });
    } else {
      centre.push({ x: P.x, y: P.y });
    }
  }
  centre.push(pts[pts.length - 1]);
  const tangentTotal = corners.reduce((s, c) => s + 2 * c.t, 0);
  out.centre = centre.filter((p, i, a) => i === 0 || len(sub(p, a[i - 1])) > 1e-9);
  out.straightPx = segLen.reduce((s, v) => s + v, 0) - tangentTotal;
  out.arcPx = arcPx;
  out.developedPx = out.straightPx + arcPx;
  out.corners = corners.map((c) => ({
    at: c.at, deg: c.deg, standard: standardAngle(c.deg, kindAngles(rw.kind)), radiusPx: c.r, clamped: c.clamped,
  }));
  const counts = new Map();
  const add = (key) => counts.set(key, (counts.get(key) || 0) + 1);
  // Duct: two equal and opposite bends of 45° or less with a short leg
  // between them (under four widths) are one offset fitting.
  const offsetAt = new Set();
  if (rw.kind === 'duct') {
    const reach = 4 * ductPlanWidthIn(rw) * (pxPerIn || SCHEMATIC_PX_PER_IN);
    for (let k = 0; k < corners.length - 1; k++) {
      const a = corners[k], b = corners[k + 1];
      if (offsetAt.has(a.at) || b.at !== a.at + 1 || a.sign === b.sign) continue;
      if (Math.abs(a.deg - b.deg) > 0.5 || a.deg > 45.5 || segLen[a.at] > reach) continue;
      offsetAt.add(a.at); offsetAt.add(b.at);
      add('offset');
    }
  }
  const mitered = rw.kind === 'duct' && rw.elbowStyle === 'mitered';
  for (const c of out.corners) {
    if (offsetAt.has(c.at)) continue;
    const key = c.standard ?? 'custom';
    add(mitered && key !== 'custom' ? `m${key}` : key);
  }
  // Marks: pull and junction boxes split the bend count into sections; a
  // vertical mark (up / down, 90° or a chosen angle) is a vertical elbow.
  const bendAt = new Map(out.corners.map((c) => [c.at, c.deg]));
  const sections = [0];
  for (let i = 0; i < pts.length; i++) {
    const m = markAt[i];
    if (bendAt.has(i)) sections[sections.length - 1] += bendAt.get(i);
    const v = m && verticalOf(m);
    if (v) sections[sections.length - 1] += v.angle;
    if (m) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dir = unit(sub(b, a));
      out.marks.push({ at: i, kind: m, x: pts[i].x, y: pts[i].y, dir });
      counts.set(m, (counts.get(m) || 0) + 1);
    }
    if (SECTION_MARKS.includes(m) && i > 0 && i < pts.length - 1) sections.push(0);
  }
  // A branch's fitting where it starts on its parent (branchJunction).
  for (const k of junctionFittings(junction)) counts.set(k, (counts.get(k) || 0) + 1);
  out.bendSections = sections;
  out.bendTotal = sections.reduce((s, v) => s + v, 0);
  out.bendMax = Math.max(...sections);
  out.fittings = [...counts.entries()]
    .sort((a, b) => fittingRank(a[0]) - fittingRank(b[0]) || (typeof a[0] === 'number' && typeof b[0] === 'number' ? b[0] - a[0] : 0))
    .map(([angle, count]) => ({ angle, count }));
  return out;
}

function circle(cx, cy, r, n = 16) {
  const pts = [];
  for (let k = 0; k <= n; k++) pts.push({ x: cx + r * Math.cos(2 * Math.PI * k / n), y: cy + r * Math.sin(2 * Math.PI * k / n) });
  return pts;
}

/**
 * Polylines of a mark symbol at m (see racewayDrawing): pull box = a square,
 * junction box = a square with a diagonal, up = a circle with a dot (riser),
 * down = a circle with a cross (drop); an angled riser or drop (45° up) adds a
 * tick along the run. End cap = a bar across the run.
 */
export function markSymbol(m, r) {
  const { x, y } = m;
  const square = [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }, { x: x - r, y: y - r }];
  if (m.kind === 'pull') return [square];
  if (m.kind === 'jbox') return [square, [{ x: x - r, y: y + r }, { x: x + r, y: y - r }]];
  const u = m.dir && (m.dir.x || m.dir.y) ? m.dir : { x: 1, y: 0 };
  const n = { x: -u.y, y: u.x };
  if (m.kind === 'cap') {
    const bar = (o) => [{ x: x + n.x * r + u.x * o, y: y + n.y * r + u.y * o }, { x: x - n.x * r + u.x * o, y: y - n.y * r + u.y * o }];
    return [bar(0), bar(r * 0.25)];
  }
  if (VALVES.includes(m.kind)) return valveSymbol(m.kind, x, y, u, n, r);
  if (DAMPERS.includes(m.kind)) return damperSymbol(m.kind, x, y, u, n, r);
  if (m.kind === 'cleanout') {
    // A cleanout: a ring on the run with a short plug stem.
    return [circle(x, y, r * 0.55, 12), [{ x: x + n.x * r * 0.55, y: y + n.y * r * 0.55 }, { x: x + n.x * r * 1.2, y: y + n.y * r * 1.2 }]];
  }
  const v = verticalOf(m.kind);
  if (!v) return [circle(x, y, r * 0.5, 8)];
  const out = [circle(x, y, r)];
  if (v.dir === 'up') out.push(circle(x, y, r * 0.18, 8));
  else {
    const d = r * Math.SQRT1_2;
    out.push([{ x: x - d, y: y - d }, { x: x + d, y: y + d }], [{ x: x - d, y: y + d }, { x: x + d, y: y - d }]);
  }
  if (v.angle !== 90) out.push([{ x: x + u.x * r, y: y + u.y * r }, { x: x + u.x * r * 1.8, y: y + u.y * r * 1.8 }]);
  return out;
}

/**
 * A damper mark across a duct (`r` reaches past the walls): volume damper =
 * a blade at an angle with its pivot; fire damper = a double bar across;
 * fire/smoke damper = the double bar with a blade between. Marks, not symbols.
 */
function damperSymbol(kind, x, y, u, n, r) {
  const P = (a, b) => ({ x: x + u.x * a + n.x * b, y: y + u.y * a + n.y * b });
  const h = r / 1.4;
  if (kind === 'd-vd') return [[P(-h * 0.4, -h * 0.9), P(h * 0.4, h * 0.9)], circle(x, y, Math.max(1.5, h * 0.12), 8)];
  const out = [[P(-h * 0.15, -h), P(-h * 0.15, h)], [P(h * 0.15, -h), P(h * 0.15, h)]];
  if (kind === 'd-fsd') out.push([P(-h * 0.5, -h * 0.7), P(h * 0.5, h * 0.7)]);
  return out;
}

/**
 * A generic in-line valve mark: a bowtie across the run, with a small
 * distinguishing stroke per kind (ball: a centre ring, check: a bar on the
 * outlet side, PRV: a stem with a flag, backflow preventer: a box, butterfly:
 * a disc line). Marks, not a symbol library.
 */
function valveSymbol(kind, x, y, u, n, r) {
  const P = (a, b) => ({ x: x + u.x * a + n.x * b, y: y + u.y * a + n.y * b });
  const k = r * 0.8;
  const out = [[P(-k, k * 0.6), P(k, -k * 0.6), P(k, k * 0.6), P(-k, -k * 0.6), P(-k, k * 0.6)]];
  if (kind === 'v-ball') out.push(circle(x, y, k * 0.3, 10));
  if (kind === 'v-check') out.push([P(k, k * 0.9), P(k, -k * 0.9)]);
  if (kind === 'v-prv') out.push([P(0, 0), P(0, k * 1.4)], [P(-k * 0.5, k * 1.4), P(k * 0.5, k * 1.4)]);
  if (kind === 'v-bfp') out.push([P(-k * 1.3, k), P(k * 1.3, k), P(k * 1.3, -k), P(-k * 1.3, -k), P(-k * 1.3, k)]);
  if (kind === 'v-bfly') out.push([P(0, k * 0.9), P(0, -k * 0.9)]);
  return out;
}

/**
 * Offset a densified path sideways by `d` (positive = left of travel on
 * screen, y down: the side of (−dy, dx)). Mitred at the joints.
 */
export function offsetPath(path, d) {
  const out = [];
  const n = path.length;
  if (n < 2) return out;
  const normal = (a, b) => { const u = unit(sub(b, a)); return { x: u.y, y: -u.x }; };
  for (let i = 0; i < n; i++) {
    let nx, ny;
    if (i === 0) ({ x: nx, y: ny } = normal(path[0], path[1]));
    else if (i === n - 1) ({ x: nx, y: ny } = normal(path[n - 2], path[n - 1]));
    else {
      const a = normal(path[i - 1], path[i]), b = normal(path[i], path[i + 1]);
      const m = unit({ x: a.x + b.x, y: a.y + b.y });
      const cos = m.x * a.x + m.y * a.y;
      const k = cos > 0.2 ? 1 / cos : 5; // limit very sharp mitres
      nx = m.x * k; ny = m.y * k;
    }
    out.push({ x: path[i].x + nx * d, y: path[i].y + ny * d });
  }
  return out;
}

/** Points every `step` along a path, with the path's unit normal there. */
export function stationsAlong(path, step, start = step / 2) {
  const out = [];
  if (!(step > 0) || path.length < 2) return out;
  let s = start, acc = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const l = len(sub(b, a));
    if (l <= 0) continue;
    const u = unit(sub(b, a));
    while (s <= acc + l + 1e-9) {
      const t = (s - acc) / l;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, nx: u.y, ny: -u.x });
      s += step;
      if (out.length > 20000) return out;
    }
    acc += l;
  }
  return out;
}

/**
 * An offset of `centre` (offsetPath) without the loop an elbow tighter than
 * the offset makes on its inside: a run of segments that point backwards
 * against the centre line is replaced by the point where the straight parts
 * before and after it meet (a mitred inside corner). A tray elbow whose
 * radius was reduced to fit (short legs) therefore gets a sharp inside rail
 * instead of a rail that crosses itself.
 */
export function cleanOffset(centre, off) {
  if (off.length !== centre.length || off.length < 3) return off;
  const bad = [];
  for (let i = 0; i < off.length - 1; i++) {
    const c = sub(centre[i + 1], centre[i]), o = sub(off[i + 1], off[i]);
    bad.push(c.x * o.x + c.y * o.y <= 1e-12 * Math.max(1, len(c) * len(c)));
  }
  if (!bad.includes(true)) return off;
  const out = [];
  let i = 0;
  while (i < off.length) {
    if (i >= bad.length || !bad[i]) { out.push(off[i]); i++; continue; }
    let j = i;
    while (j + 1 < bad.length && bad[j + 1]) j++;
    // Segments i..j point backwards: points i..j+1 go.
    if (i === 0 || j + 2 >= off.length) {
      // At an end of the path: keep the end point itself.
      out.push(i === 0 ? off[0] : off[off.length - 1]);
      i = j + 2;
      continue;
    }
    // Near a U-turn the straight parts are almost parallel and meet far away
    // (thousands of px for a tray a few px wide). The mitred corner may lie no
    // farther from the centre line than a sharp outer mitre does
    // (offsetPath: 5 × the offset); otherwise take the middle of the cut.
    const m = lineMeet(off[i - 1], off[i], off[j + 1], off[j + 2]);
    const dOff = len(sub(off[0], centre[0]));
    const nabij = m && Math.min(len(sub(m, centre[i])), len(sub(m, centre[j + 1]))) <= 5 * dOff + 1e-9;
    out.push(nabij ? m : { x: (off[i].x + off[j + 1].x) / 2, y: (off[i].y + off[j + 1].y) / 2 });
    i = j + 2;
  }
  return out;
}

// Where line a1-a2 meets line b1-b2 (null when parallel).
function lineMeet(a1, a2, b1, b2) {
  const d1 = sub(a2, a1), d2 = sub(b2, b1);
  const den = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((b1.x - a1.x) * d2.y - (b1.y - a1.y) * d2.x) / den;
  return { x: a1.x + d1.x * t, y: a1.y + d1.y * t };
}

// Parameter (0..1] along p→q where it first crosses one of `paths`, or 1.
function firstCrossing(p, q, paths) {
  const d = sub(q, p);
  let best = 1;
  for (const path of paths) {
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], e = sub(path[i + 1], a);
      const den = d.x * e.y - d.y * e.x;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((a.x - p.x) * e.y - (a.y - p.y) * e.x) / den;
      const u = ((a.x - p.x) * d.y - (a.y - p.y) * d.x) / den;
      if (t > 1e-6 && t < best && u >= -1e-9 && u <= 1 + 1e-9) best = t;
    }
  }
  return best;
}

/**
 * A rung (or basket cross wire) across the band at station `s`: from rail to
 * rail, cut where it would cross a rail first. That only happens near an
 * elbow tighter than half the width (`tight`: the centres of those arcs),
 * so only rungs near one are checked.
 */
function rungAt(s, h, rails, tight) {
  const a = { x: s.x + s.nx * h, y: s.y + s.ny * h };
  const b = { x: s.x - s.nx * h, y: s.y - s.ny * h };
  if (!tight.some((t) => Math.hypot(s.x - t.cx, s.y - t.cy) <= t.r + 3 * h)) return [a, b];
  const ta = firstCrossing(s, a, rails), tb = firstCrossing(s, b, rails);
  return [{ x: s.x + (a.x - s.x) * ta, y: s.y + (a.y - s.y) * ta }, { x: s.x + (b.x - s.x) * tb, y: s.y + (b.y - s.y) * tb }];
}

/**
 * Turning vanes of mitered elbows: at each sharp corner of the centre line, a
 * line from the inside to the outside corner of the walls with short vane
 * arcs along it.
 */
function turningVanes(centre, wall) {
  const out = [];
  for (let i = 1; i < centre.length - 1; i++) {
    const d = deflectionAt(centre[i - 1], centre[i], centre[i + 1]);
    if (d.deg < 1) continue;
    // The bisector of the corner: the mitre direction, at length wall / cos(θ/2).
    const n1 = { x: d.u1.y, y: -d.u1.x }, n2 = { x: d.u2.y, y: -d.u2.x };
    const m = unit({ x: n1.x + n2.x, y: n1.y + n2.y });
    const k = wall / Math.max(0.2, Math.cos(d.deg * Math.PI / 360));
    const P = centre[i];
    const a = { x: P.x + m.x * k, y: P.y + m.y * k }, b = { x: P.x - m.x * k, y: P.y - m.y * k };
    out.push([a, b]);
    // Vanes: short strokes along the incoming leg's direction, every quarter.
    const vl = wall * 0.35;
    for (const t of [0.2, 0.4, 0.6, 0.8]) {
      const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      out.push([{ x: q.x - d.u1.x * vl, y: q.y - d.u1.y * vl }, q, { x: q.x + d.u2.x * vl, y: q.y + d.u2.y * vl }]);
    }
  }
  return out;
}

// A 45° hatch line across the band at station `s`, cut where it crosses a rail.
function hatchAt(s, h, rails) {
  const u = { x: -s.ny, y: s.nx };
  const a = { x: s.x + s.nx * h - u.x * h, y: s.y + s.ny * h - u.y * h };
  const b = { x: s.x - s.nx * h + u.x * h, y: s.y - s.ny * h + u.y * h };
  const ta = firstCrossing(s, a, rails), tb = firstCrossing(s, b, rails);
  return [{ x: s.x + (a.x - s.x) * ta, y: s.y + (a.y - s.y) * ta }, { x: s.x + (b.x - s.x) * tb, y: s.y + (b.y - s.y) * tb }];
}

/**
 * A path cut into dashes: `pattern` [on, off, on, off ...] in page points,
 * repeated from the start. Returns the "on" pieces as polylines (so the dash
 * is part of the drawing and reaches the saved appearance as plain lines).
 */
export function dashPath(path, pattern) {
  const pat = (pattern || []).map(Number).filter((v) => v > 0);
  if (!path || path.length < 2 || pat.length < 2) return path && path.length >= 2 ? [path] : [];
  const out = [];
  let k = 0, left = pat[0], on = true, cur = on ? [path[0]] : null;
  for (let i = 0; i < path.length - 1; i++) {
    let a = path[i];
    const b = path[i + 1];
    let l = len(sub(b, a));
    while (l > 1e-9) {
      if (l < left) {
        left -= l;
        if (on) cur.push(b);
        break;
      }
      const t = left / l;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (on) { cur.push(p); out.push(cur); cur = null; } else cur = [p];
      on = !on;
      k = (k + 1) % pat.length;
      left = pat[k];
      l -= len(sub(p, a));
      a = p;
      if (out.length > 20000) return out;
    }
  }
  if (on && cur && cur.length >= 2) out.push(cur);
  return out;
}

/**
 * What to draw for a run: `lines` (polylines to stroke) and `band` info.
 * Tray: two rails at ±width/2 plus rungs (ladder, every rungIn) or the
 * 2" × 4" mesh (basket), at the scale at the run or, on a sheet without a
 * scale, schematically at SCHEMATIC_PX_PER_IN (`schematic: true`).
 * Calibrated true-size conduit: two lines at ±OD/2. Otherwise one centre
 * line. Elbows are radiused; an elbow tighter than half the band gets a
 * mitred inside rail (cleanOffset). `junction` (branchJunction) adds the
 * fitting where a branch starts on its parent (junctionSymbols).
 */
export function racewayDrawing(points, raceway, pxPerIn, junction = null) {
  const rw = normalizeRaceway(raceway);
  const px = drawPxPerIn(rw, pxPerIn);
  const schematic = !pos(pxPerIn) && !!px;
  const geom = racewayGeometry(points, rw, px, junction);
  const lines = [];
  const thin = [];
  const widthPx = px ? bandWidthIn(rw) * px : 0;
  // Mark symbols, sized to the band (at least a few points): pull box = a
  // square, up = a circle with a dot (riser), down = a circle with a cross.
  const r = Math.max(widthPx * 0.7, 6);
  // A riser or drop on a wide duct sits inside its walls.
  const rv = rw.kind === 'duct' ? Math.max(widthPx * 0.45, 6) : r;
  for (const m of geom.marks) lines.push(...markSymbol(m, verticalOf(m.kind) ? rv : r));
  const fit = junctionSymbols(junction, geom.centre, rw, widthPx, px);
  lines.push(...fit.lines);
  if (!(widthPx > 0)) {
    // A pipe's single line takes its service's line type and abbreviation.
    if (rw.kind === 'pipe') {
      const sl = serviceLine(geom.centre, pipeService(rw.service));
      lines.unshift(...sl.lines);
      return { geom, lines, thin, texts: sl.texts, widthPx: 0, rw, schematic: false };
    }
    lines.unshift(geom.centre);
    return { geom, lines, thin, texts: [], widthPx: 0, rw, schematic: false };
  }
  if (rw.kind === 'pipe') {
    // True size: the pipe wall at the outside diameter, the insulation as a
    // dashed outer pair.
    const wall = (pipeOD(rw.material, rw.size) || 0) * px / 2;
    const cut = fit.railCut;
    lines.push(trimStart(cleanOffset(geom.centre, offsetPath(geom.centre, wall)), cut[0]),
      trimStart(cleanOffset(geom.centre, offsetPath(geom.centre, -wall)), cut[1]));
    const h = widthPx / 2;
    if (h > wall + 1e-9) {
      for (const d of [h, -h]) thin.push(...dashPath(cleanOffset(geom.centre, offsetPath(geom.centre, d)), [3, 2]));
    }
    return { geom, lines, thin, texts: [], widthPx, rw, schematic };
  }
  const h = widthPx / 2;
  const left = trimStart(cleanOffset(geom.centre, offsetPath(geom.centre, h)), fit.railCut[0]);
  const right = trimStart(cleanOffset(geom.centre, offsetPath(geom.centre, -h)), fit.railCut[1]);
  const centre = trimStart(geom.centre, fit.centreCut);
  const rails = [left, right];
  const tight = geom.arcs.filter((a) => a.r < h - 1e-9);
  // Single-rail tray has no side rails: a spine with arms to both sides.
  if (rw.kind === 'tray' && rw.trayStyle === 'singleRail') lines.push(centre);
  else if (rw.kind !== 'duct') lines.push(left, right);
  if (rw.kind === 'tray' || rw.kind === 'wireway') {
    // End plates; a branch's start opens into its parent: none there.
    if (!(rw.kind === 'tray' && rw.trayStyle === 'singleRail')) {
      const ends = [[left[left.length - 1], right[right.length - 1]]];
      if (!fit.open) ends.unshift([left[0], right[0]]);
      for (const [a, b] of ends) thin.push([a, b]);
    }
  }
  if (rw.kind === 'duct') {
    // Duct: walls at the plan width (the insulation is outside them), the
    // liner dashed inside, the insulation dashed outside, a centre line on
    // round duct, turning vanes in mitered elbows.
    const wall = ductPlanWidthIn(rw) * px / 2;
    const L = trimStart(cleanOffset(geom.centre, offsetPath(geom.centre, wall)), fit.railCut[0]);
    const R = trimStart(cleanOffset(geom.centre, offsetPath(geom.centre, -wall)), fit.railCut[1]);
    lines.push(L, R);
    const ends = [[L[L.length - 1], R[R.length - 1]]];
    if (!fit.open) ends.unshift([L[0], R[0]]);
    for (const [a, b] of ends) lines.push([a, b]);
    const liner = (pos(rw.linerIn) || 0) * px;
    if (liner > 0 && liner < wall) {
      for (const d of [wall - liner, -(wall - liner)]) thin.push(...dashPath(cleanOffset(centre, offsetPath(centre, d)), [3, 2]));
    }
    if (h > wall + 1e-9) {
      for (const d of [h, -h]) thin.push(...dashPath(cleanOffset(geom.centre, offsetPath(geom.centre, d)), [4, 2]));
    }
    if (rw.shape === 'round') thin.push(...dashPath(centre, [12, 3, 2, 3]));
    if (rw.shape === 'oval') thin.push(...dashPath(centre, [12, 3]));
    if (rw.elbowStyle === 'mitered') thin.push(...turningVanes(geom.centre, wall));
  } else if (rw.kind === 'wireway') {
    // A wireway: walls and closures, with a long-dash centre line.
    thin.push(...dashPath(centre, [8 * px, 3 * px]));
  } else if (rw.kind === 'tray') {
    const style = rw.trayStyle;
    if (style === 'ladder' || style === 'singleRail') {
      for (const s of stationsAlong(centre, rw.rungIn * px)) thin.push(rungAt(s, h, rails, tight));
    } else if (style === 'trough') {
      // Ventilated trough: short slots across the bottom every 4", clear of the rails.
      for (const s of stationsAlong(centre, 4 * px)) {
        const [a, b] = rungAt(s, h * 0.7, rails, tight);
        thin.push([a, b]);
      }
    } else if (style === 'solid') {
      // Solid bottom: a diagonal hatch every 12", cut at the rails.
      for (const s of stationsAlong(centre, 12 * px)) thin.push(hatchAt(s, h, rails));
    } else if (style === 'channel') {
      // Channel: closed sides, vent slots along the middle.
      thin.push(...dashPath(centre, [3 * px, 3 * px]));
    } else {
      const across = BASKET_MESH_IN.across * px;
      for (let d = -h + across; d < h - 1e-6; d += across) thin.push(cleanOffset(centre, offsetPath(centre, d)));
      for (const s of stationsAlong(centre, BASKET_MESH_IN.along * px, BASKET_MESH_IN.along * px)) {
        thin.push(rungAt(s, h, rails, tight));
      }
    }
  }
  return { geom, lines, thin, texts: [], widthPx, rw, schematic };
}

// ── Service line types ──

/** Length of a polyline. */
export function pathLength(path) {
  let L = 0;
  for (let i = 0; i < (path?.length || 0) - 1; i++) L += len(sub(path[i + 1], path[i]));
  return L;
}

/** The point at distance `d` along a path and the direction there: { x, y, angle }. */
export function pointAlong(path, d) {
  let acc = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const l = len(sub(b, a));
    if (l > 0 && acc + l >= d - 1e-9) {
      const t = Math.max(0, Math.min(1, (d - acc) / l));
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    acc += l;
  }
  const a = path[path.length - 2] || path[0], b = path[path.length - 1];
  return { x: b.x, y: b.y, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

/** The part of a path between distances `a` and `b` along it. */
export function slicePath(path, a, b) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const p = path[i], q = path[i + 1];
    const l = len(sub(q, p));
    const s0 = acc, s1 = acc + l;
    acc = s1;
    if (s1 < a - 1e-9 || s0 > b + 1e-9 || l <= 0) continue;
    const at = (d) => { const t = Math.max(0, Math.min(1, (d - s0) / l)); return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }; };
    if (!out.length) out.push(at(Math.max(a, s0)));
    out.push(at(Math.min(b, s1)));
  }
  return out.filter((pt, i, arr) => i === 0 || len(sub(pt, arr[i - 1])) > 1e-9);
}

/** Page points between the abbreviation breaks of a service line (2" of paper). */
export const SERVICE_TEXT_STEP = 144;
/** Font size (pt) of the abbreviation in a service line. */
export const SERVICE_TEXT_SIZE = 7;

/**
 * A single service line: the centre line in the service's dash pattern,
 * broken every SERVICE_TEXT_STEP for its abbreviation ("—— CW ——"). Returns
 * `lines` (polylines) and `texts` [{ x, y, angle, text, size }] at the breaks.
 * A line shorter than one step gets one break in the middle when it has room.
 */
export function serviceLine(path, service) {
  const L = pathLength(path);
  const text = service?.abbr || '';
  const gap = text.length * SERVICE_TEXT_SIZE * 0.62 + 6;
  const stations = [];
  if (text && L >= gap * 3) {
    if (L < SERVICE_TEXT_STEP) stations.push(L / 2);
    else for (let d = SERVICE_TEXT_STEP / 2; d <= L - gap; d += SERVICE_TEXT_STEP) stations.push(d);
  }
  const pieces = [];
  let from = 0;
  for (const d of stations) {
    pieces.push(slicePath(path, from, d - gap / 2));
    from = d + gap / 2;
  }
  pieces.push(stations.length ? slicePath(path, from, L) : path);
  const pattern = service?.pattern || [];
  const lines = pieces.filter((p) => p.length >= 2).flatMap((p) => (pattern.length >= 2 ? dashPath(p, pattern) : [p]));
  const texts = stations.map((d) => {
    const p = pointAlong(path, d);
    let angle = p.angle;
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle < -Math.PI / 2) angle += Math.PI;
    return { x: p.x, y: p.y, angle, text, size: SERVICE_TEXT_SIZE };
  });
  return { lines, texts };
}

/** A path without its first `d` (length along it); unchanged for d <= 0. */
export function trimStart(path, d) {
  if (!(d > 0) || path.length < 2) return path;
  let acc = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const l = len(sub(b, a));
    if (acc + l > d + 1e-9) {
      const t = (d - acc) / l;
      return [{ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, ...path.slice(i + 1)];
    }
    acc += l;
  }
  return path.slice(-2);
}

// ── Branches: tees, crosses, reducers ──
//
// A branch run stores `raceway.branchOf` { id, at }; everything else is
// derived from the runs as they are now, so moving or deleting the parent
// never breaks the branch: it is then a plain run (no junction).

/** Page points within which a branch start counts as on its parent's centre line. */
export const BRANCH_TOL = 3;
const BRANCH_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** True for an annotation id a branch can refer to (and a save keeps). */
export function validRunId(id) {
  return typeof id === 'string' && BRANCH_ID.test(id);
}

/** A clean branch connection { id, at: { x, y } }, or null. */
export function normalizeBranchOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : (finite(raw.id) ? String(raw.id) : '');
  if (!BRANCH_ID.test(id) || !finite(raw.at?.x) || !finite(raw.at?.y)) return null;
  return { id, at: { x: raw.at.x, y: raw.at.y } };
}

/** True for a raceway run annotation with a drawable path. */
export function isRacewayRun(a) {
  return !!a && a.type === 'measurePerimeter' && a.measureKind === 'raceway'
    && Array.isArray(a.points) && a.points.length >= 2;
}

/** Nearest point of a polyline to p: { x, y, dist, seg, dir (unit), along }. */
export function nearestOnPath(path, p) {
  let best = null, acc = 0;
  for (let i = 0; i < (path?.length || 0) - 1; i++) {
    const a = path[i], v = sub(path[i + 1], a);
    const l = len(v);
    if (!(l > 0)) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * v.x + (p.y - a.y) * v.y) / (l * l)));
    const q = { x: a.x + v.x * t, y: a.y + v.y * t };
    const dist = len(sub(p, q));
    if (!best || dist < best.dist) best = { x: q.x, y: q.y, dist, seg: i, dir: { x: v.x / l, y: v.y / l }, along: acc + l * t };
    acc += l;
  }
  return best;
}

/** The centre line of a run as drawn (elbows included), in page points. */
export function racewayCentre(ann) {
  return racewayGeometry(ann.points, ann.raceway, drawPxPerIn(normalizeRaceway(ann.raceway), ann.measurePxPerIn)).centre;
}

/** Nominal size (in) used to compare runs: tray width, conduit trade size. */
export function racewaySizeIn(rw) {
  if (rw.kind === 'conduit') return tradeSizeInches(rw.tradeSize) || 0;
  if (rw.kind === 'pipe') return tradeSizeInches(rw.size) || 0;
  if (rw.kind === 'duct') return ductSectionIn2(rw);
  return rw.widthIn;
}

/** Short name of a run for the bar: its tag, else its size label. */
export function racewayName(ann) {
  const rw = normalizeRaceway(ann?.raceway);
  return rw.tag ? `${rw.tag} (${racewayLabel(rw)})` : racewayLabel(rw);
}

function firstDir(pts) {
  for (let i = 1; i < pts.length; i++) {
    const v = sub(pts[i], pts[0]);
    if (len(v) > 1e-9) return unit(v);
  }
  return null;
}

// Where `ann` starts on `parent` (no look at other branches), or null.
function startOn(ann, parent, centre) {
  const start = ann.points[0];
  const u = firstDir(ann.points);
  const near = u && nearestOnPath(centre, start);
  if (!near || near.dist > BRANCH_TOL) return null;
  const ends = [parent.points[0], parent.points[parent.points.length - 1]];
  const end = ends.some((e) => len(sub(e, near)) <= BRANCH_TOL);
  const sin = near.dir.x * u.y - near.dir.y * u.x;
  // A run lying along the middle of its parent is not a branch.
  if (!end && Math.abs(sin) < 0.17) return null;
  return { x: near.x, y: near.y, along: near.along, dir: near.dir, u, sin, side: sin >= 0 ? 1 : -1, end };
}

/**
 * The fitting where branch run `ann` starts, from the runs in `annotations`
 * (same page): null when it has no valid parent (deleted, other kind, or
 * moved so the start is no longer on its centre line). Otherwise
 *   fitting   'tee' (off the side), 'cross' (an opposite branch at the same
 *             point; counted on the first of the two in document order) or
 *             'end' (on the parent's end point: a straight connection)
 *   counted   false for the second branch of a cross
 *   reducer   the branch size differs from the parent's
 *   x, y, dir the junction on the parent's centre line and its direction
 *   u, sin, side  the branch direction, sine of the angle, side (+1/-1)
 *   parentHalfPx  half the parent's drawn width (0 = symbolic)
 */
export function branchJunction(ann, annotations) {
  const bo = normalizeBranchOf(ann?.raceway?.branchOf);
  if (!bo || !isRacewayRun(ann) || !Array.isArray(annotations)) return null;
  const parent = annotations.find((a) => a !== ann && a?.id === bo.id && isRacewayRun(a) && a.page === ann.page);
  if (!parent) return null;
  const rw = normalizeRaceway(ann.raceway), prw = normalizeRaceway(parent.raceway);
  if (rw.kind !== prw.kind) return null;
  const centre = racewayCentre(parent);
  const s = startOn(ann, parent, centre);
  if (!s) return null;
  let fitting = s.end ? 'end' : 'tee', counted = true;
  // A branch into a gravity drain is a wye (about 45°) or a combination wye
  // and eighth bend (about 90°), never a sanitary tee on its side.
  const drainTee = !s.end && rw.kind === 'pipe' && isDrainService(prw.service);
  if (drainTee) fitting = Math.abs(s.sin) < 0.9 ? 'wye' : 'combo';
  // A smaller duct off the side of a duct is a takeoff (tap); same size, a tee.
  const smaller = racewaySizeIn(rw) < racewaySizeIn(prw) - 1e-9;
  if (rw.kind === 'duct' && fitting === 'tee' && smaller) fitting = 'takeoff';
  if (!s.end) {
    for (const o of annotations) {
      if (o === ann || !isRacewayRun(o) || o.page !== ann.page) continue;
      if (normalizeBranchOf(o.raceway?.branchOf)?.id !== parent.id) continue;
      if (normalizeRaceway(o.raceway).kind !== rw.kind) continue;
      const t = startOn(o, parent, centre);
      if (!t || t.end || t.side === s.side || Math.abs(t.along - s.along) > BRANCH_TOL) continue;
      fitting = 'cross';
      counted = annotations.indexOf(ann) < annotations.indexOf(o);
      break;
    }
  }
  const parentPxPerIn = drawPxPerIn(prw, parent.measurePxPerIn);
  return {
    parentId: parent.id, parentName: racewayName(parent),
    x: s.x, y: s.y, dir: s.dir, u: s.u, sin: s.sin, side: s.side,
    kind: rw.kind, fitting, counted, reducer: Math.abs(racewaySizeIn(rw) - racewaySizeIn(prw)) > 1e-9,
    parentHalfPx: parentPxPerIn ? bandWidthIn(prw) * parentPxPerIn / 2 : 0,
    parentSizeIn: racewaySizeIn(prw),
  };
}

/** The fittings a junction adds to the branch's takeoff: 'tee' | 'cross' | 'reducer'. */
export function junctionFittings(j) {
  const out = [];
  if (!j) return out;
  if (['tee', 'wye', 'combo', 'takeoff'].includes(j.fitting) || (j.fitting === 'cross' && j.counted)) out.push(j.fitting);
  // A takeoff is its own size change; a duct reducer is a transition.
  if (j.reducer && j.fitting !== 'takeoff') out.push(j.kind === 'duct' ? 'transition' : 'reducer');
  return out;
}

/** Compact identity of a junction's takeoff, to notice when it changed. */
export function junctionKey(j) {
  return j ? `${j.parentId}|${j.fitting}|${j.counted ? 1 : 0}|${j.reducer ? 1 : 0}` : '';
}

/**
 * Drawing of a branch's start: `lines` (symbols), the distance the rails
 * (`railCut` [left, right]) and the rungs (`centreCut`) start from the
 * junction, and `open` (no end plate).
 *   - Tray at true width off a tray at true width (tee / cross): the rails
 *     stop at the parent's near rail and meet it with chamfered corners, the
 *     shape of a catalogue tee; a cross is the same on both sides.
 *   - On the parent's end point with another size: a reducer, a taper from
 *     the parent's width to the branch's.
 *   - Conduit or a symbolic run: a circle (tee), a diamond (cross) or a small
 *     taper (reducer on an end point) at the junction.
 */
export function junctionSymbols(j, centre, rw, widthPx, pxPerIn) {
  const none = { lines: [], railCut: [0, 0], centreCut: 0, open: false };
  if (!j || !centre || centre.length < 2) return none;
  const first = len(sub(centre[1], centre[0]));
  const n = { x: j.u.y, y: -j.u.x }; // offsetPath's left normal
  const at = (p, du, dn) => ({ x: p.x + j.u.x * du + n.x * dn, y: p.y + j.u.y * du + n.y * dn });
  const J = { x: j.x, y: j.y };
  const h = widthPx / 2;
  const trueTray = BAND_KINDS.includes(rw.kind) && h > 0 && j.parentHalfPx > 0;
  if (j.fitting === 'end') {
    if (!j.reducer) return none;
    if (trueTray) {
      const L = Math.min(Math.max(Math.abs(j.parentHalfPx - h) * 2, 6 * pxPerIn), first * 0.5);
      return {
        lines: [[at(J, 0, j.parentHalfPx), at(J, L, h)], [at(J, 0, -j.parentHalfPx), at(J, L, -h)],
          [at(J, 0, j.parentHalfPx), at(J, 0, -j.parentHalfPx)]],
        railCut: [L, L], centreCut: L, open: true,
      };
    }
    const big = Math.max(h * 1.4, 4), small = Math.max(h * 0.7, 2);
    const [a, b] = racewaySizeIn(rw) < j.parentSizeIn ? [big, small] : [small, big];
    const L = Math.min(Math.max(h * 2, 6), first * 0.5);
    return { ...none, lines: [[at(J, 0, a), at(J, L, b), at(J, L, -b), at(J, 0, -a), at(J, 0, a)]] };
  }
  if (trueTray) {
    // Rails cut where they meet the parent's near rail (signed distance from
    // the parent centre line = side × parent half width), then chamfered.
    const f = Math.min(h, 12 * pxPerIn);
    const cuts = [h, -h].map((off) => {
      const d0 = j.dir.x * (n.y * off) - j.dir.y * (n.x * off);
      return Math.max(0, (j.side * j.parentHalfPx - d0) / j.sin);
    });
    if (Math.max(...cuts) + f >= first) return none;
    const lines = [h, -h].map((off, i) => {
      const p = at(J, cuts[i], off);
      const o = Math.sign((n.x * off) * j.dir.x + (n.y * off) * j.dir.y) || (off > 0 ? 1 : -1);
      return [at(J, cuts[i] + f, off), { x: p.x + j.dir.x * o * f, y: p.y + j.dir.y * o * f }];
    });
    return { lines, railCut: [cuts[0] + f, cuts[1] + f], centreCut: j.parentHalfPx / Math.abs(j.sin), open: true };
  }
  const r = Math.max(h * 1.6, 3);
  if (j.fitting === 'cross') {
    return { ...none, lines: [[{ x: J.x, y: J.y - r }, { x: J.x + r, y: J.y }, { x: J.x, y: J.y + r }, { x: J.x - r, y: J.y }, { x: J.x, y: J.y - r }]] };
  }
  return { ...none, lines: [circle(J.x, J.y, r, 12)] };
}

/** Fittings as text: '2 × 90°, 1 × 45°, 1 × 90° up, 2 × pull box, 1 × tee'. */
export function fittingsText(fittings) {
  return (fittings || []).map((f) => `${f.count} × ${fittingName(f.angle)}`).join(', ');
}

/**
 * The run's quantities besides length and fittings, as short texts for the
 * Properties panel: '6 supports @ 10 ft'. Only values the run carries
 * (a physical length is needed for supports). `format` (the sheet's
 * formatMeasurement) writes the areas in the label's unit.
 */
export function runQuantitiesText(ann, format) {
  const out = [];
  const rw = normalizeRaceway(ann?.raceway);
  if (Number.isFinite(ann?.measureDuctArea)) {
    const u = ann.measureAreaUnit || '';
    // Through the sheet's format, as the label reads it ("25.81 m²", not "25806400 mm²").
    const area = (v) => (format ? format({ value: v, unit: u, calibrated: true }) : `${Number(v.toFixed(1))} ${u}`);
    out.push(`sheet metal ${area(ann.measureDuctArea)}`);
    if (Number.isFinite(ann.measureWrapArea)) out.push(`insulation ${area(ann.measureWrapArea)}`);
  }
  if (Number.isInteger(ann?.measureHangers)) {
    out.push(`${ann.measureHangers} ${rw.kind === 'pipe' ? 'hangers' : 'supports'} @ ${fmtIn(Number(supportSpacingFt(rw).toFixed(2)))} ft${rw.kind === 'conduit' && !pos(rw.hangerFt) && tabledSupportFt(rw) ? testMark() : ''}`);
  }
  return out.join(' · ');
}

/** Bend text: 'Bends 180°', or per pull section 'Bends 180° | 270°'. */
export function bendsText(sections) {
  const s = (sections || []).map((v) => `${Math.round(v)}°`);
  return s.length ? `Bends ${s.join(' | ')}` : '';
}

/** Where the run label goes: beside the middle of the longest straight leg. */
export function racewayLabelPlace(points, offset) {
  let best = 0, at = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const l = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    if (l > best) { best = l; at = i; }
  }
  const a = points[at], b = points[at + 1] || a;
  let angle = Math.atan2(b.y - a.y, b.x - a.x);
  // Readable: never upside down.
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle < -Math.PI / 2) angle += Math.PI;
  const nx = Math.sin(angle), ny = -Math.cos(angle);
  return { x: (a.x + b.x) / 2 + nx * offset, y: (a.y + b.y) / 2 + ny * offset, angle };
}

/**
 * The leg under the cursor, as straight lines in page points.
 * One centre line, or two rails `halfWidth` apart. Nothing is offset along
 * the whole run: a cursor that doubles back used to send a tray rail (and a
 * true-size conduit wall) across the sheet, and rebuilding every rung on
 * that moving leg is what made drawing lag. The elbow and the rungs appear
 * when the corner is placed.
 */
export function liveLegLines(a, b, halfWidth) {
  if (!a || !b || !finite(a.x) || !finite(a.y) || !finite(b.x) || !finite(b.y)) return [];
  const dx = b.x - a.x, dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  if (!(L > 1e-6)) return [];
  const half = Number(halfWidth);
  if (!(half > 0)) return [[{ x: a.x, y: a.y }, { x: b.x, y: b.y }]];
  const nx = (-dy / L) * half, ny = (dx / L) * half;
  return [
    [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }],
    [{ x: a.x - nx, y: a.y - ny }, { x: b.x - nx, y: b.y - ny }],
  ];
}

/**
 * The next corner for a cursor at (x, y): snapped to a standard elbow from
 * the previous leg (unless `free`), at the cursor's distance along it. An
 * object-snap point that lies on that ray is used exactly.
 */
export function nextCorner(points, x, y, { free = false, angles, snap = null, tol = 4 } = {}) {
  const n = points.length;
  if (n === 0) return snap || { x, y };
  const last = points[n - 1];
  if (free || n < 2) return snap || { x, y };
  const prev = points[n - 2];
  const dir = snapBend({ x: last.x - prev.x, y: last.y - prev.y }, { x: x - last.x, y: y - last.y }, angles);
  const target = snap || { x, y };
  const along = Math.max(0, (target.x - last.x) * dir.x + (target.y - last.y) * dir.y);
  const p = { x: last.x + dir.x * along, y: last.y + dir.y * along, deflection: dir.deflection };
  if (snap && Math.hypot(snap.x - p.x, snap.y - p.y) <= tol) return { ...p, x: snap.x, y: snap.y };
  return p;
}
