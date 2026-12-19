// A value that a correctness fix recalculated.
//
// Some fixes change what a markup's number should read (an area whose
// overlapping parts were counted twice). Such a markup is recalculated and
// carries a `valueChange` record until the person has seen it:
//
//   { reason, from, unit, text, to, acknowledged, id }
//
//   reason        why: one or more of VALUE_CHANGE_REASONS joined by '+'
//   from, unit    the value and unit before
//   text          the label that showed it
//   to            the corrected value the markup was given
//   acknowledged  the person has seen it
//   id            the markup the record was made for (memory only)
//
// The record is written with the markup (/OPS_ValueChangeV1, see
// pdf/value-change-pdf.js), so an unacknowledged change is still flagged
// after a save and a reopen, and an acknowledged one stays quiet. It speaks
// for one markup and for the value in `to` only: a pasted copy (another id)
// starts without it, and once the markup reads something else (its outline
// was edited, a scale was set) the record no longer applies and is neither
// shown nor saved.
//
// A markup with a stored value (a measurement) is compared by that value; a
// shape whose area is read from its geometry by that area in page units
// squared (area-rule.js).

import { isAreaShape, shapePixelArea } from './area-rule.js';

export const VALUE_CHANGE_REASONS = new Set([
  'overlap-union',         // overlapping parts of an area were each counted in full
  'self-crossing',         // an outline that crosses itself cancelled part of its area
  'nested-island',         // an island inside a cut-out was left out
  'ring-roles',            // a ring was read as a part where it is a cut-out, or the reverse
  'polygon-bounding-box',  // a regular polygon was measured as the box around it
  'curve-stale',           // the stored value was not the area of the outline its file held
]);

/** Reasons presented as one line for the document, not markup by markup. */
export const DOCUMENT_LINE_REASONS = new Set(['polygon-bounding-box']);

// A value read back from a PDF number can differ in its last bits.
function sameNumber(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

const knownReason = (reason) => typeof reason === 'string' && reason.length > 0
  && reason.split('+').every((part) => VALUE_CHANGE_REASONS.has(part));

/** A well-formed record, or null. Unknown fields are dropped. */
export function normalizeValueChange(record) {
  if (!record || typeof record !== 'object') return null;
  if (!knownReason(record.reason)) return null;
  if (!Number.isFinite(record.from) || !Number.isFinite(record.to)) return null;
  return {
    reason: record.reason,
    from: record.from,
    unit: typeof record.unit === 'string' ? record.unit : '',
    text: typeof record.text === 'string' ? record.text : '',
    to: record.to,
    acknowledged: record.acknowledged === true,
    ...(record.id != null ? { id: record.id } : {}),
  };
}

/** The number a record's `to` is compared with: what the markup reads now. */
export function currentValue(ann) {
  if (!ann) return null;
  if (isAreaShape(ann)) return shapePixelArea(ann);
  return Number.isFinite(ann.measureValue) ? ann.measureValue : null;
}

/** The markup's record while it still speaks for this markup and its value, else null. */
export function valueChangeOf(ann) {
  const record = ann?.valueChange;
  if (!record) return null;
  if (record.id != null && record.id !== ann.id) return null;
  return sameNumber(currentValue(ann), record.to) ? record : null;
}

/** The record of a markup whose recalculated value has not been acknowledged. */
export function pendingValueChange(ann) {
  const record = valueChangeOf(ann);
  return record && !record.acknowledged ? record : null;
}

/** Whether the record is one presented as a line for the whole document. */
export function isDocumentLine(record) {
  return !!record && DOCUMENT_LINE_REASONS.has(record.reason);
}

/** Note on `ann` that its value was `from` and is now its current value. */
export function flagValueChange(ann, { reason, from, unit, text }) {
  const record = normalizeValueChange({ reason, from, unit, text, to: currentValue(ann), acknowledged: false, id: ann?.id });
  if (!ann || !record) return null;
  ann.valueChange = record;
  return record;
}

/** Bind a record read from a file to the markup it was read on. */
export function bindValueChange(ann) {
  const record = ann?.valueChange;
  if (record && record.id == null && ann.id != null) ann.valueChange = { ...record, id: ann.id };
}

/** Mark one markup's change as seen. Returns whether anything changed. */
export function acknowledgeValueChange(ann) {
  if (!pendingValueChange(ann)) return false;
  ann.valueChange = { ...ann.valueChange, acknowledged: true };
  return true;
}

/** The markups of `annotations` with an unacknowledged change, in list order. */
export function pendingValueChanges(annotations) {
  return (Array.isArray(annotations) ? annotations : []).filter((ann) => pendingValueChange(ann));
}
