// The one reading of a typed feet-inch length (10'-6 1/2", 10' 6", 10'6,
// 10 ft 6 in, 6"), shared by every field a person types a length into:
// Set Scale and Calibrate (scale-entry.js parseLengthInput, through
// scale-presets.js parseEquationLength), Check Scale, a drawing scale typed
// as 1/4" = 1'-0", the length typed while drawing (tools/coord-invoer.js
// parseFeetInchBuffer) and a measured point's coordinates
// (measured-points.js parseCoord).
//
// Many tablet keyboards commit typographic marks: a right single quotation
// mark for feet (16’) and a double prime or quotation mark for inches (8″);
// European layouts offer an acute accent (16´) where the apostrophe would
// be. They are read as the plain marks, and two feet marks as an inch mark.
// Marks that could be read as something else stay refused: the low marks
// ‚ and „ look like a comma (a decimal comma is read), the grave accent and
// the ditto mark are not feet or inches, and no keyboard commits the
// fullwidth forms for them.
// After a feet mark a bare number is inches (16'-8, 16' 8, 16'8). Inches
// alone still need their mark, so a bare number keeps meaning its unit.

/** The marks a keyboard may commit, as the plain feet and inch marks. */
export function plainLengthMarks(text) {
  return String(text ?? '')
    .replace(/[‘’′´ʹ]/gu, "'")
    .replace(/[“”″ʺ]/gu, '"')
    .replace(/''/gu, '"');
}

const NUM_COMMA = String.raw`(\d+(?:[.,]\d+)?|[.,]\d+)`;
const NUM_POINT = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
const PATTERNS = new Map();

function pattern(words, comma) {
  const key = `${words}${comma}`;
  if (!PATTERNS.has(key)) {
    const n = comma ? NUM_COMMA : NUM_POINT;
    const foot = words ? String.raw`(?:'|ft|feet|foot)` : `'`;
    const inch = words ? String.raw`(?:"|in|inch|inches)` : `"`;
    PATTERNS.set(key, new RegExp(String.raw`^(?:${n}\s*${foot})?\s*-?\s*(?:${n}?(?:\s*(\d+)\/(\d+))?\s*(${inch})?)?$`, 'i'));
  }
  return PATTERNS.get(key);
}

const toNumber = (s) => parseFloat(String(s).replace(',', '.'));

/**
 * A typed feet-inch length: { inches, hasFeet, hasInch }, or null when the
 * text is not one. `words`: ft / feet / foot and in / inch / inches count as
 * marks; `comma`: a decimal comma is read as a point.
 */
export function readFeetInch(text, { words = true, comma = true } = {}) {
  const s = plainLengthMarks(text).trim();
  if (!s) return null;
  const m = s.match(pattern(words, comma));
  if (!m) return null;
  const [, feetRaw, inchRaw, fracNum, fracDen, inchMark] = m;
  const hasFeet = feetRaw != null;
  const hasInch = inchRaw != null || fracNum != null;
  if (!hasFeet && !hasInch) return null;
  // Inches alone need their mark: 6 1/2" is a length, 6 1/2 is not.
  if (!hasFeet && !inchMark) return null;
  let inches = 0;
  if (hasFeet) inches += toNumber(feetRaw) * 12;
  if (inchRaw != null) inches += toNumber(inchRaw);
  if (fracNum != null) {
    const den = Number(fracDen);
    if (!den) return null;
    inches += Number(fracNum) / den;
  }
  return Number.isFinite(inches) ? { inches, hasFeet, hasInch } : null;
}
