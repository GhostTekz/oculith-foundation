// Pipe materials: nominal sizes and outside diameters, hanger spacing and
// elbow radius (docs/reference/editor/pipe-and-duct-runs.md).
//
// Dimensional facts tabulated here in our own layout; the product standard of
// each material is named beside it. Values not checked against a second
// source are listed as nominal in the reference doc. Sizes in inches.
// Pure data, no imports.

const table = (pairs) => Object.freeze(Object.fromEntries(pairs));
const pick = (src, sizes) => table(sizes.map((s) => [s, src[s]]));

// Iron pipe size (IPS) outside diameters: steel pipe per ASME B36.10M, which
// stainless (B36.19M), PVC and CPVC schedule pipe (ASTM D1785, F441), PVC DWV
// (D2665) and IPS polyethylene (F714, D3035) share.
// (Object keys that look like integers sort first in JavaScript, so the size
// order is kept in arrays, never taken from Object.keys.)
const IPS_PAIRS = [['1/8', 0.405], ['1/4', 0.540], ['3/8', 0.675], ['1/2', 0.840], ['3/4', 1.050], ['1', 1.315],
  ['1-1/4', 1.660], ['1-1/2', 1.900], ['2', 2.375], ['2-1/2', 2.875], ['3', 3.500], ['3-1/2', 4.000], ['4', 4.500],
  ['5', 5.563], ['6', 6.625], ['8', 8.625], ['10', 10.750], ['12', 12.750], ['14', 14], ['16', 16], ['18', 18],
  ['20', 20], ['24', 24]];
const IPS = table(IPS_PAIRS);
const IPS_SIZES = IPS_PAIRS.map(([k]) => k);
// Copper tube size (CTS): outside diameter = nominal + 1/8" (ASTM B88 water
// tube, B306 DWV); CTS CPVC (D2846) and PEX (F876) use it as well.
const CTS_SIZES = ['1/4', '3/8', '1/2', '3/4', '1', '1-1/4', '1-1/2', '2', '2-1/2', '3', '3-1/2', '4', '5', '6', '8', '10', '12'];
const inch = (s) => {
  const m = String(s).match(/^(\d+)(?:-(\d+)\/(\d+))?$|^(\d+)\/(\d+)$/);
  if (!m) return null;
  return m[4] ? Number(m[4]) / Number(m[5]) : Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
};
const CTS = table(CTS_SIZES.map((s) => [s, inch(s) + 0.125]));
// ACR tube for refrigerant (ASTM B280) is named by its outside diameter.
const ACR_SIZES = ['1/4', '3/8', '1/2', '5/8', '3/4', '7/8', '1-1/8', '1-3/8', '1-5/8', '2-1/8', '2-5/8', '3-1/8', '3-5/8', '4-1/8'];
const ACR = table(ACR_SIZES.map((s) => [s, inch(s)]));
// Cast iron soil pipe: hubless (CISPI 301, ASTM A888) and the barrel of
// service-weight hub-and-spigot pipe (ASTM A74). Nominal values.
const CI_NOHUB = table([['1-1/2', 1.90], ['2', 2.35], ['3', 3.35], ['4', 4.38], ['5', 5.30], ['6', 6.30], ['8', 8.38],
  ['10', 10.56], ['12', 12.50], ['15', 15.88]]);
const CI_HUB = table([['2', 2.30], ['3', 3.30], ['4', 4.30], ['5', 5.30], ['6', 6.30], ['8', 8.38], ['10', 10.50],
  ['12', 12.50], ['15', 15.88]]);
// Ductile iron pipe (AWWA C151).
const DI = table([['3', 3.96], ['4', 4.80], ['6', 6.90], ['8', 9.05], ['10', 11.10], ['12', 13.20], ['14', 15.30],
  ['16', 17.40], ['18', 19.50], ['20', 21.60], ['24', 25.80]]);

const from = (a, b) => IPS_SIZES.slice(IPS_SIZES.indexOf(a), IPS_SIZES.indexOf(b) + 1);
const ctsFrom = (a, b) => CTS_SIZES.slice(CTS_SIZES.indexOf(a), CTS_SIZES.indexOf(b) + 1);

// Horizontal hanger spacing (ft), after IPC Table 308.5: a fixed figure, or
// [up to this size (in), ft below or at it, ft above it].
const COPPER_HANG = [1.25, 6, 10];
const CPVC_HANG = [1, 3, 4];
const PEX_HANG = [1, 32 / 12, 4];

/**
 * Pipe materials: label, outside diameters by nominal size, hanger spacing
 * and elbow centre-line radius as a multiple of the outside diameter (long
 * radius 1.5 for welded and fused pipe, about 1 for solder, solvent and
 * no-hub fittings).
 */
export const PIPE_MATERIALS = Object.freeze({
  'CU-K': { label: 'Copper K', od: CTS, hangFt: COPPER_HANG, radius: 1 },
  'CU-L': { label: 'Copper L', od: CTS, hangFt: COPPER_HANG, radius: 1 },
  'CU-M': { label: 'Copper M', od: CTS, hangFt: COPPER_HANG, radius: 1 },
  'CU-DWV': { label: 'Copper DWV', od: pick(CTS, ctsFrom('1-1/4', '8')), hangFt: COPPER_HANG, radius: 1 },
  'CU-ACR': { label: 'Copper ACR', od: ACR, hangFt: [1.375, 6, 10], radius: 1, byOd: true },
  STL40: { label: 'Steel Sch 40', od: pick(IPS, from('1/8', '24')), hangFt: 12, radius: 1.5 },
  STL80: { label: 'Steel Sch 80', od: pick(IPS, from('1/8', '24')), hangFt: 12, radius: 1.5 },
  SS: { label: 'Stainless steel', od: pick(IPS, from('1/2', '12')), hangFt: 10, radius: 1.5 },
  PVC40: { label: 'PVC Sch 40', od: pick(IPS, from('1/2', '12')), hangFt: 4, radius: 1 },
  PVC80: { label: 'PVC Sch 80', od: pick(IPS, from('1/2', '12')), hangFt: 4, radius: 1 },
  'PVC-DWV': { label: 'PVC DWV', od: pick(IPS, ['1-1/4', '1-1/2', '2', '3', '4', '6', '8', '10', '12']), hangFt: 4, radius: 1 },
  CPVC: { label: 'CPVC (CTS)', od: pick(CTS, ctsFrom('1/2', '2')), hangFt: CPVC_HANG, radius: 1 },
  CPVC80: { label: 'CPVC Sch 80', od: pick(IPS, from('1/2', '8')), hangFt: CPVC_HANG, radius: 1 },
  PEX: { label: 'PEX', od: pick(CTS, ctsFrom('3/8', '3')), hangFt: PEX_HANG, radius: 1 },
  'CI-NH': { label: 'Cast iron no-hub', od: CI_NOHUB, hangFt: 5, radius: 1 },
  'CI-HUB': { label: 'Cast iron hub', od: CI_HUB, hangFt: 5, radius: 1 },
  DI: { label: 'Ductile iron', od: DI, hangFt: 20, radius: 1.5 },
  HDPE: { label: 'HDPE', od: pick(IPS, from('1/2', '24')), hangFt: 4, radius: 1.5 },
});
export const PIPE_MATERIAL_IDS = Object.freeze(Object.keys(PIPE_MATERIALS));

/** Nominal sizes a material comes in, smallest first. */
export function pipeSizes(material) {
  const m = PIPE_MATERIALS[material];
  return m ? Object.keys(m.od).sort((a, b) => inch(a) - inch(b)) : [];
}

/** Outside diameter (in) of a pipe, or null. */
export function pipeOD(material, size) {
  return PIPE_MATERIALS[material]?.od[String(size)] ?? null;
}

/** Hanger spacing (ft) of a material at a nominal size. */
export function pipeHangerFt(material, size) {
  const h = PIPE_MATERIALS[material]?.hangFt;
  if (typeof h === 'number') return h;
  if (Array.isArray(h)) return (inch(size) ?? 0) <= h[0] + 1e-9 ? h[1] : h[2];
  return 10;
}

/** Elbow centre-line radius (in) of a pipe: the material's factor × the outside diameter. */
export function pipeElbowRadiusIn(material, size) {
  const od = pipeOD(material, size);
  return od ? od * (PIPE_MATERIALS[material]?.radius || 1) : 0;
}

/** Insulation thicknesses (in) offered. */
export const INSULATION_THICKNESSES = Object.freeze([0.5, 1, 1.5, 2, 2.5, 3]);

/** Common drain slopes in inches per foot (1/8, 1/4, 1/2). */
export const DRAIN_SLOPES_IN_FT = Object.freeze([0.125, 0.25, 0.5]);
