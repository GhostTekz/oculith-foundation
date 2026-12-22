// A typed dimension changes one endpoint, never the drawing scale. The
// caller owns history and redraw. Opening the field only reads the model.
import { batch } from 'solid-js';
import { getActiveDocument, state } from '../core/state.js';
import { rawOf } from '../core/undo-stacks.js';
import { ratioToDouble, scaleRatio } from '../core/typed-decimal.js';
import { entryDecimalMark } from '../core/typed-number.js';
import { isPdfAReadOnly } from '../pdf/loader.js';
import { paginaMaat } from '../pdf/weergave-ruimte.js';
import { isAnnotationPickableInView } from './view-filters.js';
import { dimensionPrefix, isDirectDistance } from './measure-extras.js';
import { DISPLAY_UNITS, implicitPrecision, parsePrecision } from './measure-precision.js';
import { measurementScaleOf, setMarkupDisplayUnit, withScaleSources } from './measurement.js';
import { hasAmbiguousMark } from './ambiguous-mark.js';
import { readLengthExact, SCALE_UNITS, TENTH_MM } from './scale-entry.js';

const reasons = {
  selection: 'Select one length on the current drawing and try again.',
  locked: 'Check whether the measurement, layer or drawing is locked.',
  scale: 'Set a single calibrated scale for the whole length before editing.',
  unsupported: 'Choose a straight length without a special calculation.',
  invalid: 'Enter a positive length, such as 12\' 6", 150 in or 3.81 m.',
  bounds: 'Keep the measurement and its extension lines on the page.',
  stale: 'The measurement or its scale changed. Open the length editor again.',
};

const fail = reason => ({ ok: false, reason, message: reasons[reason] });
const positive = v => Number.isFinite(v) && v > 0;
const leaderKeys = ['leaderStartX', 'leaderStartY', 'leaderEndX', 'leaderEndY'];

// Allow roundoff from storing page coordinates, never a different baseline.
function baselineMatches(a, dx, dy, pixels) {
  return Math.hypot(a.leaderEndX - a.leaderStartX - dx, a.leaderEndY - a.leaderStartY - dy) <= 1e-9 * pixels;
}

function onPage(a, size) {
  const inside = (x, y) => x >= 0 && x <= size.breedte && y >= 0 && y <= size.hoogte;
  return positive(size?.breedte) && positive(size?.hoogte)
    && inside(a.startX, a.startY) && inside(a.endX, a.endY)
    && (a.leaderStartX == null || (inside(a.leaderStartX, a.leaderStartY) && inside(a.leaderEndX, a.leaderEndY)));
}

function scaleOf(a, doc) {
  // A per-markup override stores units per point, the inverse of a page scale.
  if (a.measureScale != null) {
    if (!positive(a.measureScale)) return null;
    return { pixelsPerUnit: 1 / a.measureScale, unit: a.measureUnit || 'mm' };
  }
  const resolved = measurementScaleOf(a, doc);
  if (!resolved?.scale?.calibrated || resolved.ambiguous) return null;
  return resolved.scale;
}

// Use the same rounding, unit override and optional second reading as the
// Properties panel. Only the first reading goes in the text field.
function reading(a, pixels, scale) {
  const value = a.measureScale ? pixels * a.measureScale : pixels / scale.pixelsPerUnit;
  if (!positive(value)) return null;
  const copy = { ...a, measurePixels: pixels, measureValue: value, measureUnit: scale.unit };
  setMarkupDisplayUnit(copy, a.measureDisplayUnit || 'auto');
  return copy;
}

function inspect(a, doc) {
  if (a?.type !== 'measureDistance' || !doc || rawOf(doc) !== rawOf(getActiveDocument())
      || !Number.isInteger(a.page) || a.page < 1 || a.id === '__tool-defaults__') return fail('selection');
  if (a.locked || a.readOnly || doc.readOnly || isPdfAReadOnly() || !isAnnotationPickableInView(a)) return fail('locked');
  if (!isDirectDistance(a)) return fail('unsupported');
  if (hasAmbiguousMark(a)) return fail('scale');
  const dx = a.endX - a.startX;
  const dy = a.endY - a.startY;
  const pixels = Math.hypot(dx, dy);
  if (![a.startX, a.startY, a.endX, a.endY].every(Number.isFinite) || !positive(pixels)) return fail('unsupported');
  const leaders = leaderKeys.some(key => a[key] != null);
  if (leaders) {
    // The dimension line and its measured baseline must be parallel and
    // equal. A partial or inconsistent imported leader cannot be inferred.
    if (!leaderKeys.every(key => Number.isFinite(a[key]))
        || !baselineMatches(a, dx, dy, pixels)) return fail('unsupported');
  }
  const scale = scaleOf(a, doc);
  if (!positive(scale?.pixelsPerUnit) || !SCALE_UNITS.includes(scale.unit)) return fail('scale');
  const size = paginaMaat(a.page, doc);
  if (!onPage(a, size)) return fail('bounds');
  const display = a.measureDisplayUnit && a.measureDisplayUnit !== 'auto'
    ? a.measureDisplayUnit : state.preferences?.measureDisplayUnit || 'auto';
  if (!DISPLAY_UNITS.includes(display)) return fail('unsupported');
  const precision = parsePrecision(implicitPrecision(scale.precision, scale.unit), scale.unit);
  const feet = display === 'ft-in' || (display === 'auto' && !a.measureScale && precision?.kind === 'feetInches');
  const unit = feet ? 'ft' : display === 'auto' ? scale.unit : display;
  const current = reading(a, pixels, scale);
  if (!current) return fail('scale');
  const prefix = dimensionPrefix(a);
  const text = current.measureText.slice(prefix.length).split(' (')[0];
  const key = JSON.stringify([a.id, a.page, a.startX, a.startY, a.endX, a.endY, ...leaderKeys.map(k => a[k]),
    a.measureScale, scale.unit, scale.pixelsPerUnit, display, unit, prefix, text]);
  return { ok: true, unit, text, key, scale, size, leaders, dx, dy, pixels };
}

/** The initial field text and the unit of an unmarked number. Safe before selection. */
export function distanceLabelEdit(ann, doc = getActiveDocument()) {
  const result = withScaleSources(() => inspect(ann, doc));
  if (!result.ok) return result;
  const { unit, text, key } = result;
  return { ok: true, unit, text, key };
}

// Convert between the field's unit and the scale's unit before rounding the
// typed fraction to a number, including when the user supplied a third unit.
function readValue(text, unit, target) {
  // Bound arbitrary-precision work on pasted text and reject a trailing
  // dash while the inches of a feet-and-inches entry are missing.
  if (!text || text.length > 512 || text.endsWith('-')) return null;
  const input = unit === 'in' && /^(?:\d+\s+)?\d+\/\d+$/.test(text) ? text + '"' : text;
  const exact = readLengthExact(input, unit, entryDecimalMark());
  if (!exact || !exact.n) return null;
  const converted = scaleRatio(exact, TENTH_MM[unit], TENTH_MM[target]);
  return ratioToDouble(converted.n, converted.d);
}

/** Apply an explicit entry only to the single selected, still-present markup. */
export function applyDistanceLabelEdit(ann, input, doc = getActiveDocument(), initial) {
  const selected = doc?.selectedAnnotations;
  if (!ann?.id || selected?.length !== 1 || rawOf(selected[0]) !== rawOf(ann)
      || (doc.selectedAnnotation && rawOf(doc.selectedAnnotation) !== rawOf(ann))
      || rawOf(doc.annotations)?.find(a => a?.id === ann.id) !== rawOf(ann)
      || (doc.viewMode !== 'continuous' && doc.currentPage !== ann.page)) return fail('selection');
  return withScaleSources(() => {
    const field = inspect(ann, doc);
    if (!field.ok) return field;
    if (initial && field.key !== initial.key) return fail('stale');
    const { unit, scale, dx, dy, pixels, size, leaders } = field;
    const text = String(input ?? '').trim();
    if (text === field.text) return { ok: true, changed: false };
    const value = readValue(text, unit, scale.unit);
    if (!positive(value)) return fail('invalid');
    const length = value * scale.pixelsPerUnit;
    if (!positive(length)) return fail('invalid');
    if (length === pixels) return { ok: true, changed: false };

    // Both far endpoints take the same vector. The first point, extension
    // offset, label offset and the sheet calibration stay exactly as stored.
    const vx = (dx / pixels) * length;
    const vy = (dy / pixels) * length;
    const ends = { endX: ann.startX + vx, endY: ann.startY + vy };
    if (leaders) {
      ends.leaderEndX = ann.leaderStartX + vx;
      ends.leaderEndY = ann.leaderStartY + vy;
    }
    if (Object.keys(ends).every(key => ann[key] === ends[key])) return { ok: true, changed: false };
    const next = { ...ann, ...ends };
    if (!onPage(next, size)) return fail('bounds');
    const nextScale = scaleOf(next, doc);
    if (nextScale?.unit !== scale.unit || nextScale.pixelsPerUnit !== scale.pixelsPerUnit) return fail('scale');
    const distance = Math.hypot(next.endX - ann.startX, next.endY - ann.startY);
    if (!positive(distance) || Math.abs(distance - length) > 1e-9 * length
        || (leaders && !baselineMatches(next, vx, vy, length))) return fail('invalid');
    const updated = reading(next, distance, nextScale);
    if (!updated) return fail('invalid');
    const { measurePixels, measureValue, measureUnit, measureText } = updated;
    batch(() => {
      Object.assign(selected[0], ends, { measurePixels, measureValue, measureUnit, measureText,
        modifiedAt: new Date().toISOString() });
      if (ann.measureFiled !== undefined) delete selected[0].measureFiled;
    });
    return { ok: true, changed: true };
  });
}
