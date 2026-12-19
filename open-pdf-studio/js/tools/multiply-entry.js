// The Multiply dialog's offset fields without the UI: what a field shows
// when the unit is switched between the sheet's unit and page points, and
// the page points that are applied.
//
// A typed offset is never rounded by a switch: 1000.1234 mm shown in page
// points is the whole number of points, and switching back gives the typed
// 1000.1234 again, not 1000.125 (the three decimals a switch kept before).
// While the text a switch produced is not edited, what is applied is the
// offset as it was typed, in the unit it was typed in. Every conversion is
// whole-number arithmetic on the typed digits, rounded once
// (core/typed-decimal.js).

import { ratioToDouble, readDecimal } from '../core/typed-decimal.js';

/** A typed number: a comma counts as the decimal point; NaN when it is none. */
export const typedOffsetNumber = (v) => Number(String(v ?? '').trim().replace(',', '.'));

// A finite double as the fraction of whole numbers it is exactly.
function doubleRatio(x) {
  if (!Number.isFinite(x) || !(x > 0)) return null;
  let d = 1n;
  let v = x;
  while (!Number.isInteger(v)) { v *= 2; d *= 2n; }
  return { n: BigInt(v), d };
}

// Signed decimal text as { negative, n, d }, or null.
function readSigned(text) {
  const s = String(text ?? '').trim();
  const negative = s.startsWith('-');
  const r = readDecimal(s.replace(/^[+-]/, ''));
  return r ? { negative, ...r } : null;
}

/** text x num / den, text a typed decimal and num, den doubles: rounded once. NaN when the text is no number. */
function scaled(text, num, den) {
  const r = readSigned(text);
  const a = doubleRatio(num);
  const b = doubleRatio(den);
  if (!r || !a || !b) return NaN;
  const value = ratioToDouble(r.n * a.n * b.d, r.d * a.d * b.n);
  return r.negative ? -value : value;
}

/**
 * An offset field: its text, and after a unit switch the text it had before
 * (`back`), so switching back restores what was typed exactly.
 * @typedef {{text:string, back:{text:string, unit:string, perUnit:number, shown:string}|null}} OffsetField
 */

/** @returns {OffsetField} */
export function offsetField(text) {
  return { text: String(text ?? ''), back: null };
}

/** The field after the user typed: what a switch remembered no longer applies. */
export function typedOffsetField(field, text) {
  const next = String(text ?? '');
  return { text: next, back: field.back && next === field.back.shown ? field.back : null };
}

/**
 * The field after the unit switches from `from` to `to`.
 * @param {OffsetField} field
 * @param {{unit:string, perUnit:number}} from  page points per unit of the unit shown now
 * @param {{unit:string, perUnit:number}} to
 * @returns {OffsetField}
 */
export function switchedOffsetField(field, from, to) {
  if (from.unit === to.unit) return field;
  // Back to the unit the text was typed in, untouched since: that text.
  if (field.back && field.back.unit === to.unit && field.text === field.back.shown) {
    return { text: field.back.text, back: null };
  }
  // Untouched since an earlier switch: convert what was typed, not what was shown.
  const source = field.back && field.text === field.back.shown
    ? { text: field.back.text, unit: field.back.unit, perUnit: field.back.perUnit }
    : { text: field.text, unit: from.unit, perUnit: from.perUnit };
  const value = scaled(source.text, source.perUnit, to.perUnit);
  if (!Number.isFinite(value)) return { text: field.text, back: null };
  // String() of a number reads back as the same number: nothing is cut off.
  const shown = String(value);
  return { text: shown, back: { ...source, shown } };
}

/**
 * The page points a field applies, shown in `unit` (`perUnit` page points
 * each): the offset as it was typed while the text a switch produced is
 * untouched (typed 3044.707 pt, switched to the sheet's unit: 3044.707 pt,
 * not the shown value converted back, one unit in the last place off in one
 * case in ten), else the text in the unit shown. NaN when it is no number.
 */
export function appliedOffsetPoints(field, unit, perUnit) {
  const typed = field.back && field.text === field.back.shown;
  return typed ? scaled(field.back.text, field.back.perUnit, 1) : scaled(field.text, perUnit, 1);
}
