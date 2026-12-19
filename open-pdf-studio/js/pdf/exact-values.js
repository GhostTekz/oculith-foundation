// A markup's exact values beside its PDF form (/OPS_ExactV1): the numbers of
// its geometry, its point lists (the rings of an area's cut-outs as well)
// and its colours as the model held them, the moment it was made, and the
// few values the PDF form does not carry.
//
// The PDF stores points in page space (y up). Turning a point to page space
// and back (h - y, then h - that) can drop the last bits of a number: a
// vertex at y 120.7 on an 842 pt sheet comes back as 120.70000000000005.
// And a colour comes back from /C in lower case. The saved model must reopen
// with exactly the values it had, so the writer keeps them here, and the
// loader takes each one where the value read from the PDF differs from it
// only by that rounding. A markup that another program moved or recoloured
// differs by more, and keeps what the file says.

import { PDFName, PDFString, PDFHexString } from 'pdf-lib';

export const EXACT_VALUES_KEY = 'OPS_ExactV1';

// Single numbers of a markup's geometry: x, y, width, height, a centre and
// radii, an arc's two angles, and every coordinate named ...X / ...Y
// (startX, leaderEndY, labelX).
const NUMBER_KEY = /^(x|y|width|height|cx|cy|rx|ry|radius|startAngle|endAngle)$|.X$|.Y$/u;
const POINT_LISTS = ['points', 'path'];
// Lists of point lists: the cut-outs and further parts of an area.
const RING_LISTS = ['holes'];
const COLOR_KEYS = ['color', 'strokeColor', 'fillColor', 'textColor', 'labelColor'];
// Values the PDF form does not carry at all, put back only where the loader
// set none: a dimension's extension-line switch, and the measured length in
// page points (only with the geometry back exactly as saved, so a markup
// another program moved never gets a stale length).
const MISSING_KEYS = ['dimExtension'];
const MISSING_WITH_GEOMETRY = ['measurePixels'];
// The moment it was made: /CreationDate holds whole seconds.
const TIME_KEYS = ['createdAt'];
// Rounding of a page-space round trip is a few units in the last place; a
// move by hand or by another program is far larger.
const TOLERANCE = 1e-6;

const isPoint = (p) => !!p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y);
const close = (read, kept) => typeof read === 'number' && Number.isFinite(read) && typeof kept === 'number'
  && Math.abs(read - kept) <= TOLERANCE * Math.max(1, Math.abs(kept));
/** Is `read` the kept number `kept`, but for the rounding of a page-space round trip? */
export const sameToRounding = close;
const isRing = (ring) => Array.isArray(ring) && ring.length > 0 && ring.every(isPoint);
const sameList = (read, kept) => Array.isArray(read) && Array.isArray(kept) && read.length === kept.length
  && read.every((p, i) => isPoint(p) && Array.isArray(kept[i]) && close(p.x, kept[i][0]) && close(p.y, kept[i][1]));

/** The values of `model` worth keeping exactly, or null. */
export function exactValues(model) {
  if (!model || typeof model !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(model)) {
    if (typeof v === 'number' && Number.isFinite(v) && NUMBER_KEY.test(k)) out[k] = v;
  }
  for (const k of POINT_LISTS) {
    const list = model[k];
    if (Array.isArray(list) && list.length && list.every(isPoint)) out[k] = list.map((p) => [p.x, p.y]);
  }
  for (const k of RING_LISTS) {
    // A ring of fewer than three points is not written to the file.
    const rings = Array.isArray(model[k]) ? model[k].filter((ring) => Array.isArray(ring) && ring.length >= 3) : [];
    if (rings.length && rings.every(isRing)) out[k] = rings.map((ring) => ring.map((p) => [p.x, p.y]));
  }
  for (const k of COLOR_KEYS) {
    if (typeof model[k] === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/iu.test(model[k])) out[k] = model[k];
  }
  for (const k of MISSING_KEYS) if (typeof model[k] === 'boolean') out[k] = model[k];
  for (const k of MISSING_WITH_GEOMETRY) if (typeof model[k] === 'number' && Number.isFinite(model[k])) out[k] = model[k];
  for (const k of TIME_KEYS) if (typeof model[k] === 'string' && Number.isFinite(Date.parse(model[k]))) out[k] = model[k];
  return Object.keys(out).length ? out : null;
}

/** Writes /OPS_ExactV1 on `annotDict` for `model` (nothing when it has none). */
export function writeExactValues(annotDict, model) {
  const values = exactValues(model);
  if (!values || typeof annotDict?.set !== 'function') return;
  // JSON writes each number in its shortest exact form.
  annotDict.set(PDFName.of(EXACT_VALUES_KEY), PDFString.of(JSON.stringify(values)));
}

/** The kept values from the dictionary's /OPS_ExactV1 object, or null. */
export function readExactValues(raw) {
  const text = raw instanceof PDFString || raw instanceof PDFHexString ? raw.decodeText() : null;
  if (!text) return null;
  try {
    const values = JSON.parse(text);
    return values && typeof values === 'object' && !Array.isArray(values) ? values : null;
  } catch {
    return null;
  }
}

/**
 * Puts the kept values back on a model read from the PDF, each only where
 * the value read differs from it by rounding alone (a point list as a whole:
 * the same length and every coordinate that close). Returns the model.
 */
export function applyExactValues(model, values) {
  if (!model || !values || typeof values !== 'object') return model;
  // Whether every kept coordinate came back (to rounding) as it was saved.
  let geometrySame = true;
  for (const [k, v] of Object.entries(values)) {
    if (POINT_LISTS.includes(k) || RING_LISTS.includes(k) || COLOR_KEYS.includes(k) || !NUMBER_KEY.test(k)) continue;
    if (close(model[k], v)) model[k] = v;
    else geometrySame = false;
  }
  for (const k of POINT_LISTS) {
    const read = model[k];
    const kept = values[k];
    if (!Array.isArray(kept)) continue;
    if (!Array.isArray(read) || read.length !== kept.length) { geometrySame = false; continue; }
    const same = read.every((p, i) => isPoint(p) && Array.isArray(kept[i]) && close(p.x, kept[i][0]) && close(p.y, kept[i][1]));
    if (same) model[k] = read.map((p, i) => ({ ...p, x: kept[i][0], y: kept[i][1] }));
    else geometrySame = false;
  }
  // The rings of an area as a whole: the same rings, each the same length
  // and every coordinate that close. A point keeps what else it carries
  // (the arc and bulge of a curved edge).
  for (const k of RING_LISTS) {
    const read = model[k];
    const kept = values[k];
    if (!Array.isArray(kept)) continue;
    if (Array.isArray(read) && read.length === kept.length && read.every((ring, i) => sameList(ring, kept[i]))) {
      model[k] = read.map((ring, i) => ring.map((p, j) => ({ ...p, x: kept[i][j][0], y: kept[i][j][1] })));
    } else geometrySame = false;
  }
  for (const k of MISSING_KEYS) if (model[k] === undefined && typeof values[k] === 'boolean') model[k] = values[k];
  for (const k of MISSING_WITH_GEOMETRY) {
    if (geometrySame && model[k] === undefined && typeof values[k] === 'number' && Number.isFinite(values[k])) model[k] = values[k];
  }
  for (const k of TIME_KEYS) {
    const read = Date.parse(model[k]);
    const kept = Date.parse(values[k]);
    if (Number.isFinite(read) && Number.isFinite(kept) && Math.floor(kept / 1000) === Math.floor(read / 1000)) model[k] = values[k];
  }
  for (const k of COLOR_KEYS) {
    const read = model[k];
    const kept = values[k];
    if (typeof read === 'string' && typeof kept === 'string' && read.toLowerCase() === kept.toLowerCase()) model[k] = kept;
  }
  return model;
}
