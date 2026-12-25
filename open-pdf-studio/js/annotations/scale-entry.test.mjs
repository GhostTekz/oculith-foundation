// Scale entry rules: ratio math, typed lengths and ratios, and the page scale
// the status bar reports. Wrong math here turns every takeoff on a sheet into
// a wrong physical quantity, so the expected values are worked out by hand.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ratioPixelsPerUnit, ratioFromPixelsPerUnit, formatRatio,
  parseLengthInput, parseLengthInUnit, parseRatioInput, normalizeRatioInput, pageScaleStatus,
} from './scale-entry.js';
import { readFeetInch } from './feet-inch.js';
import { readDecimal, ratioToDouble, isThousandsGroup } from '../core/typed-decimal.js';

const near = (actual, expected, msg) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${msg ?? ''} ${actual} != ${expected}`);

test('1:48 in feet is 18 pt per foot (1/4" = 1\'-0")', () => {
  // 1 ft real = 12/48 in = 0.25 in on paper = 18 pt.
  near(ratioPixelsPerUnit(48, 'ft'), 18);
  near(ratioPixelsPerUnit(parseRatioInput('1/4" = 1\'-0"'), 'ft'), 18);
  // 1/8" = 1'-0" is 1:96 → 9 pt per foot; 1" = 10' is 1:120 → 7.2 pt per foot.
  near(ratioPixelsPerUnit(parseRatioInput('1/8"=1\'-0"'), 'ft'), 9);
  near(ratioPixelsPerUnit(parseRatioInput('1" = 10\''), 'ft'), 7.2);
});

test('ratio math in every supported unit', () => {
  // 1:48 in inches: 1 in real = 1/48 in paper = 1.5 pt.
  near(ratioPixelsPerUnit(48, 'in'), 1.5);
  // 1:100 metric: 1 m real = 10 mm paper = 720/25.4 pt.
  near(ratioPixelsPerUnit(100, 'mm'), 72 / 25.4 / 100);
  near(ratioPixelsPerUnit(100, 'cm'), 72 / 2.54 / 100);
  near(ratioPixelsPerUnit(100, 'm'), 720 / 25.4);
  // The same scale gives the same length in every unit: 1 ft = 304.8 mm.
  near(ratioPixelsPerUnit(50, 'ft') / ratioPixelsPerUnit(50, 'mm'), 304.8, 'ft/mm');
  assert.equal(ratioPixelsPerUnit(100, 'yd'), null);
  assert.equal(ratioPixelsPerUnit(0, 'mm'), null);
  assert.equal(ratioPixelsPerUnit(-5, 'mm'), null);
  for (const unit of ['mm', 'cm', 'm', 'in', 'ft']) {
    near(ratioFromPixelsPerUnit(ratioPixelsPerUnit(75, unit), unit), 75, unit);
  }
});

test('ratio display', () => {
  assert.equal(formatRatio(100), '1:100');
  assert.equal(formatRatio(99.9999), '1:100');
  assert.equal(formatRatio(53.42), '1:53.42');
  assert.equal(formatRatio(NaN), '');
});

test('feet-inch input for ft and in', () => {
  assert.deepEqual(parseLengthInput('10\'-6"', 'ft'), { value: 10.5, unit: 'ft' });
  assert.deepEqual(parseLengthInput('10\' 6"', 'ft'), { value: 10.5, unit: 'ft' });
  assert.deepEqual(parseLengthInput('10\'', 'ft'), { value: 10, unit: 'ft' });
  assert.deepEqual(parseLengthInput('6"', 'ft'), { value: 0.5, unit: 'ft' });
  assert.deepEqual(parseLengthInput('10\'-6"', 'in'), { value: 126, unit: 'in' });
  assert.deepEqual(parseLengthInput('6"', 'in'), { value: 6, unit: 'in' });
  assert.deepEqual(parseLengthInput('10\'-6 1/2"', 'in'), { value: 126.5, unit: 'in' });
  assert.deepEqual(parseLengthInput('10 ft 6 in', 'ft'), { value: 10.5, unit: 'ft' });
  // Typed imperial while the document is metric switches to feet/inches.
  assert.deepEqual(parseLengthInput('10\'-6"', 'mm'), { value: 10.5, unit: 'ft' });
  assert.deepEqual(parseLengthInput('6"', 'mm'), { value: 6, unit: 'in' });
});

test('metric and bare input', () => {
  assert.deepEqual(parseLengthInput('12.3m', 'mm'), { value: 12.3, unit: 'm' });
  assert.deepEqual(parseLengthInput('100 mm', 'ft'), { value: 100, unit: 'mm' });
  assert.deepEqual(parseLengthInput('12,5 cm', 'mm'), { value: 12.5, unit: 'cm' });
  assert.deepEqual(parseLengthInput('25', 'ft'), { value: 25, unit: 'ft' });
});

test('units the measurements cannot use, zero and junk are rejected', () => {
  for (const bad of ['5 km', '3 yd', '2 mi', '12 constructor', '10 px', '0', '0 m', '', '  ', 'abc', '-3 m', '10\'-x"']) {
    assert.equal(parseLengthInput(bad, 'mm'), null, bad);
  }
});

test('only 1:N ratios are accepted', () => {
  assert.equal(normalizeRatioInput('1:100'), '1:100');
  assert.equal(normalizeRatioInput(' 1 : 75 '), '1:75');
  assert.equal(normalizeRatioInput('1/50'), '1:50');
  assert.equal(normalizeRatioInput('1:53,42'), '1:53.42');
  assert.equal(normalizeRatioInput('1/4" = 1\'-0"'), '1:48');
  for (const bad of ['2:1', '1:0', '0:5', '1:', ':100', 'abc', '', '100', '1:-5', '3:100']) {
    assert.equal(normalizeRatioInput(bad), null, bad);
  }
});

test('page scale status: not set, detected, document, regions', () => {
  assert.equal(pageScaleStatus(null, 1), null);
  assert.deepEqual(pageScaleStatus({ annotations: [] }, 1), { kind: 'none', regions: false });

  // A detected title-block scale is only a suggestion, never a calibration.
  assert.deepEqual(pageScaleStatus({ annotations: [], detectedScale: { ratio: 100 } }, 1),
    { kind: 'detected', ratio: '1:100', regions: false });

  const doc = {
    measureScale: { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio' },
    detectedScale: { ratio: 100 },
    annotations: [{ type: 'scaleRegion', page: 2, x: 0, y: 0, width: 10, height: 10,
      scaleString: '1:20', units: 'mm' }],
  };
  assert.deepEqual(pageScaleStatus(doc, 1),
    { kind: 'set', ratio: '1:48', unit: 'ft', method: 'ratio', regions: false });
  assert.equal(pageScaleStatus(doc, 2).regions, true);
  assert.equal(pageScaleStatus(doc, 2).ratio, '1:48', 'a region never becomes the page scale');

  // Unsupported units stay uncalibrated.
  assert.equal(pageScaleStatus({ measureScale: { pixelsPerUnit: 2, unit: 'yd' }, annotations: [] }, 1).kind, 'none');
  // The legacy preference scale is reported as such.
  assert.equal(pageScaleStatus({ annotations: [] }, 1, { pixelsPerUnit: 72 / 25.4 / 100, unit: 'mm' }).method,
    'preference');
});

test('page scale status reports the scale of the current page', () => {
  const doc = {
    annotations: [],
    pageScales: { 1: { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio' }, 3: null },
    measureScale: { pixelsPerUnit: ratioPixelsPerUnit(100, 'mm'), unit: 'mm', method: 'legacy-doc' },
    // Page 3: a full-page /VP from the file (cleared in memory), page 4: one smaller than the page.
    pdfViewports: {
      3: [{ x: 0, y: 0, width: 600, height: 400, pixelsPerUnit: 2, unit: 'mm', paginaSchaal: true }],
      4: [{ x: 0, y: 0, width: 600, height: 400, pixelsPerUnit: ratioPixelsPerUnit(20, 'mm'), unit: 'mm', paginaSchaal: true },
        { x: 10, y: 10, width: 50, height: 50, pixelsPerUnit: 2, unit: 'mm' }],
    },
  };
  assert.deepEqual(pageScaleStatus(doc, 1), { kind: 'set', ratio: '1:48', unit: 'ft', method: 'ratio', regions: false });
  // Page 2 has no page scale: the document fallback.
  assert.equal(pageScaleStatus(doc, 2).ratio, '1:100');
  // Page 3: cleared by the user, so neither the file's full-page viewport nor
  // the document fallback applies: the page is uncalibrated (K-004).
  assert.equal(pageScaleStatus(doc, 3).kind, 'none');
  assert.equal(pageScaleStatus(doc, 3).regions, false, 'a full-page viewport is not a region');
  // Page 4: the full-page viewport is the page scale; the detail is a region.
  assert.deepEqual(pageScaleStatus(doc, 4), { kind: 'set', ratio: '1:20', unit: 'mm', method: 'pdfPage', regions: true });
});

// ── A length typed into a field that is in one unit (parseLengthInUnit) ────
// Every expected value is worked by hand: 1 ft = 12 in = 304.8 mm exactly,
// 1 in = 25.4 mm exactly. Equality is exact (===), not near.

test('a field in feet: every way a site length is written is the same 12.5 ft', () => {
  for (const text of ["12' 6\"", "12'-6\"", '12 6', "12.5'", '150"', '12,5', '12.5', "12'6", '12 ft 6 in', '12’ 6”', '12′-6″']) {
    assert.equal(parseLengthInUnit(text, 'ft'), 12.5, text);
  }
  assert.equal(parseLengthInUnit('1 1/2"', 'ft'), 0.125);
  assert.equal(parseLengthInUnit("12' 6 1/2\"", 'ft'), 150.5 / 12);
  assert.equal(parseLengthInUnit('12 6 1/2', 'ft'), 150.5 / 12);
  assert.equal(parseLengthInUnit('12', 'ft'), 12, 'a bare number is in the field\'s unit');
});

test('a field in inches or metric: feet and inches and a length with its unit are converted exactly', () => {
  assert.equal(parseLengthInUnit("12' 6\"", 'in'), 150);
  assert.equal(parseLengthInUnit('1 1/2"', 'in'), 1.5);
  assert.equal(parseLengthInUnit("12' 6 1/2\"", 'in'), 150.5);
  assert.equal(parseLengthInUnit('150"', 'mm'), 3810, '150 x 25.4');
  assert.equal(parseLengthInUnit("12' 6\"", 'mm'), 3810);
  assert.equal(parseLengthInUnit("12' 6\"", 'm'), 3.81);
  assert.equal(parseLengthInUnit('1 1/2"', 'mm'), 38.1);
  assert.equal(parseLengthInUnit('3.2 m', 'mm'), 3200);
  assert.equal(parseLengthInUnit('3200 mm', 'm'), 3.2);
  assert.equal(parseLengthInUnit('3200 mm', 'mm'), 3200);
  assert.equal(parseLengthInUnit('3.2 m', 'm'), 3.2);
  assert.equal(parseLengthInUnit('254 mm', 'in'), 10);
  assert.equal(parseLengthInUnit('3048 mm', 'ft'), 10);
  assert.equal(parseLengthInUnit('2.5 cm', 'mm'), 25);
});

test('text that is not a length is refused whole, never read in part', () => {
  for (const unit of ['ft', 'in', 'mm', 'm', 'pt']) {
    for (const text of ['', '   ', 'abc', '12x', "12' 6\" 3", '1.5.2', '0', '-3', "12' 6' 3\"", '12 ft 6 ft', '1/0"', '6 1/2', '12 12', '12 6 3/2', '5 km']) {
      assert.equal(parseLengthInUnit(text, unit), null, `${JSON.stringify(text)} in ${unit}`);
    }
  }
  // The two bare numbers are feet and inches only where the field is in feet.
  for (const unit of ['in', 'mm', 'cm', 'm', 'pt']) assert.equal(parseLengthInUnit('12 6', unit), null, unit);
  // A field in page points (no scale) takes a bare number only.
  assert.equal(parseLengthInUnit('12,5', 'pt'), 12.5);
  for (const text of ["12' 6\"", '150"', '3.2 m', '3200 mm']) assert.equal(parseLengthInUnit(text, 'pt'), null, text);
});

test('the decimal mark of the region: 1,234 is refused where a comma groups thousands', () => {
  assert.equal(parseLengthInUnit('1,234', 'mm', { decimal: '.' }), null, 'not 1.234 mm for 1234 mm');
  assert.equal(parseLengthInUnit('12,345,678', 'mm', { decimal: '.' }), null);
  assert.equal(parseLengthInUnit('1,234 mm', 'm', { decimal: '.' }), null);
  assert.equal(parseLengthInUnit('12,5', 'mm', { decimal: '.' }), 12.5, 'a decimal comma is still read');
  assert.equal(parseLengthInUnit('1,25', 'mm', { decimal: '.' }), 1.25);
  assert.equal(parseLengthInUnit('1,234', 'mm', { decimal: ',' }), 1.234, 'where the comma is the decimal mark');
});

test('the bare feet-inch form is asked for, not the default: other readers keep refusing it', () => {
  assert.equal(readFeetInch('12 6'), null);
  assert.deepEqual(readFeetInch('12 6', { bare: true }), { inches: 150, hasFeet: true, hasInch: true });
  assert.equal(readFeetInch('12 12', { bare: true }), null, 'inches under 12');
  assert.equal(readFeetInch('6 1/2', { bare: true }), null, 'not 6 ft 1/2 in');
  assert.equal(readFeetInch('12.5 6', { bare: true }), null, 'whole feet');
  assert.equal(parseLengthInput('12 6', 'ft'), null, 'Set Scale and Calibrate are unchanged');
});

// ── Correct rounding, and what is refused rather than guessed ─────────────

test('a converted length is the correctly rounded value of the typed text', () => {
  // Each was one unit in the last place off when converted with doubles.
  assert.equal(parseLengthInUnit("0.10'", 'ft'), 0.1, 'it was 0.10000000000000002');
  assert.equal(parseLengthInUnit('0.13 in', 'mm'), 3.302, 'it was 3.3020000000000005');
  assert.equal(parseLengthInUnit("211.48'", 'mm'), 64459.104, 'it was 64459.10399999999');
  assert.equal(parseLengthInUnit('0.1 in', 'mm'), 2.54);
  assert.equal(parseLengthInUnit("0.1' 0.2\"", 'in'), 1.4);
  assert.equal(parseLengthInUnit('0.3', 'm'), 0.3);
});

test('every unit pair, random decimal texts: the answer is the nearest double to the exact fraction', () => {
  // The reference is worked here on its own, in whole numbers: the typed
  // digits over a power of ten, times the units' sizes in tenths of a
  // millimetre, rounded to a double by bisection on the double's own bits.
  const TENTH = { mm: 10n, cm: 100n, m: 10000n, in: 254n, ft: 3048n };
  const view = new DataView(new ArrayBuffer(8));
  const fromBits = (b) => { view.setBigUint64(0, b); return view.getFloat64(0); };
  const toBits = (x) => { view.setFloat64(0, x); return view.getBigUint64(0); };
  // x as an exact fraction of whole numbers.
  const exact = (x) => {
    const b = toBits(x);
    const e = Number((b >> 52n) & 0x7ffn);
    const m = (b & 0xfffffffffffffn) | (e ? 1n << 52n : 0n);
    const p = (e || 1) - 1075;
    return p >= 0 ? { n: m << BigInt(p), d: 1n } : { n: m, d: 1n << BigInt(-p) };
  };
  const cmp = (a, b) => { const l = a.n * b.d; const r = b.n * a.d; return l < r ? -1 : l > r ? 1 : 0; };
  const nearest = (r) => {
    // The largest double not above r (positive doubles order as their bits), then its neighbour.
    let lo = 0n;
    let hi = 0x7fefffffffffffffn;
    while (lo < hi) { const mid = (lo + hi + 1n) >> 1n; if (cmp(exact(fromBits(mid)), r) <= 0) lo = mid; else hi = mid - 1n; }
    const below = exact(fromBits(lo));
    const above = exact(fromBits(lo + 1n));
    // Twice r against the sum of the two neighbours: which one is nearer, ties to the even one.
    const side = cmp({ n: 2n * r.n, d: r.d }, { n: below.n * above.d + above.n * below.d, d: below.d * above.d });
    if (side < 0) return fromBits(lo);
    if (side > 0) return fromBits(lo + 1n);
    return fromBits(lo & 1n ? lo + 1n : lo);
  };
  let seed = 20261218;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const digits = (n) => Array.from({ length: n }, () => Math.floor(rnd() * 10)).join('');
  const MARK = { mm: ' mm', cm: ' cm', m: ' m', in: '"', ft: "'" };
  let checked = 0;
  for (let i = 0; i < 4000; i++) {
    const whole = String(Math.floor(rnd() * [10, 1000, 100000][i % 3]));
    const frac = digits(Math.floor(rnd() * 7));
    const text = frac ? `${whole}.${frac}` : whole;
    const typed = { n: BigInt(whole + frac), d: 10n ** BigInt(frac.length) };
    if (typed.n === 0n) continue;
    for (const from of Object.keys(TENTH)) {
      for (const to of Object.keys(TENTH)) {
        const want = nearest({ n: typed.n * TENTH[from], d: typed.d * TENTH[to] });
        const got = parseLengthInUnit(`${text}${MARK[from]}`, to, { decimal: 'either' });
        assert.ok(Object.is(got, want), `${text}${MARK[from]} in ${to}: ${got}, exactly rounded ${want}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 90000, `checked ${checked}`);
  // The rounding itself, on fractions with no short decimal.
  for (const [n, d] of [[1n, 3n], [2n, 3n], [1n, 10n], [22n, 7n], [10n ** 30n + 1n, 3n], [1n, 10n ** 20n], [9007199254740993n, 1n], [9007199254740995n, 2n]]) {
    assert.ok(Object.is(ratioToDouble(n, d), nearest({ n, d })), `${n}/${d}`);
  }
  assert.deepEqual(readDecimal('12.50'), { n: 1250n, d: 100n });
  assert.equal(readDecimal('1e3'), null);
});

test('a thousands group, in either direction, and what is no group', () => {
  assert.equal(isThousandsGroup('1,234', '.'), true);
  assert.equal(isThousandsGroup('12,345,678', '.'), true);
  assert.equal(isThousandsGroup('0,125', '.'), false, 'no group follows a lone 0');
  assert.equal(isThousandsGroup('12,5', '.'), false);
  assert.equal(isThousandsGroup('1,2345', '.'), false);
  assert.equal(isThousandsGroup('1234,567', '.'), false, 'four digits before it: a decimal comma');
  assert.equal(isThousandsGroup('1.234', ','), true, 'the ambiguous one where the mark is a comma');
  assert.equal(isThousandsGroup('1.234', '.'), false);
  assert.equal(parseLengthInUnit('0,125', 'm', { decimal: '.' }), 0.125);
  assert.equal(parseLengthInUnit("1,234' 6\"", 'ft', { decimal: '.' }), null, 'inside feet and inches too');
  assert.equal(parseLengthInUnit('1.234', 'm', { decimal: ',' }), null);
  assert.equal(parseLengthInUnit('1.234', 'm', { decimal: 'either' }), 1.234);
});

test('numbers written with a space are not feet and inches', () => {
  for (const text of ['1 000', '1\u202f000', '1\u00a0000', '12 006', '12 06', '12 00', '012 6', '1 000 000']) {
    assert.equal(parseLengthInUnit(text, 'ft'), null, JSON.stringify(text));
    assert.equal(readFeetInch(text, { bare: true }), null, JSON.stringify(text));
  }
  assert.equal(parseLengthInUnit('12 0', 'ft'), 12);
  assert.equal(parseLengthInUnit('0 6', 'ft'), 0.5);
  assert.equal(parseLengthInUnit('12 11', 'ft'), 12 + 11 / 12);
});

test('a sign, inches of twelve or more behind feet, an improper fraction: refused, not guessed', () => {
  for (const text of ['-6"', '- 6 in', '--6"', '-6', "-1' 6\""]) assert.equal(parseLengthInUnit(text, 'in'), null, text);
  assert.equal(readFeetInch('-6"'), null, 'the shared reader: a minus is not dropped');
  assert.equal(readFeetInch("10'-6\"").inches, 126, 'the dash that joins feet and inches stays');
  for (const text of ["12' 13\"", "12' 12\"", '1 3/2"', "12' 1 3/2\"", '1 2/2"']) {
    assert.equal(parseLengthInUnit(text, 'ft'), null, text);
    assert.equal(readFeetInch(text, { strict: true }), null, text);
  }
  // Only where it is asked for: text read from a drawing (0'12 is twelve inches) reads as before.
  assert.equal(readFeetInch("0'12").inches, 12);
  assert.equal(readFeetInch("12' 13\"").inches, 157);
  assert.equal(readFeetInch('1 3/2"').inches, 2.5);
  assert.equal(parseLengthInUnit('3/2"', 'in'), 1.5, 'a fraction alone may be more than one');
  assert.equal(parseLengthInUnit("12' 11.5\"", 'in'), 155.5);
});

test('plain forms that are unambiguous are taken: 5. and +5 and the field\'s own unit', () => {
  assert.equal(parseLengthInUnit('5.', 'mm'), 5);
  assert.equal(parseLengthInUnit('+5', 'mm'), 5);
  assert.equal(parseLengthInUnit('72 pt', 'pt'), 72);
  assert.equal(parseLengthInUnit('72pt', 'pt'), 72);
  assert.equal(parseLengthInUnit('72 pt', 'mm'), null, 'page points are no length of the drawing');
  assert.equal(parseLengthInUnit('72 mm', 'pt'), null);
  assert.equal(parseLengthInUnit('10 mm', 'constructor'), null);
  assert.equal(parseLengthInUnit('12 ft 4 in', 'constructor'), null);
  for (const text of ['1e3', '12abc', '5 km', '5 yd', '12 constructor']) assert.equal(parseLengthInUnit(text, 'mm'), null, text);
  assert.equal(parseLengthInUnit('0', 'mm'), null);
  assert.equal(parseLengthInUnit('0', 'mm', { zero: true }), 0);
});

test('a fraction is read as written: 11/16" is eleven sixteenths, not 1 and 1/16', () => {
  // Every reader of a length shares this (Set Scale, Calibrate, a length typed while drawing).
  assert.equal(readFeetInch('11/16"').inches, 0.6875, 'it was 1.0625');
  assert.equal(readFeetInch('13/16"').inches, 0.8125);
  assert.equal(readFeetInch('15/32"').inches, 0.46875);
  assert.equal(readFeetInch("5' 11/16\"").inches, 60.6875, 'it was 61.0625');
  assert.equal(readFeetInch("10'-11/16\"").inches, 120.6875);
  assert.equal(readFeetInch('2 11/16"').inches, 2.6875);
  assert.equal(readFeetInch('1 1/2"').inches, 1.5);
  assert.equal(readFeetInch('1/2"').inches, 0.5);
  assert.equal(readFeetInch("5' 11/16\"", { words: false, comma: false }).inches, 60.6875, 'while drawing too');
  assert.equal(parseLengthInput('11/16"', 'in').value, 0.6875);
  assert.equal(parseLengthInUnit('11/16"', 'in'), 0.6875);
  assert.equal(parseLengthInUnit("5' 11/16\"", 'ft'), 60.6875 / 12);
  assert.equal(parseRatioInput('3/16" = 1\'-0"'), 64);
  assert.equal(parseRatioInput('11/16" = 1\'-0"'), 12 / 0.6875);
});

test('a typed 1,250 is refused where the comma groups thousands, never read as 1.25', () => {
  for (const text of ['1,250', '1,250 mm', "1,250'", '12,345,678']) assert.equal(parseLengthInput(text, 'mm', { decimal: '.' }), null, text);
  assert.deepEqual(parseLengthInput('1,250', 'm', { decimal: 'either' }), { value: 1.25, unit: 'm' });
  for (const [text, value] of [['1250', 1250], ['12,5', 12.5], ['0,125', 0.125]]) assert.equal(parseLengthInput(text, 'mm', { decimal: '.' }).value, value, text);
});
