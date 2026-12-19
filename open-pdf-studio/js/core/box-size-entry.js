// The width and height of a rectangle as the tablet's Properties pane shows
// and takes them (TabletPropertiesPane.jsx BoxSize): the rules, without the
// pane, so node can test that nothing shown is ever written back.
//
// A size is stored in page points; `k` is the points of one unit of the
// sheet's scale at the rectangle (1 without a scale, the unit then 'pt').

import { parseLengthInUnit, SCALE_UNITS } from '../annotations/scale-entry.js';
import { klemMaat } from '../annotations/minimummaat.js';
import { entryDecimalMark } from './typed-number.js';

/** The units a typed length may carry its own marks in (12' 6", 3.2 m). */
export const LENGTH_UNITS = new Set(SCALE_UNITS);

/** The field's text for a stored size: six significant digits, for reading only. */
export function shownSize(stored, k) {
  const n = stored / k;
  return Number.isFinite(n) ? String(Number(n.toPrecision(6))) : '';
}

/**
 * The stored size `n` taps of - or + from `base`, one unit a tap: one sum
 * from the base, and the base itself at zero. null below one unit.
 */
export function steppedSize(base, n, k) {
  if (n === 0) return base;
  const next = base + n * k;
  return next >= k ? next : null;
}

/**
 * What text typed into the field does to a `stored` size, at the scale in
 * force now (`k`, `unit`):
 *  - { kind: 'same' }: the text is what the field shows now (or nothing):
 *    the stored size stays as it is, bit for bit;
 *  - { kind: 'store', value }: the typed length, converted at this scale;
 *  - { kind: 'invalid' }: the text is no length; nothing is stored.
 * A typed value is always the typed value: nothing stored earlier is put
 * back because the same text was shown before. A length is read whole by the
 * one reader of the length fields (scale-entry.js parseLengthInUnit):
 * 12' 6" is 12.5 ft, never 12.
 */
export function enteredSize(raw, { stored, k, unit, decimal = entryDecimalMark() }) {
  const text = String(raw ?? '').trim();
  if (!text || text === shownSize(stored, k)) return { kind: 'same' };
  const v = parseLengthInUnit(text, unit, { decimal });
  if (v == null) return { kind: 'invalid' };
  return { kind: 'store', value: klemMaat(v * k) };
}

/**
 * The - and + of a size field: a run of taps counted from the stored size
 * it began with. A run belongs to one side of one rectangle at one scale;
 * `run` is the run so far or null, `at` what is there now:
 * { id, key, stored, k, unit }. The answer is { run, value } (the size to
 * store), or null when the tap would go below one unit. Anything that
 * changed since the last tap (another rectangle, a size set elsewhere, the
 * scale or its unit) starts a new run from what is stored now.
 */
export function stepSize(run, at, dir) {
  const live = run && run.id === at.id && run.key === at.key && run.last === at.stored && run.k === at.k && run.unit === at.unit;
  const from = live ? run : { id: at.id, key: at.key, base: at.stored, n: 0, k: at.k, unit: at.unit };
  const n = from.n + dir;
  const value = steppedSize(from.base, n, at.k);
  if (value == null) return null;
  return { run: { ...from, n }, value };
}
