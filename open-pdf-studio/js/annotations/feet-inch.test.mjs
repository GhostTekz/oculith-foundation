// The one feet-inch reading (feet-inch.js) behind every length field: the
// typographic marks tablet keyboards commit and a bare number after the feet
// mark give exactly the stored values of the plain form, bit for bit, and
// every form accepted before gives the same value as before (checked against
// the two readers it replaced, kept here verbatim).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { readFeetInch, plainLengthMarks } = await import('./feet-inch.js');
const { parseLengthInput, parseRatioInput } = await import('./scale-entry.js');
const { parseEquationLength, parseScaleEquation, equationPixelsPerUnit } = await import('./scale-presets.js');
const { parseFeetInchBuffer, parseCoordBuffer } = await import('../tools/coord-invoer.js');
const { parseCoord } = await import('./measured-points.js');
const { consumeKey, enterTypeLengthMode, exitTypeLengthMode, typeLengthBuffer } = await import('../tools/type-length-input.js');

// ── The readers before this change, verbatim ────────────────────────────────
const NUM = String.raw`(\d+(?:[.,]\d+)?|[.,]\d+)`;
const toNumber = (s) => parseFloat(String(s).replace(',', '.'));
const OLD_FEET_INCH = new RegExp(String.raw`^(?:${NUM}\s*(?:'|′|ft|feet|foot))?\s*-?\s*`
  + String.raw`(?:${NUM}?(?:\s*(\d+)\/(\d+))?\s*(?:"|″|in|inch|inches))?$`, 'i');
function oldParseFeetInch(text) {
  const m = text.match(OLD_FEET_INCH);
  if (!m) return null;
  const [, feetRaw, inchRaw, fracNum, fracDen] = m;
  const hasFeet = feetRaw != null;
  const hasInch = inchRaw != null || fracNum != null;
  if (!hasFeet && !hasInch) return null;
  let inches = 0;
  if (hasFeet) inches += toNumber(feetRaw) * 12;
  if (inchRaw != null) inches += toNumber(inchRaw);
  if (fracNum != null) { const den = Number(fracDen); if (!den) return null; inches += Number(fracNum) / den; }
  return { inches, hasFeet, hasInch };
}
const UNIT_ALIASES = { mm: 'mm', millimeter: 'mm', millimeters: 'mm', millimetre: 'mm', millimetres: 'mm', cm: 'cm', centimeter: 'cm', centimeters: 'cm',
  centimetre: 'cm', centimetres: 'cm', m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm' };
function oldParseLengthInput(input, fallbackUnit = 'mm') {
  const text = String(input ?? '').trim();
  if (!text) return null;
  const fallback = ['mm', 'cm', 'm', 'in', 'ft'].includes(fallbackUnit) ? fallbackUnit : 'mm';
  let value; let unit;
  const metric = text.match(new RegExp(String.raw`^${NUM}\s*([a-z]+)?$`, 'i'));
  if (metric && (!metric[2] || UNIT_ALIASES[metric[2].toLowerCase()])) {
    value = toNumber(metric[1]);
    unit = metric[2] ? UNIT_ALIASES[metric[2].toLowerCase()] : fallback;
  } else {
    const imperial = oldParseFeetInch(text);
    if (!imperial) return null;
    if (fallback === 'in' || fallback === 'ft') unit = fallback;
    else unit = imperial.hasFeet ? 'ft' : 'in';
    value = unit === 'ft' ? imperial.inches / 12 : imperial.inches;
  }
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit };
}
const OLD_BUFFER = /^(?:(\d+(?:\.\d+)?|\.\d+)\s*')?\s*-?\s*(?:(\d+(?:\.\d+)?|\.\d+)?(?:\s*(\d+)\/(\d+))?\s*("?))?$/u;
function oldParseFeetInchBuffer(s) {
  const t = String(s ?? '').trim();
  if (!t.includes("'") && !t.includes('"')) return null;
  const m = t.match(OLD_BUFFER);
  if (!m) return null;
  const [, feet, inch, num, den, mark] = m;
  const hasInch = inch != null || num != null;
  if (feet == null && !hasInch) return null;
  if (feet == null && !mark) return null;
  let inches = feet != null ? parseFloat(feet) * 12 : 0;
  if (inch != null) inches += parseFloat(inch);
  if (num != null) { const d = Number(den); if (!d) return null; inches += Number(num) / d; }
  return Number.isFinite(inches) && inches > 0 ? inches : null;
}

// Inputs: everything a person types into a length field, valid or not.
const CORPUS = [
  "16'-8\"", "16' 8\"", "16'", '8"', "10'-6 1/2\"", "10' 6 1/2\"", '6 1/2"', '1/2"', "10.5'", ".5'", "0'-6\"", "1'-0\"", "100'",
  '10 ft 6 in', '10 feet 6 inches', '10ft', '10 foot', '6 in', '6 inch', '12 inches', "10'6", "10' 6", "10'-6", '10′-6″', '10′', '6″',
  "3'-4 3/8\"", "3' 4 3/8\"", '1 1/2"', "2'-0 1/16\"", '0.25"', ',5"', "5,5'", "1,5 ft",
  '100', '100 mm', '2.5 m', '30 cm', '1,5 m', '0', '-5', "-5'", '', '   ', 'abc', "5''", "5'''", '5"6', "6 1/0\"", "x'", "'", '"', "-'",
  "10'-6 1/2", "1/2", "10 ft 6", "16'-8\"x",
];
const NEW_ONLY = new Set(["10'6", "10' 6", "10'-6", "5''", "10'-6 1/2", "10 ft 6", "5'''"]);

test('every form accepted before reads exactly as before (Set Scale, Check Scale, the scale equation)', () => {
  for (const unit of ['ft', 'in', 'mm', 'm']) {
    for (const text of CORPUS) {
      const before = oldParseLengthInput(text, unit);
      const now = parseLengthInput(text, unit);
      if (before) assert.deepEqual(now, before, `${JSON.stringify(text)} in ${unit}`);
      else if (now) assert.ok(NEW_ONLY.has(text), `${JSON.stringify(text)} in ${unit} is newly accepted: ${JSON.stringify(now)}`);
    }
  }
});

test('every form accepted before reads exactly as before (the length typed while drawing, measured points)', () => {
  for (const text of CORPUS) {
    const before = oldParseFeetInchBuffer(text);
    const now = parseFeetInchBuffer(text);
    if (before != null) assert.ok(Object.is(now, before), `${JSON.stringify(text)}: ${now} vs ${before}`);
    // New here: the typographic marks (this reader never took the primes) and the two apostrophes.
    else if (now != null) assert.ok(NEW_ONLY.has(text) || /[\u2018\u2019\u2032\u201C\u201D\u2033]/u.test(text), `${JSON.stringify(text)} is newly accepted: ${now}`);
  }
});

// What tablet keyboards commit for 16'-8", and the bare inches after the feet mark.
const SIXTEEN_EIGHT = ['16’-8″', '16’-8”', '16‘-8“', '16′-8″', "16'-8''", '16’-8’’', "16'-8", "16' 8", "16'8", '16’8', '16’ 8″', '16’-8', '16 ft 8'];

test('16\'-8" typed with typographic marks, two apostrophes or bare inches stores exactly what the plain form stores', () => {
  const plain = parseLengthInput("16'-8\"", 'ft');
  assert.equal(plain.value, 16.666666666666668);
  const plainEq = parseEquationLength("16'-8\"", 'ft');
  const plainPpu = equationPixelsPerUnit(parseScaleEquation('1', 'in', "16'-8\"", 'ft'));
  for (const text of SIXTEEN_EIGHT) {
    const r = parseLengthInput(text, 'ft');
    assert.ok(r && Object.is(r.value, plain.value) && r.unit === 'ft', `${text}: ${JSON.stringify(r)}`);
    assert.ok(Object.is(parseEquationLength(text, 'ft'), plainEq), `${text} in the Set Scale field`);
    const ppu = equationPixelsPerUnit(parseScaleEquation('1', 'in', text, 'ft'));
    assert.ok(Object.is(ppu, plainPpu), `${text}: pixelsPerUnit ${ppu} vs ${plainPpu}`);
    // In inches and in a metric field, the same as the plain form too.
    assert.deepEqual(parseLengthInput(text, 'in'), parseLengthInput("16'-8\"", 'in'), text);
    assert.deepEqual(parseLengthInput(text, 'mm'), parseLengthInput("16'-8\"", 'mm'), text);
  }
  for (const text of SIXTEEN_EIGHT.filter((t) => !/ft/.test(t))) {
    assert.ok(Object.is(parseFeetInchBuffer(text), 200), `${text} typed while drawing`);
    assert.ok(Object.is(parseCoord(text, 'ft'), parseCoord("16'-8\"", 'ft')), `${text} as a coordinate`);
    assert.deepEqual(parseCoordBuffer(text), parseCoordBuffer("16'-8\""), `${text} in the typed-length buffer`);
  }
});

test('the other marks: a fraction, inches alone, a drawing scale', () => {
  assert.ok(Object.is(parseLengthInput('10’-6 1/2″', 'ft').value, parseLengthInput("10'-6 1/2\"", 'ft').value));
  assert.ok(Object.is(parseLengthInput('6 1/2”', 'in').value, 6.5));
  assert.ok(Object.is(parseLengthInput("6 1/2''", 'in').value, 6.5));
  assert.equal(parseRatioInput('1/4″ = 1’-0″'), 48);
  assert.equal(parseRatioInput("1/4'' = 1'-0''"), 48);
  assert.equal(parseRatioInput('1/4" = 1\'-0"'), 48);
  assert.equal(plainLengthMarks('16’-8″ ‘x’ “y” ′″'), '16\'-8" \'x\' "y" \'"');
});

test('still refused: inches alone without their mark, empty, zero, negative, text', () => {
  for (const text of ['', '   ', 'abc', '6 1/2', '0', "0'", '-5', "-5'", '-16’-8″', '16’-8″x', "6 1/0\"", '’', '″']) {
    assert.equal(parseLengthInput(text, 'ft'), null, JSON.stringify(text));
  }
  assert.equal(parseFeetInchBuffer('10'), null, 'a bare number stays in the page unit');
  assert.equal(parseFeetInchBuffer('6 1/2'), null);
  assert.equal(readFeetInch('8'), null);
  assert.equal(parseFeetInchBuffer('10,5\''), null, 'a comma separates coordinates while drawing');
  assert.equal(parseFeetInchBuffer('10 ft'), null, 'marks only while drawing');
});

test('typed key by key while drawing: the typographic marks and two apostrophes', () => {
  const type = (keys) => { exitTypeLengthMode(); enterTypeLengthMode(0, 0); for (const k of keys) consumeKey(k); const b = typeLengthBuffer(); exitTypeLengthMode(); return b; };
  assert.equal(type(['1', '6', '’', '-', '8', '″']), "16'-8\"");
  // Two feet-mark keys in a row are an inch mark, as in pasted text (was: the second one swallowed, 8').
  assert.equal(type(['8', '\'', '\'']), '8"');
  assert.equal(type(['1', '6', '′', '8', '”']), "16'8\"");
  assert.ok(Object.is(parseFeetInchBuffer(type(['1', '6', '’', '-', '8', '″'])), 200));
});

// ── v.55: the acute accent and the modifier primes ──────────────────────────
// The one reading as it was before this change (v.54), verbatim, to show
// that nothing it took reads differently now.
const V54_NUM_COMMA = String.raw`(\d+(?:[.,]\d+)?|[.,]\d+)`;
const V54_NUM_POINT = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
function v54PlainLengthMarks(text) {
  return String(text ?? '')
    .replace(/[‘’′]/gu, "'")
    .replace(/[“”″]/gu, '"')
    .replace(/''/gu, '"');
}
function v54ReadFeetInch(text, { words = true, comma = true } = {}) {
  const s = v54PlainLengthMarks(text).trim();
  if (!s) return null;
  const n = comma ? V54_NUM_COMMA : V54_NUM_POINT;
  const foot = words ? String.raw`(?:'|ft|feet|foot)` : `'`;
  const inch = words ? String.raw`(?:"|in|inch|inches)` : `"`;
  const m = s.match(new RegExp(String.raw`^(?:${n}\s*${foot})?\s*-?\s*(?:${n}?(?:\s*(\d+)\/(\d+))?\s*(${inch})?)?$`, 'i'));
  if (!m) return null;
  const [, feetRaw, inchRaw, fracNum, fracDen, inchMark] = m;
  const hasFeet = feetRaw != null;
  const hasInch = inchRaw != null || fracNum != null;
  if (!hasFeet && !hasInch) return null;
  if (!hasFeet && !inchMark) return null;
  let inches = 0;
  if (hasFeet) inches += toNumber(feetRaw) * 12;
  if (inchRaw != null) inches += toNumber(inchRaw);
  if (fracNum != null) { const den = Number(fracDen); if (!den) return null; inches += Number(fracNum) / den; }
  return Number.isFinite(inches) ? { inches, hasFeet, hasInch } : null;
}

const FEET_MARKS = ["'", '’', '‘', '′', '´', 'ʹ'];
const INCH_MARKS = ['"', '”', '“', '″', 'ʺ', "''", '’’', '´´', '′′', 'ʹʹ'];
const NEW_MARK = /[´ʹʺ]/u;
// The plain forms, with F for the feet mark and I for the inch mark.
const FORMS = ['16F-8I', '16F 8I', '16F8I', '16F-8', '0F-0 1/2I', '1/2I', '10F', '8I', '10F-6 1/2I', '3F 4 3/8I', '6 1/2I', '10.5F', '.5F', '0F-6I'];
const spell = (form, f, i) => form.replace(/F/gu, f).replace(/I/gu, i);
const REFERENCE = (form) => spell(form, "'", '"');

const CORPUS_V55 = [...new Set([
  ...CORPUS, ...SIXTEEN_EIGHT,
  ...FORMS.flatMap((form) => FEET_MARKS.flatMap((f) => INCH_MARKS.map((i) => spell(form, f, i)))),
  '16‚5', '16„', '16`-8"', '16〃', '16＇-8＂', '8＂', "16'-8〃", '16´', '´', 'ʺ', '´´', '16´´´', '16ʹ-8ʺ x',
])];

test('v.55: everything the reading took before reads exactly the same now', () => {
  let compared = 0;
  for (const text of CORPUS_V55) {
    for (const opts of [{}, { words: false, comma: false }, { words: true, comma: false }, { words: false, comma: true }]) {
      const before = v54ReadFeetInch(text, opts);
      const now = readFeetInch(text, opts);
      if (before) {
        compared++;
        assert.ok(now && Object.is(now.inches, before.inches) && now.hasFeet === before.hasFeet && now.hasInch === before.hasInch,
          `${JSON.stringify(text)} ${JSON.stringify(opts)}: ${JSON.stringify(now)} vs ${JSON.stringify(before)}`);
      } else if (now) {
        assert.ok(NEW_MARK.test(text), `${JSON.stringify(text)} is newly taken without a new mark: ${JSON.stringify(now)}`);
      }
    }
    if (!NEW_MARK.test(text)) assert.equal(plainLengthMarks(text), v54PlainLengthMarks(text), JSON.stringify(text));
  }
  assert.ok(compared > 500, `compared ${compared}`);
});

test('v.55: every feet and inch mark gives exactly the plain form\'s value in every length field', () => {
  for (const form of FORMS) {
    const ref = REFERENCE(form);
    const refFi = readFeetInch(ref);
    assert.ok(refFi, ref);
    for (const f of FEET_MARKS) {
      for (const i of INCH_MARKS) {
        const text = spell(form, f, i);
        const label = `${JSON.stringify(text)} vs ${JSON.stringify(ref)}`;
        const fi = readFeetInch(text);
        assert.ok(fi && Object.is(fi.inches, refFi.inches), `${label}: ${JSON.stringify(fi)}`);
        for (const unit of ['ft', 'in', 'mm', 'm']) {
          const a = parseLengthInput(text, unit); const b = parseLengthInput(ref, unit);
          assert.ok(a && b && Object.is(a.value, b.value) && a.unit === b.unit, `${label} in ${unit}`);
          assert.ok(Object.is(parseEquationLength(text, unit), parseEquationLength(ref, unit)), `${label} Set Scale ${unit}`);
        }
        const ppu = equationPixelsPerUnit(parseScaleEquation('1', 'in', text, 'ft'));
        assert.ok(Object.is(ppu, equationPixelsPerUnit(parseScaleEquation('1', 'in', ref, 'ft'))), `${label}: pixelsPerUnit`);
        assert.ok(Object.is(parseFeetInchBuffer(text), parseFeetInchBuffer(ref)), `${label} typed while drawing`);
        assert.deepEqual(parseCoordBuffer(text), parseCoordBuffer(ref), `${label} in the typed-length buffer`);
        assert.ok(Object.is(parseCoord(text, 'ft'), parseCoord(ref, 'ft')), `${label} as a coordinate`);
      }
    }
  }
  assert.equal(parseRatioInput('1/4ʺ = 1´-0ʺ'), 48);
  assert.equal(parseRatioInput('1/4´´ = 1ʹ-0´´'), 48);
});

test('v.55: marks that could mean something else stay refused', () => {
  for (const text of ['16‚5', '16„', '16`', '16`-8"', '16〃', '16＇', '8＂', '16＇-8＂', "16'-8〃", '´', 'ʺ', '´´', '-16´-8ʺ', '16´-8ʺx']) {
    assert.equal(parseLengthInput(text, 'ft'), null, JSON.stringify(text));
    assert.equal(parseFeetInchBuffer(text), null, JSON.stringify(text));
  }
  // The low single mark is not a decimal comma either: no value at all, not 16.5.
  assert.equal(parseLengthInput('16‚5', 'ft'), null);
  assert.equal(parseLengthInput('16,5', 'ft').value, 16.5);
});

test('v.55: key by key while drawing, the new marks and two feet-mark keys', () => {
  const type = (keys) => { exitTypeLengthMode(); enterTypeLengthMode(0, 0); for (const k of keys) consumeKey(k); const b = typeLengthBuffer(); exitTypeLengthMode(); return b; };
  assert.equal(type(['1', '6', '´', '-', '8', 'ʺ']), "16'-8\"");
  assert.equal(type(['1', '6', 'ʹ', ' ', '8', '″']), "16' 8\"");
  assert.equal(type(['8', '´', '´']), '8"');
  assert.equal(type(['8', '’', '’']), '8"');
  assert.equal(type(['1', '/', '2', '\'', '\'']), '1/2"');
  assert.equal(type(['1', '6', '\'', '\'', '\'']), '16"', 'a third one does not fit');
  // After the inches of 16'-8: one feet-mark key changes nothing, the second shows the inch mark.
  assert.equal(type(['1', '6', '\'', '-', '8', '\'']), "16'-8");
  assert.equal(type(['1', '6', '\'', '-', '8', '\'', '\'']), "16'-8\"");
  assert.equal(type(['1', '6', '’', ' ', '8', '’', '’']), "16' 8\"");
  assert.equal(type(['1', '6', '\'', '-', '8', ' ', '1', '/', '2', '´', '´']), "16'-8 1/2\"");
  assert.equal(type(['1', '6', '\'', '-', '8', '\'', '\'', '\'']), "16'-8\"", 'a third one does not fit');
  // Anything between the two keys drops the first one, as before.
  assert.equal(type(['1', '6', '\'', '-', '8', '\'', '5', '\'']), "16'-85");
  assert.equal(type(['1', '6', '\'', '-', '8', '\'', 'Backspace', '\'']), "16'-");
  // Coordinates: a mark is not part of them.
  assert.equal(type(['1', ',', '2', '\'', '\'']), '1,2');
  for (const k of ['‚', '„', '`', '〃', '＇', '＂']) assert.equal(type(['8', k]), '8', `key ${k}`);
});

test('v.55: 16\'-8 then two feet-mark keys shows 16\'-8" and keeps exactly the value of the plain 16\'-8"', () => {
  const type = (keys) => { exitTypeLengthMode(); enterTypeLengthMode(0, 0); for (const k of keys) consumeKey(k); const b = typeLengthBuffer(); exitTypeLengthMode(); return b; };
  const plain = type([...'16\'-8"']);
  const bare = type([...'16\'-8']);
  const two = type([...'16\'-8\'\'']);
  assert.equal(plain, '16\'-8"');
  assert.equal(two, plain);
  for (const read of [parseFeetInchBuffer, (b) => parseCoordBuffer(b).inches, (b) => parseCoord(b, 'ft'), (b) => parseCoord(b, 'in'), (b) => parseLengthInput(b, 'ft').value]) {
    assert.ok(Object.is(read(two), read(plain)) && Object.is(read(bare), read(plain)), `${read(two)} / ${read(bare)} / ${read(plain)}`);
  }
});

test('v.55: typed key by key, the inch mark the second key adds never moves a value (every corpus text, each step)', () => {
  let fired = 0;
  for (const text of CORPUS_V55) {
    exitTypeLengthMode(); enterTypeLengthMode(0, 0);
    let prev = typeLengthBuffer();
    // Each text typed as keys, and once more with its last feet mark doubled.
    for (const k of [...text, "'", "'"]) {
      consumeKey(k);
      const now = typeLengthBuffer();
      if (now === `${prev}"` && plainLengthMarks(k) === "'" && /\d$/u.test(prev)) {
        fired++;
        assert.ok(Object.is(parseFeetInchBuffer(now), parseFeetInchBuffer(prev)), `${JSON.stringify(text)}: ${prev} -> ${now}`);
        assert.deepEqual(parseCoordBuffer(now), parseCoordBuffer(prev), `${JSON.stringify(text)}: ${prev} -> ${now}`);
      }
      prev = now;
    }
    exitTypeLengthMode();
  }
  assert.ok(fired > 50, `fired ${fired}`);
});
