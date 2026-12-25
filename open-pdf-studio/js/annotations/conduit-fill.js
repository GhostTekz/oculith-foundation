// Conduit fill: the conductors in a conduit run against its inside area
// (docs/reference/editor/raceways.md, "Conduit fill"), with the limits of NEC
// Chapter 9 Table 1: one conductor 53 %, two 31 %, more than two 40 %.
// (Nipples of 24" or less may be filled to 60 %, Note 4; not used here: a run
// is not a nipple.)
//
// The areas are the company's own code tables when it has loaded them
// (code-tables.js: raceway_areas, conductor_areas). The app ships none.
// Without them the areas are figured from manufacturers' published diameters
// (π/4 · d²), which run a little under the code book's: that fill is an
// estimate, marked as one, never over the limit and never sized.
//
// conductors = [{ count, size: '12' | '1/0' | '250', insulation: 'THHN' }];
// the equipment grounding conductor is an ordinary entry. Bare conductors,
// compact conductors, multiconductor cables (Note 9) and the Note 7 round-up
// are out of scope.
//
// Pure. It must not import raceway.js, which imports the normaliser from here.

import { codeEdition, hasTable, tableRow } from './code-tables.js';

/** Conductor sizes, smallest first (AWG, then kcmil). */
export const CONDUCTOR_SIZES = Object.freeze(['14', '12', '10', '8', '6', '4', '3', '2', '1',
  '1/0', '2/0', '3/0', '4/0', '250', '300', '350', '400', '500']);

export const INSULATIONS = Object.freeze({
  THHN: Object.freeze({ label: 'THHN/THWN-2', table: 'thhn' }),
  XHHW: Object.freeze({ label: 'XHHW-2', table: 'xhhw' }),
  RHW: Object.freeze({ label: 'RHH/RHW-2', table: 'rhh_rhw_nocover' }),
});
export const INSULATION_IDS = Object.freeze(Object.keys(INSULATIONS));

// ── Manufacturers' dimensions (in), for the estimate ──────────────────────
//
// Outside diameters of stranded copper building wire, nominal: Encore Wire
// product sheets, THHN/THWN-2 (12/2025) and XHHW-2 (5/2026). No RHH/RHW here.
const wire = (values) => Object.freeze(Object.fromEntries(CONDUCTOR_SIZES.map((s, i) => [s, values[i]])));
const WIRE_OD = Object.freeze({
  THHN: wire([0.109, 0.128, 0.161, 0.213, 0.249, 0.318, 0.346, 0.378, 0.435, 0.474, 0.518, 0.568, 0.624, 0.678, 0.730, 0.777, 0.821, 0.902]),
  XHHW: wire([0.131, 0.150, 0.173, 0.236, 0.274, 0.322, 0.350, 0.382, 0.431, 0.470, 0.514, 0.564, 0.620, 0.672, 0.724, 0.771, 0.815, 0.896]),
});
// Inside diameters, 1/2" to 4": Wheatland Tube EMT, IMC and RMC sheets, its PVC
// Schedule 40 sheet (minimum average) and JM Eagle's Schedule 80. No flexible conduit here.
const TRADE = ['1/2', '3/4', '1', '1-1/4', '1-1/2', '2', '2-1/2', '3', '3-1/2', '4', '5', '6'];
const inside = (values) => Object.freeze(Object.fromEntries(values.map((v, i) => [TRADE[i], v])));
const INSIDE_DIAMETER = Object.freeze({
  EMT: inside([0.622, 0.824, 1.049, 1.380, 1.610, 2.067, 2.731, 3.356, 3.834, 4.334]),
  IMC: inside([0.660, 0.864, 1.105, 1.448, 1.683, 2.150, 2.557, 3.176, 3.671, 4.166]),
  RMC: inside([0.632, 0.836, 1.063, 1.394, 1.624, 2.083, 2.489, 3.090, 3.570, 4.050]),
  PVC40: inside([0.578, 0.780, 1.004, 1.335, 1.564, 2.021, 2.414, 3.008, 3.486, 3.961]),
  PVC80: inside([0.531, 0.727, 0.939, 1.259, 1.480, 1.917, 2.295, 2.870, 3.332, 3.792]),
});
const circle = (d) => (d ? (Math.PI / 4) * d * d : null);

/** Whether a fill is a check by the code: both its areas come from the loaded code tables. */
export const isCodeCheck = () => hasTable('raceway_areas') && hasTable('conductor_areas');
/** The code edition a fill is checked by, or '' while it is an estimate. */
export const fillEdition = () => (isCodeCheck() ? codeEdition() : '');

// Other spellings of the same insulation.
const INSULATION_ALIASES = Object.freeze({
  THHN: 'THHN', THWN: 'THHN', 'THWN-2': 'THHN', 'THHN/THWN': 'THHN', 'THHN/THWN-2': 'THHN',
  XHHW: 'XHHW', 'XHHW-2': 'XHHW', XHH: 'XHHW', XHWN: 'XHHW', 'XHWN-2': 'XHHW',
  RHW: 'RHW', RHH: 'RHW', 'RHW-2': 'RHW', 'RHH/RHW-2': 'RHW', 'RHH/RHW': 'RHW',
});
const SIZE_ALIASES = Object.freeze({ '0': '1/0', '00': '2/0', '000': '3/0', '0000': '4/0' });

// Types that use another type's inside dimensions: aluminum RMC is the same
// Article 344 conduit as steel RMC, and a PVC-coated RMC's coating is on the
// outside. ENT and LFNC have none here: no fill is shown for them rather than
// a value from another type.
const FILL_ROW = Object.freeze({ ARMC: 'RMC', PVCRMC: 'RMC' });
const TABLE_KEY = Object.freeze({ EMT: 'emt', IMC: 'imc', RMC: 'rmc', PVC40: 'pvc40', PVC80: 'pvc80', FMC: 'fmc', LFMC: 'lfmc' });

/** Inside area (in²) of a conduit type and trade size: the loaded table's, else the estimate's; null when there is none. */
export function conduitArea(type, tradeSize) {
  const row = FILL_ROW[type] || type;
  if (hasTable('raceway_areas')) return tableRow('raceway_areas', TABLE_KEY[row], String(tradeSize))?.area_in2 ?? null;
  return circle(INSIDE_DIAMETER[row]?.[String(tradeSize)]);
}

/** The trade sizes of conduit `type` that have an area, smallest first. */
export const fillTradeSizes = (type) => TRADE.filter((s) => conduitArea(type, s) != null);

/** True when conduit `type` has an area for any trade size. */
export const hasFillTable = (type) => fillTradeSizes(type).length > 0;

/** Table 1: percent of the internal area for 1, 2 and over 2 conductors. */
export const FILL_LIMITS = Object.freeze({ one: 53, two: 31, more: 40 });
/** Note 4 (nipples ≤ 24"); exported for reference, not applied to runs. */
export const NIPPLE_FILL_LIMIT = 60;

export const MAX_CONDUCTOR_ROWS = 30;
export const MAX_CONDUCTOR_COUNT = 999;

/** The Table 1 limit (%) for a number of conductors. */
export function fillLimit(count) {
  if (count === 1) return FILL_LIMITS.one;
  if (count === 2) return FILL_LIMITS.two;
  return FILL_LIMITS.more;
}

/** Catalogue id of an insulation ('THWN-2' → 'THHN'), or null. */
export function insulationId(v) {
  return INSULATION_ALIASES[String(v ?? '').trim().toUpperCase()] || null;
}

/** Catalogue size ('12', '1/0', '250'; '250 kcmil', 'AWG 12', '00' too), or null. */
export function conductorSize(v) {
  let s = String(v ?? '').trim().toLowerCase().replace(/\s*(kcmil|mcm|awg)\s*/g, '').replace(/^#/, '');
  s = SIZE_ALIASES[s] || s;
  return CONDUCTOR_SIZES.includes(s) ? s : null;
}

/** Area (in²) of one conductor: the loaded table's, else the estimate's; null when there is none. */
export function conductorArea(size, insulation) {
  const id = insulationId(insulation);
  const s = conductorSize(size);
  if (!id || !s) return null;
  if (hasTable('conductor_areas')) return tableRow('conductor_areas', INSULATIONS[id].table, s)?.area_in2 ?? null;
  return circle(WIRE_OD[id]?.[s]);
}

const countOf = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_CONDUCTOR_COUNT) : null;
};

/**
 * Clean conductor rows for raceway.conductors: a whole count ≥ 1, a known
 * size and insulation (THHN when none is given). Rows that are not
 * understood are dropped; at most MAX_CONDUCTOR_ROWS.
 */
export function normalizeConductors(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const count = countOf(r.count ?? 1);
    const size = conductorSize(r.size);
    const insulation = r.insulation == null || r.insulation === '' ? 'THHN' : insulationId(r.insulation);
    if (count && size && insulation) out.push({ count, size, insulation });
    if (out.length >= MAX_CONDUCTOR_ROWS) break;
  }
  return out;
}

/**
 * The fill of a conduit raceway ({ conduitType, tradeSize }) with `conductors`.
 * Returns { areaIn2, conductorAreaIn2, count, fillPercent, limitPercent,
 * estimate, over, unknown }. `estimate`: the areas are manufacturers', so
 * the fill is not judged (`over` stays false). `unknown` lists the rows whose
 * size or insulation has no area (they are counted for the limit but add
 * none, so the fill is a lower bound). areaIn2 / fillPercent are null for a
 * size without an area. Null for a tray or when there are no conductors.
 */
export function conduitFill(raceway, conductors = raceway?.conductors) {
  if (!raceway || (raceway.kind && raceway.kind !== 'conduit')) return null;
  if (!Array.isArray(conductors)) return null;
  let count = 0, conductorAreaIn2 = 0;
  const unknown = [];
  for (const c of conductors) {
    const n = countOf(c?.count ?? 1);
    if (!n) { unknown.push(c); continue; }
    count += n;
    const a = conductorArea(c.size, c.insulation == null || c.insulation === '' ? 'THHN' : c.insulation);
    if (a == null) unknown.push(c);
    else conductorAreaIn2 += n * a;
  }
  if (count === 0) return null;
  const areaIn2 = conduitArea(raceway.conduitType, raceway.tradeSize);
  const limitPercent = fillLimit(count);
  const fillPercent = areaIn2 ? (conductorAreaIn2 / areaIn2) * 100 : null;
  const estimate = !isCodeCheck();
  return { areaIn2, conductorAreaIn2, count, fillPercent, limitPercent, estimate, over: !estimate && overLimit(conductorAreaIn2, areaIn2, limitPercent), unknown };
}

/** Whether conductors of `area` pass `limit` % of `inside`. Areas are compared, not rounded percentages; 1e-9 absorbs float noise. */
export const overLimit = (area, inside, limit) => inside != null && area > (inside * limit) / 100 + 1e-9;

/**
 * The smallest trade size of conduit `type` the conductors fit in (Table 1
 * limit), the "what size conduit" answer; null when none fits, the type is
 * unknown, there are no conductors or no code tables are loaded.
 */
export function smallestConduitFor(type, conductors) {
  if (!isCodeCheck()) return null;
  for (const tradeSize of fillTradeSizes(type)) {
    const f = conduitFill({ kind: 'conduit', conduitType: type, tradeSize }, conductors);
    if (!f) return null;
    if (!f.over) return tradeSize;
  }
  return null;
}

/** A percentage for the label: whole, but never rounded down onto the limit. */
export function fillPercentText(fill) {
  const p = fill.fillPercent;
  const whole = Math.round(p);
  return fill.over && whole <= fill.limitPercent ? (Math.ceil(p * 10 - 1e-9) / 10).toFixed(1) : String(whole);
}

/**
 * Label part: 'Fill 13% (≤40%)', or '⚠ fill 44% > 40%' over the limit; a
 * fill with unknown conductors reads 'Fill ≥13% (≤40%)' and an estimate
 * 'Fill est. 13% (≤40%)'. Empty without fill.
 */
export function fillText(fill) {
  if (!fill || fill.fillPercent == null) return '';
  const p = fillPercentText(fill);
  if (fill.over) return `⚠ fill ${p}% > ${fill.limitPercent}%`;
  return `Fill ${fill.estimate ? 'est. ' : ''}${fill.unknown.length ? '≥' : ''}${p}% (≤${fill.limitPercent}%)`;
}
