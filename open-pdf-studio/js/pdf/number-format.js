// PDF number formats (ISO 32000-1, 12.9.2, NumberFormat dictionaries): the
// decimals a format shows, and the values a written format may hold.
//
// /F says how a value is shown and /D what it is shown to:
//   /F /D (the default)  decimals; /D is 10^n for n places (100, the default, is two)
//   /F /F                a fraction; /D is its denominator (16 for 1/16, the default)
//   /F /R, /F /T         rounded or truncated to a whole number; /D is not used
// The markup model keeps a precision as decimals, 0 to 6 (measurePrecision).
// A /D is never a number of decimals itself: /D 10000 is four places.

import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';

export const MAX_DECIMALS = 6;
// The largest integer PDF readers hold (ISO 32000-1, Annex C): a larger /D is
// written as digits other readers cannot take.
const MAX_PDF_INTEGER = 2147483647;

/** A precision the model and the saver accept: whole decimals, 0 to 6. */
export const isDecimals = (p) => Number.isInteger(p) && p >= 0 && p <= MAX_DECIMALS;

/** A /D a NumberFormat can hold and other readers can read: a whole number from 1 to 2^31 - 1. */
export const isFormatDenominator = (d) => Number.isSafeInteger(d) && d >= 1 && d <= MAX_PDF_INTEGER;

/**
 * The decimals a NumberFormat shows at. A fraction shows at the fewest
 * decimals as fine as it is (1/16 = 0.0625 -> two). Undefined when the format
 * has no usable /D: the caller's default (two, as the spec's defaults /D 100
 * and /D 16 give).
 * @param {{ f?: string, d?: number }} format  f: the /F name without slash
 * @returns {number|undefined}
 */
export function decimalsOfFormat(format) {
  const f = format?.f || 'D';
  if (f === 'R' || f === 'T') return 0;
  const d = format?.d;
  if (!isFormatDenominator(d)) return undefined;
  const places = f === 'F' ? Math.ceil(Math.log10(d) - 1e-9) : Math.round(Math.log10(d));
  return Math.max(0, Math.min(MAX_DECIMALS, places));
}

/** The /D of a decimal format with `p` places: 10^p, for 0 to 6 places only (else two). */
export const decimalDenominator = (p) => 10 ** (isDecimals(p) ? p : 2);

// ── A file's own NumberFormat array, kept through a save ───────────────────
// As plain data on the model (it is cloned and kept in undo): each entry a
// map of key to a number, a boolean, { name } or { text }.

function lookup(context, raw) {
  return raw instanceof PDFRef ? context.lookup(raw) : raw;
}

/**
 * A NumberFormat array as plain entries, or null when it is not one (no
 * array, an entry that is not a dictionary, no positive finite /C).
 * @returns {Array<Record<string, number|boolean|{name:string}|{text:string}>>|null}
 */
export function readFormatArray(context, raw) {
  const arr = lookup(context, raw);
  if (!(arr instanceof PDFArray) || arr.size() === 0) return null;
  const entries = [];
  for (const item of arr.asArray()) {
    const dict = lookup(context, item);
    if (!(dict instanceof PDFDict)) return null;
    const entry = {};
    for (const [key, rawValue] of dict.entries()) {
      const value = lookup(context, rawValue);
      const name = key.decodeText();
      if (value instanceof PDFNumber) entry[name] = value.asNumber();
      else if (value instanceof PDFBool) entry[name] = value.asBoolean();
      else if (value instanceof PDFName) entry[name] = { name: value.decodeText() };
      else if (value instanceof PDFString || value instanceof PDFHexString) entry[name] = { text: value.decodeText() };
    }
    if (!(Number.isFinite(entry.C) && entry.C > 0)) return null;
    entries.push(entry);
  }
  return entries;
}

/** The product of the /C factors of plain entries: the units per PDF unit of the array. */
export function formatArrayFactor(entries) {
  let factor = 1;
  for (const entry of entries) factor *= entry.C;
  return factor;
}

/** The unit an array shows (the /U of its last entry with one). */
export function formatArrayUnit(entries) {
  let unit = '';
  for (const entry of entries) if (typeof entry.U?.text === 'string' && entry.U.text) unit = entry.U.text;
  return unit;
}

/**
 * Plain entries as a NumberFormat array to write. Values are written as read;
 * only one that cannot be written validly changes: a number that is not
 * finite is left out, and so is a /D outside 1 to 2^31 - 1 (the format then
 * takes the spec's default). Null when an entry has no positive finite /C.
 */
export function writeFormatArray(context, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const items = [];
  for (const entry of entries) {
    if (!entry || !(Number.isFinite(entry.C) && entry.C > 0)) return null;
    const dict = context.obj({});
    for (const [name, value] of Object.entries(entry)) {
      if (typeof value === 'number') {
        if (!Number.isFinite(value) || (name === 'D' && !isFormatDenominator(value))) continue;
        dict.set(PDFName.of(name), PDFNumber.of(value));
      } else if (typeof value === 'boolean') dict.set(PDFName.of(name), value ? PDFBool.True : PDFBool.False);
      else if (typeof value?.name === 'string') dict.set(PDFName.of(name), PDFName.of(value.name));
      else if (typeof value?.text === 'string') dict.set(PDFName.of(name), PDFString.of(value.text));
    }
    items.push(dict);
  }
  return context.obj(items);
}
