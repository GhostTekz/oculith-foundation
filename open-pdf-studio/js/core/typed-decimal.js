// A typed decimal number read exactly, and exact arithmetic on it.
//
// A double cannot hold 0.1, so a length converted with doubles is now and
// then one unit in the last place off (0.13 in is 3.3020000000000005 mm that
// way). Here the typed digits stay whole numbers: 0.13 is 13 / 100, a
// conversion multiplies and divides whole numbers, and the one rounding
// happens at the end, to the nearest double (ratioToDouble).
//
// The decimal mark. A comma and a point both read as the decimal mark, with
// one exception: a group of exactly three digits behind the mark that is NOT
// the region's own (1,234 where the region writes 1.234,5 as 1,234.5) is a
// thousands group, and reading it as a decimal would store 1.234 for 1234.
// Such text is refused (isThousandsGroup). 0,125 is no thousands group: a
// group cannot follow a lone 0.

const DECIMAL = /^(\d+)(?:([.,])(\d*))?$|^([.,])(\d+)$/;

/**
 * Is this number text a thousands group for a region whose decimal mark is
 * `decimal` ('.' or ',')? 1,234 and 12,345,678 where the mark is a point;
 * 1.234 where it is a comma. Not 0,125, not 12,5, not 1,2345.
 */
export function isThousandsGroup(text, decimal) {
  const group = decimal === ',' ? '.' : ',';
  const t = String(text ?? '').trim().replace(/^[+-]/, '');
  const parts = t.split(group);
  if (parts.length < 2) return false;
  if (!/^[1-9]\d{0,2}$/.test(parts[0])) return false;
  return parts.slice(1).every((p) => /^\d{3}$/.test(p));
}

/**
 * Unsigned decimal text as whole numbers: { n, d } with the value n / d
 * (BigInt, d a power of ten), or null when the text is no plain decimal.
 * 12, 12.5, 12,5, .5 and 5. are decimals; 1e3, 1/2, 12abc and '' are not.
 */
export function readDecimal(text) {
  const m = DECIMAL.exec(String(text ?? ''));
  if (!m) return null;
  const whole = m[1] ?? '0';
  const frac = m[3] ?? m[5] ?? '';
  return { n: BigInt(whole + frac), d: 10n ** BigInt(frac.length) };
}

const bits = (x) => x.toString(2).length;

/**
 * n / d (positive BigInt) as the nearest double, ties to even: the correctly
 * rounded quotient, whatever the size of n and d. 0 for n = 0.
 */
export function ratioToDouble(n, d) {
  if (n === 0n) return 0;
  // A quotient of 55 or 56 bits, the lowest bit set when anything was cut
  // off: two bits more than a double holds, so its own rounding is the
  // rounding of the exact quotient.
  const shift = 55 - (bits(n) - bits(d));
  let q;
  let rest;
  if (shift >= 0) { q = (n << BigInt(shift)) / d; rest = (n << BigInt(shift)) % d; }
  else { q = n / (d << BigInt(-shift)); rest = n % (d << BigInt(-shift)); }
  if (rest !== 0n) q |= 1n;
  return shift >= 0 ? Number(q) / 2 ** shift : Number(q) * 2 ** -shift;
}

const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };

/** The sum of two fractions { n, d }. */
export function addRatio(a, b) {
  return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
}

/** { n, d } times num / den (BigInt), in lowest terms. */
export function scaleRatio(r, num, den) {
  const n = r.n * num;
  const d = r.d * den;
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}
