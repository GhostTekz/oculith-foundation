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
