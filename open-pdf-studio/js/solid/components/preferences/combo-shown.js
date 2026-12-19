import { entryDecimalMark } from '../../../core/typed-number.js';
import { isThousandsGroup } from '../../../core/typed-decimal.js';

// What a combo field (PrefComboBox.jsx) shows once a value is given (Enter or
// leaving the field). With `showStored` it is the value as stored, read back
// from the field's source: opacity keeps whole percent, so a typed 12.5 is
// stored as 12 % and the field reads 12, never the 12.5 that was not kept.
// Without it, or while the source has no single value, the typed value.
export function shownAfterCommit(typed, stored, showStored) {
  if (!showStored) return typed;
  return stored === undefined || stored === null || stored === 'mixed' || stored === '' ? typed : stored;
}

const TYPED = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;

/**
 * The text of a combo field read whole: { kind: 'empty' }, { kind: 'invalid' }
 * (1/2, 12abc, 1e3: never read in part), or { kind: 'value', value, inRange }
 * with a decimal comma read as a point. Nothing is clamped here, ever: a
 * value outside min..max is one still being typed (the 1 of 10 where the
 * least is 6) or one to refuse, never one to move to the nearest end.
 * `decimal`: the user's decimal mark; a thousands group written with the
 * other mark (1,234 where the mark is a point) is invalid, not 1.234.
 */
export function readComboText(text, { min = -Infinity, max = Infinity, decimal = entryDecimalMark() } = {}) {
  const t = String(text ?? '').trim();
  if (t === '') return { kind: 'empty' };
  if (!TYPED.test(t)) return { kind: 'invalid' };
  if (decimal !== 'either' && isThousandsGroup(t, decimal)) return { kind: 'invalid' };
  const value = Number.parseFloat(t.replace(',', '.'));
  if (!Number.isFinite(value)) return { kind: 'invalid' };
  return { kind: 'value', value, inRange: value >= min && value <= max };
}

/**
 * What leaving a combo field (or Enter) does with its text:
 *  - { kind: 'same' }: the text is what the field showed (or nothing): the
 *    stored value is not touched, also one outside the field's own range (a
 *    hatch scale of 12.5 in a field that offers 25 to 400 stays 12.5);
 *  - { kind: 'store', value }: a typed number within the range;
 *  - { kind: 'range' } / { kind: 'invalid' }: a typed number outside the
 *    range, or text that is no number: refused and marked, nothing stored.
 */
export function comboCommit(text, shown, opts = {}) {
  const t = String(text ?? '').trim();
  if (t === '' || t === String(shown ?? '').trim()) return { kind: 'same' };
  const read = readComboText(t, opts);
  if (read.kind !== 'value') return { kind: 'invalid' };
  return read.inRange ? { kind: 'store', value: read.value } : { kind: 'range' };
}
