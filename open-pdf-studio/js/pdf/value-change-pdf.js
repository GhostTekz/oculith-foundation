// Two notes the editor writes beside a markup's number.
//
// /OPS_ValueChangeV1: the recalculated-value record of
// annotations/value-change.js as JSON in one PDF string.
//
// /OPS_AreaRuleV1: `{"rule":2,"value":N}` on an area whose outline the
// earlier rules measured differently (area-rule.js), saying that the number
// in the file (N: the stored value of a measurement, or the page-unit area
// of a shape) was made by today's rule. Without it such an area is taken to
// hold an earlier rule's number and is checked when the file is opened. It
// vouches for N only: a writer that does not know the key and changes the
// markup leaves a note that no longer matches, and the area is checked again.
//
// /OPS_OutlineNoteV1: `{"reason":"curve-stale","value":N}` on a measured area
// whose number (N) the file showed may be measured over another outline than
// the one it holds (area-rule.js unsettledOutline), while that number could
// not be compared with the outline yet (no scale, another unit). A save
// drops the kept curve that showed it; the note carries it to the next
// open. It speaks for N only. With `"slack":S` where the polygon was written
// with few decimals: the area of the outline may lie S page units squared
// from the area N was measured over (saver/area-arcs.js roundingSlack).
//
// A reader that does not know these keys ignores them; the markup's value
// and label are in the usual places either way.

import { PDFName, PDFString, PDFHexString } from 'pdf-lib';
import { currentValue, normalizeValueChange, valueChangeOf } from '../annotations/value-change.js';
import { AREA_RULE, earlierReading, isBoxPolygon, normalizeOutlineNote, suspectReading, unsettledOutline } from '../annotations/area-rule.js';

export const VALUE_CHANGE_KEY = 'OPS_ValueChangeV1';
export const AREA_RULE_KEY = 'OPS_AreaRuleV1';
export const OUTLINE_NOTE_KEY = 'OPS_OutlineNoteV1';

/** Writes the record of `model` on `annotDict` (nothing when it has none that still applies). */
export function writeValueChange(annotDict, model) {
  const record = normalizeValueChange(valueChangeOf(model));
  if (!record || typeof annotDict?.set !== 'function') return;
  const { id: _id, ...filed } = record;
  annotDict.set(PDFName.of(VALUE_CHANGE_KEY), PDFHexString.fromText(JSON.stringify(filed)));
}

/** The record from the dictionary's /OPS_ValueChangeV1 object, or null. */
export function readValueChange(raw) {
  const text = raw instanceof PDFString || raw instanceof PDFHexString ? raw.decodeText() : null;
  if (!text) return null;
  try {
    const { id: _id, ...record } = JSON.parse(text) || {};
    return normalizeValueChange(record);
  } catch {
    return null;
  }
}

/**
 * Writes /OPS_AreaRuleV1 on an area the earlier rules measured differently,
 * unless its number may still be an earlier rule's (read from a file and
 * neither settled when it was read nor recalculated since).
 */
export function writeAreaRule(annotDict, model) {
  if (typeof annotDict?.set !== 'function' || !model) return;
  // A regular polygon kept as its box is written as its vertices and read
  // back with them: nothing about it needs vouching for.
  if (isBoxPolygon(model)) return;
  if (!earlierReading(model)) return;
  const value = currentValue(model);
  if (!Number.isFinite(value)) return;
  if (model.type === 'measureArea' && suspectReading(model, value)) return;
  annotDict.set(PDFName.of(AREA_RULE_KEY), PDFString.of(JSON.stringify({ rule: AREA_RULE, value })));
}

/** The value /OPS_AreaRuleV1 vouches for, or null (another rule, or malformed). */
export function readAreaRule(raw) {
  const text = raw instanceof PDFString || raw instanceof PDFHexString ? raw.decodeText() : null;
  if (!text) return null;
  try {
    const note = JSON.parse(text);
    return note && note.rule === AREA_RULE && Number.isFinite(note.value) ? note.value : null;
  } catch {
    return null;
  }
}

/** Writes /OPS_OutlineNoteV1 on a measured area whose outline note is still open. */
export function writeOutlineNote(annotDict, model) {
  const note = unsettledOutline(model);
  if (!note || typeof annotDict?.set !== 'function') return;
  annotDict.set(PDFName.of(OUTLINE_NOTE_KEY), PDFString.of(JSON.stringify(note)));
}

/** The note of the dictionary's /OPS_OutlineNoteV1 object, or null. */
export function readOutlineNote(raw) {
  const text = raw instanceof PDFString || raw instanceof PDFHexString ? raw.decodeText() : null;
  if (!text) return null;
  try {
    return normalizeOutlineNote(JSON.parse(text));
  } catch {
    return null;
  }
}
