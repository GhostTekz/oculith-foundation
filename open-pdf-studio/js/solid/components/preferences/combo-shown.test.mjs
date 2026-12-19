// What a combo field (PrefComboBox.jsx: opacity, line width, text size, head
// size, hatch scale and angle, rotation, line spacing) reads from its text.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { readComboText, comboCommit } from './combo-shown.js';

test('a number is read whole, with a decimal comma; anything else is no number', () => {
  assert.deepEqual(readComboText('10.5', { min: 6, max: 72 }), { kind: 'value', value: 10.5, inRange: true });
  assert.deepEqual(readComboText('10,5', { min: 6, max: 72 }), { kind: 'value', value: 10.5, inRange: true });
  assert.deepEqual(readComboText(' -45 ', { min: -360, max: 360 }), { kind: 'value', value: -45, inRange: true });
  assert.deepEqual(readComboText('', {}), { kind: 'empty' });
  for (const text of ['1/2', '12abc', "12' 6\"", '1.234,5', 'Mixed', '--3', '1e3']) {
    assert.deepEqual(readComboText(text, { min: 0, max: 100 }), { kind: 'invalid' }, text);
  }
});

test('a value outside the range is one still being typed: it is not clamped under the fingers', () => {
  // The 1 of 10 in a label size that starts at 6, the 5 of 50 in a hatch scale that starts at 25.
  assert.equal(readComboText('1', { min: 6, max: 72 }).inRange, false);
  assert.equal(readComboText('10', { min: 6, max: 72 }).inRange, true);
  assert.equal(readComboText('5', { min: 25, max: 400 }).inRange, false);
  assert.equal(readComboText('50', { min: 25, max: 400 }).inRange, true);
  const src = readFileSync(new URL('./PrefComboBox.jsx', import.meta.url), 'utf8');
  const input = src.slice(src.indexOf('function handleInput'), src.indexOf('const shownAfter'));
  assert.match(input, /if \(read\.kind === 'value' && read\.inRange\) give\(e\.target, read\.value\);/);
  assert.doesNotMatch(input, /e\.target\.value = /, 'typing never rewrites the field');
  assert.doesNotMatch(src, /props\.fallback \?\? 100/, 'an empty or invalid field never stores a fallback');
  assert.doesNotMatch(src, /Math\.max\(min, Math\.min\(max/, 'nothing is clamped');
});

test('leaving a field: the text as shown stores nothing, a typed value out of range is refused, nothing is clamped', () => {
  // A stored value outside the field's own range, focused and left: it stays (it was moved to 25, 180, 20).
  assert.deepEqual(comboCommit('12.5', 12.5, { min: 25, max: 400 }), { kind: 'same' });
  assert.deepEqual(comboCommit('225', 225, { min: 0, max: 180 }), { kind: 'same' });
  assert.deepEqual(comboCommit('24', 24, { min: 0, max: 20 }), { kind: 'same' });
  assert.deepEqual(comboCommit('', 'Mixed', { min: 0, max: 100 }), { kind: 'same' }, 'a Mixed field entered and left');
  assert.deepEqual(comboCommit('Mixed', 'Mixed', { min: 0, max: 100 }), { kind: 'same' });
  // Typed.
  assert.deepEqual(comboCommit('50', 12.5, { min: 25, max: 400 }), { kind: 'store', value: 50 });
  assert.deepEqual(comboCommit('500', 100, { min: 25, max: 400 }), { kind: 'range' }, 'not 400');
  assert.deepEqual(comboCommit('5', 100, { min: 25, max: 400 }), { kind: 'range' }, 'not 25');
  assert.deepEqual(comboCommit('1/2', 100, { min: 25, max: 400 }), { kind: 'invalid' });
  const src = readFileSync(new URL('./PrefComboBox.jsx', import.meta.url), 'utf8');
  assert.match(src, /const done = comboCommit\(el\.value, shownText\(\), \{ min, max \}\);/);
  assert.match(src, /mark\(el, done\.kind === 'range' \? 'outOfRange' : 'notANumber'\)/, 'refused with the range as the reason');
});

test('a thousands group is no decimal where the decimal mark is a point', () => {
  assert.deepEqual(readComboText('1,234', { decimal: '.' }), { kind: 'invalid' }, 'not 1.234');
  assert.deepEqual(readComboText('0,125', { decimal: '.' }), { kind: 'value', value: 0.125, inRange: true });
  assert.deepEqual(readComboText('12,5', { decimal: '.' }), { kind: 'value', value: 12.5, inRange: true });
  assert.deepEqual(readComboText('1.234', { decimal: ',' }), { kind: 'invalid' });
  assert.deepEqual(readComboText('1,234', { decimal: ',' }), { kind: 'value', value: 1.234, inRange: true });
  assert.deepEqual(readComboText('1.234', { decimal: 'either' }), { kind: 'value', value: 1.234, inRange: true });
  assert.deepEqual(readComboText('5.', {}), { kind: 'value', value: 5, inRange: true });
  assert.deepEqual(readComboText('+5', {}), { kind: 'value', value: 5, inRange: true });
});
