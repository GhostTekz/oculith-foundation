// Electrical run catalogues: conduit types and trade sizes, cable tray styles
// and sizes, wireway and gutter sizes, and support spacing
// (docs/reference/editor/raceways.md).
//
// The figures are dimensional facts tabulated here in our own layout; the
// standard each one comes from is named next to it. Values not checked
// against a second source are marked nominal in the reference doc. Sizes are
// in inches. Pure data, no imports, so every run module can use it.

/** Trade sizes, smallest first. 3/8 exists only for the flexible types. */
export const TRADE_SIZES = Object.freeze(['3/8', '1/2', '3/4', '1', '1-1/4', '1-1/2', '2', '2-1/2', '3', '3-1/2', '4', '5', '6']);

const table = (sizes, values) => Object.freeze(Object.fromEntries(sizes.map((s, i) => [s, values[i]]).filter(([, v]) => v != null)));
const HALF_TO_SIX = TRADE_SIZES.slice(1);

// Outside diameters (in) by trade size.
// Rigid metal conduit, steel (ANSI C80.1) and aluminum (ANSI C80.5) share the
// iron-pipe-size outside diameters; rigid PVC (NEMA TC-2) uses them as well.
const OD_IPS = table(HALF_TO_SIX, [0.840, 1.050, 1.315, 1.660, 1.900, 2.375, 2.875, 3.500, 4.000, 4.500, 5.563, 6.625]);
// EMT (ANSI C80.3), 1/2"–4".
const OD_EMT = table(HALF_TO_SIX, [0.706, 0.922, 1.163, 1.510, 1.740, 2.197, 2.875, 3.500, 4.000, 4.500]);
// IMC (ANSI C80.6), 1/2"–4".
const OD_IMC = table(HALF_TO_SIX, [0.815, 1.029, 1.290, 1.638, 1.883, 2.360, 2.857, 3.476, 3.971, 4.466]);
// PVC-coated RMC: the RMC pipe plus a nominal 40 mil coating on the outside.
const OD_PVC_COATED = table(HALF_TO_SIX, HALF_TO_SIX.map((s) => Number((OD_IPS[s] + 0.08).toFixed(3))));
// ENT (NEMA TC-13), 1/2"–2": corrugated, nominal outside diameters.
const OD_ENT = table(HALF_TO_SIX, [0.840, 1.050, 1.315, 1.660, 1.900, 2.375]);
// Flexible types (UL 1 FMC, UL 360 LFMC, UL 1660 LFNC): outside diameters vary
// by maker; typical values, nominal. 3/8"–4".
const OD_FMC = table(TRADE_SIZES, [0.635, 0.865, 1.090, 1.345, 1.710, 1.980, 2.470, 2.990, 3.560, 4.070, 4.580]);
const OD_LFMC = table(TRADE_SIZES, [0.700, 0.840, 1.050, 1.315, 1.660, 1.900, 2.375, 2.875, 3.500, 4.000, 4.500]);
const OD_LFNC = OD_LFMC;

// Radius (in) of the standard factory elbow, as elbow makers publish it for
// rigid steel (UL 6) and for PVC; 3/8" (flexible only) is a nominal 3".
export const BEND_RADIUS_IN = Object.freeze({ '3/8': 3, '1/2': 4, '3/4': 4.5, '1': 5.75, '1-1/4': 7.25, '1-1/2': 8.25, '2': 9.5,
  '2-1/2': 10.5, '3': 13, '3-1/2': 15, '4': 16, '5': 24, '6': 30 });

// Support spacing (ft) by trade size for rigid PVC: NEC Table 352.30.
const PVC_SUPPORT_FT = table(HALF_TO_SIX, [3, 3, 3, 5, 5, 5, 6, 6, 7, 7, 7, 8]);
const every = (ft) => Object.freeze(Object.fromEntries(TRADE_SIZES.map((s) => [s, ft])));

/**
 * Conduit types: label, outside diameters and support spacing (ft, the NEC
 * "securely fastened" interval of each article: 358.30 EMT, 342.30 IMC, 344.30
 * RMC, 352.30 PVC, 362.30 ENT, 348.30 FMC, 350.30 LFMC, 356.30 LFNC).
 * The first seven ids are the ones older files use; their labels are unchanged.
 */
export const CONDUIT_TYPES = Object.freeze({
  EMT: Object.freeze({ label: 'EMT', od: OD_EMT, supportFt: every(10) }),
  RMC: Object.freeze({ label: 'RMC', od: OD_IPS, supportFt: every(10) }),
  IMC: Object.freeze({ label: 'IMC', od: OD_IMC, supportFt: every(10) }),
  PVC40: Object.freeze({ label: 'PVC Sch 40', od: OD_IPS, supportFt: PVC_SUPPORT_FT }),
  PVC80: Object.freeze({ label: 'PVC Sch 80', od: OD_IPS, supportFt: PVC_SUPPORT_FT }),
  FMC: Object.freeze({ label: 'FMC', od: OD_FMC, supportFt: every(4.5) }),
  LFMC: Object.freeze({ label: 'LFMC', od: OD_LFMC, supportFt: every(4.5) }),
  ARMC: Object.freeze({ label: 'Aluminum RMC', od: OD_IPS, supportFt: every(10) }),
  PVCRMC: Object.freeze({ label: 'PVC-coated RMC', od: OD_PVC_COATED, supportFt: every(10) }),
  ENT: Object.freeze({ label: 'ENT', od: OD_ENT, supportFt: every(3) }),
  LFNC: Object.freeze({ label: 'LFNC', od: OD_LFNC, supportFt: every(3) }),
});
/** In the order the bar lists them: metal, then nonmetallic, then flexible. */
export const CONDUIT_TYPE_IDS = Object.freeze(['EMT', 'IMC', 'RMC', 'ARMC', 'PVCRMC', 'PVC40', 'PVC80', 'ENT', 'FMC', 'LFMC', 'LFNC']);

// ── Cable tray (NEMA VE 1 metal tray, VE 2 installation; wire basket per
// maker specifications). Widths and rail heights are catalogue sizes. ──

/** Tray styles; 'ladder' and 'basket' are the ids older files use. */
export const TRAY_STYLES = Object.freeze(['ladder', 'trough', 'solid', 'basket', 'channel', 'singleRail']);

export const TRAY_STYLE_LABELS = Object.freeze({
  ladder: 'Ladder', trough: 'Ventilated trough', solid: 'Solid bottom', basket: 'Basket',
  channel: 'Channel', singleRail: 'Single-rail',
});

const RAIL_TYPE_WIDTHS = Object.freeze([6, 9, 12, 18, 24, 30, 36]);
/** Tray widths (in) per style. */
export const TRAY_WIDTHS = Object.freeze({
  ladder: RAIL_TYPE_WIDTHS,
  trough: RAIL_TYPE_WIDTHS,
  solid: RAIL_TYPE_WIDTHS,
  basket: Object.freeze([2, 4, 6, 8, 12, 16, 18, 20, 24]),
  channel: Object.freeze([3, 4, 6]),
  singleRail: Object.freeze([6, 12, 18, 24, 30, 36]),
});

/** Side rail heights (in) per style (single-rail: the spine height). */
export const RAIL_HEIGHTS = Object.freeze({
  ladder: Object.freeze([3, 4, 5, 6, 8]),
  trough: Object.freeze([3, 4, 5, 6, 7]),
  solid: Object.freeze([3, 4, 5, 6, 7]),
  basket: Object.freeze([2, 4, 6]),
  channel: Object.freeze([1.25, 1.75]),
  singleRail: Object.freeze([3, 4, 6]),
});

/** Default width and rail height of a new tray of each style. */
export const TRAY_DEFAULTS = Object.freeze({
  ladder: Object.freeze({ widthIn: 12, railIn: 4 }),
  trough: Object.freeze({ widthIn: 12, railIn: 4 }),
  solid: Object.freeze({ widthIn: 12, railIn: 4 }),
  basket: Object.freeze({ widthIn: 12, railIn: 2 }),
  channel: Object.freeze({ widthIn: 4, railIn: 1.25 }),
  singleRail: Object.freeze({ widthIn: 12, railIn: 4 }),
});

/** NEMA VE 1 nominal loading depths (in). */
export const LOAD_DEPTHS = Object.freeze([2, 3, 4, 5, 6]);

/**
 * Loading depth (in) of a tray: the one entered, else one inch under the rail
 * for the rail types (a 4" rail carries 3"), the full rail for basket and
 * channel.
 */
export function trayLoadDepthIn(rw) {
  const v = Number(rw?.loadDepthIn);
  if (Number.isFinite(v) && v > 0) return v;
  const rail = Number(rw?.railIn) || 0;
  return ['basket', 'channel'].includes(rw?.trayStyle) ? rail : Math.max(rail - 1, rail / 2);
}

/** Default support span (ft) of cable tray: a common NEMA span class; edit per job. */
export const TRAY_SUPPORT_FT = 10;

// ── Wireway and auxiliary gutter (UL 870; NEC Articles 366 and 376) ──

/** Wireway types: screw cover and hinged cover (NEMA 1), raintight (NEMA 3R), auxiliary gutter. */
export const WIREWAY_TYPES = Object.freeze(['screw', 'hinged', 'raintight', 'gutter']);
export const WIREWAY_TYPE_LABELS = Object.freeze({
  screw: 'Wireway', hinged: 'Wireway, hinged', raintight: 'Wireway, NEMA 3R', gutter: 'Gutter',
});
/** Catalogue cross-sections W × H (in). */
export const WIREWAY_SIZES = Object.freeze([[2.5, 2.5], [4, 4], [6, 6], [8, 8], [10, 10], [12, 12]]);
/** NEC 376.30(A): horizontal wireway supported at most every 5 ft. */
export const WIREWAY_SUPPORT_FT = 5;
