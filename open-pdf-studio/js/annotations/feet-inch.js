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
// A field that is in feet may also ask for the site shorthand of two bare
// numbers (`bare`): 12 6 is 12'-6" and 12 6 1/2 is 12'-6 1/2". Whole feet,
// then inches of one or two digits under 12 with no leading zero, nothing
// else: 1 000 and 12 006 are numbers written with a space, not lengths, and
// 6 1/2 alone stays refused. Where a space separates two coordinates (a
// length typed while drawing) the shorthand is not asked for.
//
// What is refused rather than guessed: a minus before a length without feet
// (-6" is not 6"; a field that takes a negative reads the sign itself).
// A field a person types a size into also refuses (`strict`) inches of 12 or
// more behind feet (12' 13") and a fraction of one or more behind whole
// inches (1 3/2"): typed, they are slips. Text read from a drawing keeps
// them (0'12 on a sheet is twelve inches), so nothing refuses them unasked.
// A fraction is read as written: 11/16" is
// eleven sixteenths (it was read as 1 and 1/16), so whole inches and their
// fraction need the space between them (6 1/2").
//
// Besides the inches as a double the answer holds them as a fraction of
// whole numbers (`exact`), for a conversion without rounding on the way
// (core/typed-decimal.js).

import { readDecimal, addRatio } from '../core/typed-decimal.js';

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
    // Whole inches and a fraction are two numbers with a space between them
    // (6 1/2); a fraction alone is one number (11/16). Without that, 11/16
    // was read as 1 and 1/16.
    const inches = String.raw`(?:${n}(?:\s+(\d+)\/(\d+))?|(\d+)\/(\d+))`;
    PATTERNS.set(key, new RegExp(String.raw`^(?:${n}\s*${foot})?\s*-?\s*(?:${inches}?\s*(${inch})?)?$`, 'i'));
  }
  return PATTERNS.get(key);
}

const toNumber = (s) => parseFloat(String(s).replace(',', '.'));

const BARE = /^(0|[1-9]\d*)\s+(0|[1-9]\d?)(?:\s+(\d+)\/(\d+))?$/;

// `exact` rides along unlisted: the answer prints and compares as before.
const withExact = (answer, exact) => Object.defineProperty(answer, 'exact', { value: exact });

/** 12 6 and 12 6 1/2 as feet and inches, or null. */
function readBare(s) {
  const m = s.match(BARE);
  if (!m) return null;
  const feet = Number(m[1]);
  const whole = Number(m[2]);
  if (whole >= 12) return null;
  let inches = feet * 12 + whole;
  let exact = { n: BigInt(m[1]) * 12n + BigInt(m[2]), d: 1n };
  if (m[3] != null) {
    const num = Number(m[3]);
    const den = Number(m[4]);
    if (!den || num >= den) return null;
    inches += num / den;
    exact = addRatio(exact, { n: BigInt(m[3]), d: BigInt(m[4]) });
  }
  return Number.isFinite(inches) ? withExact({ inches, hasFeet: true, hasInch: true }, exact) : null;
}

/**
 * A typed feet-inch length: { inches, hasFeet, hasInch, exact }, or null when
 * the text is not one. `exact` is the inches as { n, d } of whole numbers.
 * `words`: ft / feet / foot and in / inch / inches count as marks; `comma`:
 * a decimal comma is read as a point; `bare`: two bare numbers are feet and
 * inches (12 6); `strict`: inches of 12 or more behind feet and a fraction
 * of one or more behind whole inches are refused.
 */
export function readFeetInch(text, { words = true, comma = true, bare = false, strict = false } = {}) {
  const s = plainLengthMarks(text).trim();
  if (!s) return null;
  const m = s.match(pattern(words, comma));
  if (!m) return bare ? readBare(s) : null;
  const [, feetRaw, inchRaw, fracAfterNum, fracAfterDen, fracAloneNum, fracAloneDen, inchMark] = m;
  const fracNum = fracAfterNum ?? fracAloneNum;
  const fracDen = fracAfterDen ?? fracAloneDen;
  const hasFeet = feetRaw != null;
  const hasInch = inchRaw != null || fracNum != null;
  if (!hasFeet && !hasInch) return null;
  // Inches alone need their mark: 6 1/2" is a length, 6 1/2 is not.
  if (!hasFeet && !inchMark) return null;
  // The dash joins feet and inches (10'-6"); before inches alone it is a minus.
  if (!hasFeet && s[0] === '-') return null;
  let inches = 0;
  let exact = { n: 0n, d: 1n };
  if (hasFeet) {
    inches += toNumber(feetRaw) * 12;
    const feet = readDecimal(feetRaw);
    exact = { n: feet.n * 12n, d: feet.d };
  }
  if (inchRaw != null) {
    const typed = toNumber(inchRaw);
    if (strict && hasFeet && typed >= 12) return null;
    inches += typed;
    exact = addRatio(exact, readDecimal(inchRaw));
  }
  if (fracNum != null) {
    const den = Number(fracDen);
    if (!den) return null;
    if (strict && inchRaw != null && Number(fracNum) >= den) return null;
    if (strict && hasFeet && inchRaw == null && Number(fracNum) >= den * 12) return null;
    inches += Number(fracNum) / den;
    exact = addRatio(exact, { n: BigInt(fracNum), d: BigInt(fracDen) });
  }
  return Number.isFinite(inches) ? withExact({ inches, hasFeet, hasInch }, exact) : null;
}
