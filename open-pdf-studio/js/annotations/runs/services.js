// Services (systems) a pipe run carries: abbreviation, name, discipline, the
// material a new run starts with, colour and line type
// (docs/reference/editor/pipe-and-duct-runs.md).
//
// The abbreviations are the common plan abbreviations of the trades. A line
// type is a dash pattern in page points (paper size, independent of the
// drawing scale; [] = solid); a single-line pipe also shows the abbreviation
// in breaks along the line ("—— CW ——"). Pure data, no imports.

const SOLID = Object.freeze([]);
const DASH = Object.freeze([9, 3]);
const SHORT = Object.freeze([4, 2.5]);
const DASH_DOT = Object.freeze([9, 2.5, 1.5, 2.5]);
const DASH_DOT_DOT = Object.freeze([9, 2.5, 1.5, 2.5, 1.5, 2.5]);
const LONG = Object.freeze([18, 3]);

const s = (abbr, name, discipline, material, color, pattern, extra = {}) =>
  Object.freeze({ abbr, name, discipline, material, color, pattern, ...extra });

/**
 * Pipe services. `drain`: a gravity line (slope applies; a branch on it is a
 * wye or a combination wye and eighth bend, not a tee).
 */
export const PIPE_SERVICES = Object.freeze({
  CW: s('CW', 'Domestic cold water', 'plumbing', 'CU-L', '#1971c2', SOLID),
  HW: s('HW', 'Domestic hot water', 'plumbing', 'CU-L', '#e03131', DASH),
  HWR: s('HWR', 'Hot water return', 'plumbing', 'CU-L', '#c2255c', DASH_DOT),
  TW: s('TW', 'Tempered water', 'plumbing', 'CU-L', '#e8590c', DASH_DOT_DOT),
  SAN: s('SAN', 'Sanitary', 'plumbing', 'CI-NH', '#8b5a2b', SOLID, { drain: true }),
  W: s('W', 'Waste', 'plumbing', 'PVC-DWV', '#a0522d', SOLID, { drain: true }),
  V: s('V', 'Vent', 'plumbing', 'PVC-DWV', '#5c940d', SHORT, { vent: true }),
  ST: s('ST', 'Storm', 'plumbing', 'CI-NH', '#0c8599', SOLID, { drain: true }),
  OST: s('OST', 'Overflow storm', 'plumbing', 'CI-NH', '#1098ad', DASH, { drain: true }),
  G: s('G', 'Natural gas', 'plumbing', 'STL40', '#e67700', LONG),
  CA: s('CA', 'Compressed air', 'plumbing', 'CU-L', '#7048e8', DASH),
  CD: s('CD', 'Condensate drain', 'plumbing', 'PVC40', '#868e96', SHORT, { drain: true }),
  FP: s('FP', 'Fire sprinkler', 'fire', 'STL40', '#c92a2a', LONG),
  SP: s('SP', 'Standpipe', 'fire', 'STL40', '#a61e4d', DASH_DOT),
  // Mechanical piping: hydronic and refrigerant (the pipe run model too).
  CHWS: s('CHWS', 'Chilled water supply', 'mechanical', 'STL40', '#1864ab', SOLID),
  CHWR: s('CHWR', 'Chilled water return', 'mechanical', 'STL40', '#4dabf7', DASH),
  HHWS: s('HHWS', 'Heating hot water supply', 'mechanical', 'STL40', '#c92a2a', SOLID),
  HHWR: s('HHWR', 'Heating hot water return', 'mechanical', 'STL40', '#f03e3e', DASH),
  CWS: s('CWS', 'Condenser water supply', 'mechanical', 'STL40', '#087f5b', SOLID),
  CWR: s('CWR', 'Condenser water return', 'mechanical', 'STL40', '#20c997', DASH),
  RS: s('RS', 'Refrigerant suction', 'mechanical', 'CU-ACR', '#5f3dc4', SOLID),
  RL: s('RL', 'Refrigerant liquid', 'mechanical', 'CU-ACR', '#9775fa', SHORT),
});

export const PIPE_SERVICE_IDS = Object.freeze(Object.keys(PIPE_SERVICES));

/**
 * Duct services (air systems). Ducts are drawn double-line; the colour tells
 * the system apart.
 */
export const DUCT_SERVICES = Object.freeze({
  SA: s('SA', 'Supply air', 'mechanical', '', '#1971c2', SOLID),
  RA: s('RA', 'Return air', 'mechanical', '', '#2f9e44', SOLID),
  EA: s('EA', 'Exhaust air', 'mechanical', '', '#c2255c', SOLID),
  OA: s('OA', 'Outside air', 'mechanical', '', '#0c8599', SOLID),
  TA: s('TA', 'Transfer air', 'mechanical', '', '#868e96', SOLID),
});
export const DUCT_SERVICE_IDS = Object.freeze(Object.keys(DUCT_SERVICES));

/** The service of a duct run (SA when unknown). */
export function ductService(id) {
  return DUCT_SERVICES[id] || DUCT_SERVICES.SA;
}

/** The disciplines, in schedule order. */
export const DISCIPLINES = Object.freeze(['electrical', 'plumbing', 'mechanical', 'fire']);

/** The service of a pipe run (CW when unknown). */
export function pipeService(id) {
  return PIPE_SERVICES[id] || PIPE_SERVICES.CW;
}

/** True for a gravity drainage service (slope; wye / combo branches). */
export function isDrainService(id) {
  return PIPE_SERVICES[id]?.drain === true;
}
