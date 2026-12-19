// Box Size on the tablet's Properties pane and in the size badge beside a
// rectangle (core/box-size-entry.js). The stored size is in page points; the
// expected values are worked by hand from the scale: at 1/4" = 1'-0" one foot
// is 18 pt, at 1:100 one metre is 72 / 0.0254 / 100 pt.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { shownSize, steppedSize, stepSize, enteredSize } from './box-size-entry.js';
import { decimalMark, entryDecimalMark } from './typed-number.js';

const FT = 18; // 1/4" = 1'-0"
const M = 72 / 0.0254 / 100; // 1:100

test('feet and inches typed into a Box Size in feet store the whole length, not its first number', () => {
  const at = (text) => enteredSize(text, { stored: 90, k: FT, unit: 'ft', decimal: '.' });
  assert.deepEqual(at("12' 6\""), { kind: 'store', value: 225 }, '12.5 ft x 18 pt; it was 216 (12 ft)');
  assert.deepEqual(at("12'-6\""), { kind: 'store', value: 225 });
  assert.deepEqual(at('12 6'), { kind: 'store', value: 225 });
  assert.deepEqual(at("12.5'"), { kind: 'store', value: 225 });
  assert.deepEqual(at('150"'), { kind: 'store', value: 225 });
  assert.deepEqual(at('1 1/2"'), { kind: 'store', value: 2.25 }, '1.5 in = 0.125 ft; it was 18 (1 ft)');
  assert.deepEqual(at('6"'), { kind: 'store', value: 9 }, '0.5 ft; it was 108 (6 ft)');
  assert.deepEqual(at("12' 6 1/2\""), { kind: 'store', value: (150.5 / 12) * 18 });
  assert.deepEqual(at('12,5'), { kind: 'store', value: 225 });
  assert.deepEqual(at('7'), { kind: 'store', value: 126 });
});

test('metric with its unit, and a size on a sheet without a scale', () => {
  assert.deepEqual(enteredSize('3200 mm', { stored: 50, k: M, unit: 'm' }), { kind: 'store', value: 3.2 * M });
  assert.deepEqual(enteredSize('3.2 m', { stored: 50, k: M, unit: 'm' }), { kind: 'store', value: 3.2 * M });
  assert.deepEqual(enteredSize("10'", { stored: 50, k: M, unit: 'm' }), { kind: 'store', value: 3.048 * M });
  assert.deepEqual(enteredSize('144.25', { stored: 50, k: 1, unit: 'pt' }), { kind: 'store', value: 144.25 });
  assert.deepEqual(enteredSize("12' 6\"", { stored: 50, k: 1, unit: 'pt' }), { kind: 'invalid' }, 'no scale: feet mean nothing');
});

test('text that is no length stores nothing', () => {
  for (const text of ['abc', '12x', "12' 6\" 3", '1.5.2', '0', '-4', '6 1/2', '12 12']) {
    assert.deepEqual(enteredSize(text, { stored: 90, k: FT, unit: 'ft' }), { kind: 'invalid' }, text);
  }
  assert.deepEqual(enteredSize('1,234', { stored: 90, k: M, unit: 'm', decimal: '.' }), { kind: 'invalid' }, 'a thousands group, not 1.234 m');
  assert.deepEqual(enteredSize('1 000', { stored: 90, k: FT, unit: 'ft' }), { kind: 'invalid' }, 'a number written with a space, not 1 ft');
  assert.deepEqual(enteredSize('-6"', { stored: 90, k: FT, unit: 'ft' }), { kind: 'invalid' }, 'not 6 in');
  assert.deepEqual(enteredSize("12' 13\"", { stored: 90, k: FT, unit: 'ft' }), { kind: 'invalid' });
});

test('the text the field shows, committed as it stands, leaves the stored size alone', () => {
  const stored = 1234.5678912345 * M; // shown with six digits
  const text = shownSize(stored, M);
  assert.equal(text, '1234.57');
  assert.deepEqual(enteredSize(text, { stored, k: M, unit: 'm' }), { kind: 'same' });
  assert.deepEqual(enteredSize(` ${text} `, { stored, k: M, unit: 'm' }), { kind: 'same' });
  assert.deepEqual(enteredSize('', { stored, k: M, unit: 'm' }), { kind: 'same' }, 'an emptied field');
});

test('a typed size is the typed size at the scale in force now, never one stored earlier', () => {
  const M50 = 72 / 0.0254 / 50;
  const stored = 333.3333333333333; // 11.7593 m at 1:100
  const text = shownSize(stored, M);
  assert.equal(text, '11.7593');
  const typed = enteredSize('20', { stored, k: M, unit: 'm' });
  assert.equal(typed.value, 20 * M);
  // The text shown before, typed again at the same scale: that number, not the old stored size.
  assert.deepEqual(enteredSize(text, { stored: typed.value, k: M, unit: 'm' }), { kind: 'store', value: 11.7593 * M });
  // The scale became 1:50 in between: the same text is 11.7593 m at 1:50.
  assert.deepEqual(enteredSize(text, { stored: typed.value, k: M50, unit: 'm' }), { kind: 'store', value: 11.7593 * M50 });
  // And in feet.
  assert.deepEqual(enteredSize(text, { stored: typed.value, k: FT, unit: 'ft' }), { kind: 'store', value: 11.7593 * FT });
});

test('a run of - and + belongs to one side of one rectangle at one scale', () => {
  const M50 = 72 / 0.0254 / 50;
  const at = (stored, k = M, more = {}) => ({ id: 'a', key: 'width', stored, k, unit: 'm', ...more });
  const base = 333.3333333333333;
  let tap = stepSize(null, at(base), 1);
  assert.equal(tap.value, base + M);
  let run = { ...tap.run, last: tap.value };
  tap = stepSize(run, at(run.last), -1);
  assert.ok(Object.is(tap.value, base), 'back to the stored size');
  // The scale changed after the +: the - is a first step at the new scale, not a return.
  tap = stepSize(null, at(base), 1);
  run = { ...tap.run, last: tap.value };
  tap = stepSize(run, at(run.last, M50), -1);
  assert.equal(tap.value, run.last - M50);
  assert.equal(tap.run.n, -1);
  // The unit changed, the size was set elsewhere, another rectangle or side: all start anew.
  for (const now of [at(run.last, M, { unit: 'ft' }), at(500), at(run.last, M, { id: 'b' }), at(run.last, M, { key: 'height' })]) {
    const next = stepSize(run, now, -1);
    assert.equal(next.run.n, -1, JSON.stringify(now));
    assert.equal(next.value, now.stored - now.k);
  }
  assert.equal(stepSize(null, at(M), -1), null, 'never below one unit');
});

test('- and + count from the stored size: ten out and ten back is the same number', () => {
  for (const [base, k] of [[1234.5678912345 * M, M], [225.00000000000003, FT], [0.1 + 0.2, 0.1], [k2(), 1 / 3]]) {
    let n = 0;
    let size = base;
    for (let i = 0; i < 10; i++) { n += 1; size = steppedSize(base, n, k); }
    assert.equal(size, base + 10 * k);
    for (let i = 0; i < 10; i++) { n -= 1; size = steppedSize(base, n, k); }
    assert.ok(Object.is(size, base), `${base} came back as ${size}`);
  }
  assert.equal(steppedSize(FT, -1, FT), null, 'never below one unit');
  assert.equal(steppedSize(FT / 2, 0, FT), FT / 2, 'back to a size under one unit is allowed');
});
function k2() { return 100 / 3; }

test('the pane and the size badge both take a size through these rules', () => {
  for (const file of ['../solid/components/tablet/TabletPropertiesPane.jsx', '../solid/components/BoxSizeOverlay.jsx']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(src, /enteredSize\(raw, \{ stored: /, file);
    assert.doesNotMatch(src, /parseFloat\(String\(raw\)/, `${file} reads no size with parseFloat`);
  }
});

test('the decimal mark of a region', () => {
  assert.equal(decimalMark('en-US'), '.');
  assert.equal(decimalMark('nl-NL'), ',');
  assert.equal(decimalMark('de-DE'), ',');
  assert.equal(decimalMark('not a tag !'), '.');
  // The fields show every value with a point, so where the mark is a comma both marks are decimals.
  assert.equal(entryDecimalMark('en-US'), '.');
  assert.equal(entryDecimalMark('nl-NL'), 'either');
});
