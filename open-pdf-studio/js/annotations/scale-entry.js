// Scale entry: the pure rules behind Calibrate, Set Scale, the scale region
// dialog and the status-bar scale indicator. No app state, so node can test
// every rule that turns typed text into a physical calibration.
//
// PDF user space is 1/72 inch on paper. A drawing at 1:N shows one real unit
// as (72 * inchesPerUnit / N) points.

import { $RAW } from 'solid-js/store';
import { geldigeDocumentSchaal, schaalOpPunt, paginaSchaal, paginaGewist, schaalMetBronUitBronnen, verzamelSchaalBronnen } from './schaal-op-punt.js';
import { INCHES_PER_UNIT, ratioPointsPerUnit } from './scale-string.js';
import { readFeetInch, plainLengthMarks } from './feet-inch.js';
import { readDecimal, ratioToDouble, scaleRatio, isThousandsGroup } from '../core/typed-decimal.js';
import { decimalMark, entryDecimalMark } from '../core/typed-number.js';

export const SCALE_UNITS = ['mm', 'cm', 'm', 'in', 'ft'];

export { INCHES_PER_UNIT } from './scale-string.js';

/**
 * PDF points per real unit for a 1:N drawing scale.
 * 1:48 in ft (1/4" = 1'-0") gives 18 pt per foot.
 * @param {number} denominator N of 1:N
 * @param {string} unit one of SCALE_UNITS
 * @returns {number|null}
 */
export function ratioPixelsPerUnit(denominator, unit) {
  return ratioPointsPerUnit(denominator, unit);
}

/**
 * The 1:N denominator that a points-per-unit calibration is equivalent to.
 * @returns {number|null}
 */
export function ratioFromPixelsPerUnit(pixelsPerUnit, unit) {
  const inches = INCHES_PER_UNIT[unit];
  if (!inches || !Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0) return null;
  const n = (72 * inches) / pixelsPerUnit;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** "1:100", "1:53.4" — whole numbers when the ratio is (nearly) whole. */
export function formatRatio(denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return '';
  const rounded = Math.round(denominator);
  if (Math.abs(denominator - rounded) < 0.005 * Math.max(1, rounded) && rounded >= 1) {
    return `1:${rounded}`;
  }
  return `1:${Number(denominator.toPrecision(4))}`;
}

const NUM = String.raw`(\d+(?:[.,]\d+)?|[.,]\d+)`;
const toNumber = (s) => parseFloat(String(s).replace(',', '.'));

// Imperial lengths: 10'-6", 10' 6", 10'6, 10', 6", 10'-6 1/2", 10 ft 6 in,
// with the typographic marks tablet keyboards commit (feet-inch.js).
const parseFeetInch = (text) => readFeetInch(text);

const UNIT_ALIASES = {
  mm: 'mm', millimeter: 'mm', millimeters: 'mm', millimetre: 'mm', millimetres: 'mm',
  cm: 'cm', centimeter: 'cm', centimeters: 'cm', centimetre: 'cm', centimetres: 'cm',
  m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm',
};

/**
 * Parse a typed real-world length. Metric values take an optional unit
 * (mm/cm/m, else fallbackUnit). Imperial values accept feet-inch notation;
 * when the current unit is ft or in the result is in that unit, otherwise in
 * feet (or inches when only inches were typed).
 * Only the five supported measurement units are ever returned.
 * A thousands group (1,250 where the region writes a decimal point) is
 * refused, as in the other length fields: it was read as 1.25.
 * @param {string} input
 * @param {string} fallbackUnit
 * @param {{decimal?: string}} [options] core/typed-number.js entryDecimalMark
 * @returns {{value:number, unit:string} | null}
 */
export function parseLengthInput(input, fallbackUnit = 'mm', { decimal = entryDecimalMark() } = {}) {
  const text = String(input ?? '').trim();
  if (!text || hasThousandsGroup(text, { decimal })) return null;
  const fallback = SCALE_UNITS.includes(fallbackUnit) ? fallbackUnit : 'mm';

  let value;
  let unit;
  const metric = text.match(new RegExp(String.raw`^${NUM}\s*([a-z]+)?$`, 'i'));
  if (metric && (!metric[2] || Object.hasOwn(UNIT_ALIASES, metric[2].toLowerCase()))) {
    value = toNumber(metric[1]);
    unit = metric[2] ? UNIT_ALIASES[metric[2].toLowerCase()] : fallback;
  } else {
    const imperial = parseFeetInch(text);
    if (!imperial) return null;
    if (fallback === 'in' || fallback === 'ft') unit = fallback;
    else unit = imperial.hasFeet ? 'ft' : 'in';
    value = unit === 'ft' ? imperial.inches / 12 : imperial.inches;
  }
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit };
}

/** Does a typed length hold a number the region reads as a thousands group? */
export function hasThousandsGroup(text, { decimal = entryDecimalMark() } = {}) {
  return decimal !== 'either' && (String(text ?? '').match(NUMBER_TOKEN) || []).some((token) => isThousandsGroup(token, decimal));
}

// Each unit in tenths of a millimetre: whole numbers, so a conversion is one
// exact multiplication and one division of whole numbers.
export const TENTH_MM = Object.freeze({ mm: 10n, cm: 100n, m: 10000n, in: 254n, ft: 3048n });
const UNIT_WORDS = { ...UNIT_ALIASES, in: 'in', inch: 'in', inches: 'in', ft: 'ft', foot: 'ft', feet: 'ft' };
const NUMBER_TOKEN = /\d[\d.,]*|[.,]\d+/g;

/**
 * A length typed into a field that is in `unit`, as a number in that unit,
 * or null when the text is not a length (nothing is read from a part of it).
 * The one reading of the properties' length fields: a bare number is in the
 * field's unit; feet and inches (12' 6", 12'-6", 12.5', 150", 1 1/2",
 * 12' 6 1/2") and a metric length with its unit (3.2 m, 3200 mm) are
 * converted; a field in feet also takes 12 6. A field in page points, or in
 * a unit a measurement cannot use, takes a bare number (or one with that
 * unit after it) only.
 *
 * The answer is the correctly rounded double of the typed length: the typed
 * digits and the conversion are whole-number arithmetic, rounded once
 * (core/typed-decimal.js). 0.10' in a field in feet is exactly 0.1, and
 * 0.13 in is 3.302 mm.
 *
 * `decimal`: the user's decimal mark, '.' or ','. A thousands group written
 * with the other mark (1,234 where the mark is a point) is refused, never
 * read as 1.234; 'either' reads both marks as decimals.
 * `zero`: also take a length of 0 (a coordinate).
 * @returns {number|null} positive (or 0 with `zero`), in `unit`
 */
export function parseLengthInUnit(input, unit, { decimal = decimalMark(), zero = false } = {}) {
  const exact = readLengthExact(input, unit, decimal);
  if (!exact || (exact.n === 0n && !zero)) return null;
  const value = ratioToDouble(exact.n, exact.d);
  return Number.isFinite(value) ? value : null;
}

/**
 * The typed length as a fraction { n, d } of whole numbers in `unit`, or null.
 * `strict` (feet-inch.js): on for the typed size fields; a scale equation, a
 * typed ratio and a length typed while drawing read feet and inches as before.
 */
export function readLengthExact(input, unit, decimal, { strict = true } = {}) {
  const text = plainLengthMarks(String(input ?? '').trim()).replace(/^\+\s*/, '');
  if (!text) return null;
  if (decimal !== 'either') {
    for (const token of text.match(NUMBER_TOKEN) || []) if (isThousandsGroup(token, decimal)) return null;
  }
  // A number, with a unit word after it or not.
  const plain = text.match(/^(\d+(?:[.,]\d*)?|[.,]\d+)\s*([a-z]+)?$/i);
  if (plain) {
    const word = plain[2]?.toLowerCase();
    const value = readDecimal(plain[1]);
    if (!word || word === unit) return value;
    if (!Object.hasOwn(UNIT_WORDS, word)) return null;
    const typedUnit = UNIT_WORDS[word];
    if (typedUnit === unit) return value;
    if (!Object.hasOwn(TENTH_MM, unit)) return null;
    return scaleRatio(value, TENTH_MM[typedUnit], TENTH_MM[unit]);
  }
  if (!Object.hasOwn(TENTH_MM, unit)) return null;
  const imperial = readFeetInch(text, { bare: unit === 'ft', strict });
  if (!imperial) return null;
  return scaleRatio(imperial.exact, TENTH_MM.in, TENTH_MM[unit]);
}

/**
 * A drawing scale typed by the user as the fraction { n, d } of whole
 * numbers its denominator N is, or null. Accepts "1:N", "1/N" and
 * architectural scales such as 1/4" = 1'-0" (= 1:48). Any other ratio
 * (2:1, 1:0, text) is rejected rather than replaced by a default.
 * The typed digits stay whole numbers (core/typed-decimal.js), so
 * 1 cm = 1 m is 100 and 3/32" = 1' is 128, not a double next to it.
 * `decimal`: the mark typed numbers are read with (entryDecimalMark): a
 * thousands group written with the other mark (1:1,000) is refused, never
 * read as 1:1; 1:0,125 is a decimal.
 */
export function ratioInputExact(input, { decimal = entryDecimalMark() } = {}) {
  const text = plainLengthMarks(String(input ?? '').trim());
  if (!text) return null;
  const eq = text.indexOf('=');
  if (eq !== -1) {
    // Both sides in inches: a bare paper number is inches, a bare real one feet.
    const paper = readLengthExact(text.slice(0, eq), 'in', decimal, { strict: false });
    const realFeet = readLengthExact(text.slice(eq + 1), 'ft', decimal, { strict: false });
    if (!paper || !realFeet || paper.n === 0n || realFeet.n === 0n) return null;
    return scaleRatio({ n: realFeet.n * paper.d, d: realFeet.d * paper.n }, 12n, 1n);
  }
  const m = text.replace(/\s+/g, '').match(new RegExp(String.raw`^${NUM}[:/]${NUM}$`));
  if (!m) return null;
  if (decimal !== 'either' && (isThousandsGroup(m[1], decimal) || isThousandsGroup(m[2], decimal))) return null;
  const a = readDecimal(m[1]);
  const b = readDecimal(m[2]);
  if (!a || !b || a.n !== a.d || b.n === 0n) return null;
  return scaleRatio(b, 1n, 1n);
}

/**
 * Parse a drawing scale typed by the user (ratioInputExact) as the nearest
 * double of its denominator.
 * @returns {number|null} the denominator N
 */
export function parseRatioInput(input, options) {
  const exact = ratioInputExact(input, options);
  if (!exact) return null;
  const n = ratioToDouble(exact.n, exact.d);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** "1:N" for valid input, null otherwise. */
export function normalizeRatioInput(input) {
  const n = parseRatioInput(input);
  return n == null ? null : `1:${Number(n.toPrecision(6))}`;
}

/**
 * The scale that applies to a page as a whole, for the status bar: the page
 * scale (doc.pageScales, else a full-page PDF /VP), a scale bar, the
 * document fallback. Regions, viewports and PDF viewports smaller than the
 * page are point-specific; they are only reported as present (`regions`),
 * never as the page scale. A page whose scale was cleared reads as its
 * measurements do: no document and no legacy global scale.
 * @param {object|null} doc
 * @param {number} pageNum
 * @param {object|null} [legacyScale] state.preferences.measureScale
 * @returns {{kind:'set', ratio:string, unit:string, method:string, regions:boolean}
 *   | {kind:'detected', ratio:string, regions:boolean}
 *   | {kind:'none', regions:boolean} | null}
 */
export function pageScaleStatus(doc, pageNum, legacyScale = null) {
  if (!doc) return null;
  // The length through the store (a markup added or removed counts), the
  // scan over the raw array: through the store it touched every markup's
  // proxy, and this runs for the status bar on every change.
  const tracked = Array.isArray(doc.annotations) ? doc.annotations : [];
  void tracked.length;
  const annotations = tracked[$RAW] || tracked;
  const regions = annotations.some(a => a.page === pageNum
    && (a.type === 'scaleRegion' || a.type === 'viewport'))
    || (Array.isArray(doc.pdfViewports?.[pageNum])
      && doc.pdfViewports[pageNum].some(v => v.paginaSchaal !== true));

  // NaN coordinates: no point-bound source matches, the page-wide order stays.
  let scale = schaalOpPunt(doc, pageNum, NaN, NaN);
  let method = scale?.method;
  if (scale && method === 'document') method = doc.measureScale?.method || 'document';
  let source = null;
  if (scale && method === 'page') {
    const own = paginaSchaal(doc, pageNum);
    method = own?.method || 'page';
    source = own?.source || null;
  }
  // A page whose scale the user cleared is uncalibrated for its measurements
  // (measurement.js getMeasureScale): the old global scale does not apply.
  if (!scale && !paginaGewist(doc, pageNum)) {
    const legacy = geldigeDocumentSchaal(legacyScale);
    if (legacy) { scale = legacy; method = 'preference'; }
  }
  // Scale proposals read from this page (scale-proposals.js): only a
  // suggestion until the user applies them.
  const entry = doc.scaleProposals?.[pageNum];
  const pendingPage = entry?.pageScale?.status === 'pending' ? entry.pageScale : null;
  const pendingViews = (entry?.views || []).filter(v => v?.status === 'pending');
  if (scale) {
    const status = {
      kind: 'set',
      ratio: formatRatio(ratioFromPixelsPerUnit(scale.pixelsPerUnit, scale.unit)),
      unit: scale.unit,
      method,
      regions,
    };
    if (typeof source === 'string' && source) status.source = source;
    if (pendingViews.length) status.pendingViews = pendingViews.length;
    return status;
  }
  if (entry) {
    if (pendingPage || pendingViews.length) {
      const first = pendingPage || pendingViews[0];
      return {
        kind: 'detected', ratio: pendingPage ? formatRatio(pendingPage.ratio) : '', regions,
        views: pendingViews.length, sourceText: first.sourceText || first.text || '',
        source: first.source, title: first.title || '', confidence: first.confidence,
      };
    }
    return { kind: 'none', regions };
  }
  const detected = Number(doc.detectedScale?.ratio);
  if (Number.isFinite(detected) && detected > 0) {
    return { kind: 'detected', ratio: formatRatio(detected), regions };
  }
  return { kind: 'none', regions };
}

/**
 * The level that gives pageScaleStatus its scale, as a tag of
 * scale-source.js: the page-wide order (no point, so no region or
 * viewport), then the old global preference, else 'none'. Null without a
 * document.
 * @param {object|null} doc
 * @param {number} pageNum
 * @param {object|null} [legacyScale] state.preferences.measureScale
 */
export function pageScaleSource(doc, pageNum, legacyScale = null) {
  if (!doc) return null;
  const tracked = Array.isArray(doc.annotations) ? doc.annotations : [];
  void tracked.length;
  const found = schaalMetBronUitBronnen(verzamelSchaalBronnen(doc), doc, pageNum, NaN, NaN);
  if (found) return found.level;
  return geldigeDocumentSchaal(legacyScale) ? 'preference' : 'none';
}
