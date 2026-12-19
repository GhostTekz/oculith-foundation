// A number as the user typed it into a size or style field.
//
// The fields that store a real number (a font size, a head size, a hatch
// angle) parsed their text with parseInt, so a typed 10.5 was stored as 10.
// typedNumber keeps the fraction: 10.5 stays 10.5, and a comma counts as the
// decimal point (the number pad of many tablets has no point). For whole
// numbers and for text that is no number the answer is what parseInt gave:
// 12 for '12', '12pt' and 12, NaN for '' and 'abc'.

/**
 * @param {unknown} value a number, or the text of a field
 * @returns {number} the typed number, NaN when it is none
 */
export function typedNumber(value) {
  if (typeof value === 'number') return value;
  return Number.parseFloat(String(value ?? '').trim().replace(',', '.'));
}

/**
 * The decimal mark of the user's region ('.' or ','), for reading a typed
 * 1,234: a thousands group where the mark is a point, 1.234 where it is a
 * comma. A point when the region is unknown.
 * @param {string} [locale] a BCP 47 tag; the device's region when left out
 */
export function decimalMark(locale) {
  try {
    const tag = locale || (typeof navigator !== 'undefined' && navigator.language) || undefined;
    const part = new Intl.NumberFormat(tag).formatToParts(1.5).find((x) => x.type === 'decimal');
    return part?.value === ',' ? ',' : '.';
  } catch (_) {
    return '.';
  }
}

/**
 * The decimal mark to read a typed number with in the fields of the editor:
 * '.' where the region's mark is a point (1,234 is then a thousands group
 * and refused), 'either' where it is a comma. The fields show every value
 * with a point in every region, and a number field hands its text over with
 * a point, so where the region's mark is a comma a point has to stay a
 * decimal mark too: refusing 1.234 there would refuse the field's own text.
 */
export function entryDecimalMark(locale) {
  return decimalMark(locale) === ',' ? 'either' : '.';
}
