// "Apply Scale to Viewport" without the UI: the dialog edits a viewport's
// scale with the Set Scale editor (presets, paper = real equation,
// precision; set-scale-form.js) and stores it on the scaleRegion as the
// 1:N scaleString + units the viewport model and PDF /VP use
// (named-viewports.js), plus the equation it was set with.

import { equationRatio, parseScaleEquation } from './scale-presets.js';
import { equationProblem, initialSetScaleForm, referencePaperValue, unchangedScale } from './set-scale-form.js';
import { defaultPrecision, validPrecision } from './measure-precision.js';
import { pixelsPerUnitFor } from './scale-region.js';
import { exactScaleString } from './scale-string.js';

// The arithmetic of an equation (two unit factors, a product, a quotient)
// is off by a few units in the last place at most: 1 mm = 0.1 m comes out as
// 100.00000000000001. Within this of a whole number the ratio is that whole
// number; anything further off is a different scale and is kept as it is.
const FLOAT_DUST = 1e-12;

/**
 * "1:48", "1:53.4217391": the ratio exactly as the equation gives it, so the
 * stored 1:N measures what the equation says. Only float dust is removed.
 */
export function viewportScaleString(denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return '';
  const rounded = Math.round(denominator);
  if (rounded >= 1 && Math.abs(denominator - rounded) <= FLOAT_DUST * rounded) return `1:${rounded}`;
  return exactScaleString(denominator) || '';
}

/**
 * The scale of viewport values ({scaleString, units, precision, equation})
 * as Set Scale reads it, or null when they are not a calibration.
 */
export function viewportScale(values) {
  const pixelsPerUnit = pixelsPerUnitFor(values?.scaleString, values?.units);
  if (!pixelsPerUnit) return null;
  return { pixelsPerUnit, unit: values.units, scaleRatio: values.scaleString,
    ...(values.precision != null ? { precision: values.precision } : {}),
    ...(values.equation ? { equation: values.equation } : {}) };
}

/**
 * The editor form when the dialog opens.
 * @param {object} data   dialog data: isNew, initial ({label, form} after a
 *   Calibrate pick or cancel, or {scaleString, units, precision}), pickedPoints
 *   (the paper length of a Calibrate pick, in PDF points)
 * @param {object|null} region     the viewport being edited
 * @param {object|null} pageScale  the page's scale (paginaOfDocumentSchaal), the start for a new viewport
 * @param {Array<object>} [userPresets]
 */
export function initialViewportForm(data = {}, region = null, pageScale = null, userPresets = []) {
  const initial = data.initial || {};
  const pick = Number(data.pickedPoints) > 0 ? { referencePixelLength: Number(data.pickedPoints) } : {};
  if (initial.form && typeof initial.form === 'object') {
    // Back from Calibrate (or its cancel): the form as the user left it.
    return initialSetScaleForm({ ...pick, draft: initial.form }, null, userPresets);
  }
  // A new viewport starts at the page scale (the tool drew it at 1:100 mm);
  // an existing one at its own.
  const scale = (initial.scaleString ? viewportScale(initial) : null)
    || (data.isNew && pageScale?.pixelsPerUnit > 0 ? pageScale : null)
    || viewportScale(region);
  return initialSetScaleForm(pick, scale, userPresets);
}

/**
 * The viewport values for pasViewportToe from the form and label, or
 * {error:'invalidEquation'} while the equation is incomplete
 * ({error:'ambiguousNumber'} for 1,000 where the decimal mark is a point,
 * {error:'scaleOutOfRange'} for a ratio a 1:N cannot carry;
 * `entry.decimal`: the user's decimal mark, the device's when left out).
 * `opened`: the viewport and the form as the dialog opened ({region, form}).
 * While the form still shows that equation (only the name or the precision
 * was edited), the viewport's scale, unit and equation are returned as they
 * are stored, bit for bit: the fields show a stored ratio to ten digits, and
 * a scale worked out again from them would move every measurement in it.
 * @returns {{label:string, scaleString:string, units:string, precision:number|string, equation?:object}
 *   | {error:string}}
 */
export function viewportValuesFromForm(form, label, opened = null, entry = undefined) {
  const typed = parseScaleEquation(form.paperText, form.paperUnit, form.realText, form.realUnit, entry);
  // After Calibrate the paper field shows the picked distance to 4 decimals;
  // the scale comes from the exact picked length (as in Set Scale), so the
  // picked distance reads the typed real length.
  const exactPaper = typed ? referencePaperValue(form) : null;
  const eq = exactPaper ? { ...typed, paperValue: exactPaper } : typed;
  const n = eq ? equationRatio(eq) : null;
  if (!n) return { error: equationProblem(form, entry) };
  const precision = validPrecision(form.precision, eq.realUnit) ? form.precision : defaultPrecision(eq.realUnit);
  const kept = opened?.region ? unchangedScale(form, { scale: viewportScale(opened.region), form: opened.form }) : null;
  if (kept && kept.unit === eq.realUnit) {
    return { label: String(label ?? ''), scaleString: opened.region.scaleString, units: opened.region.units, precision,
      ...(opened.region.equation ? { equation: { ...opened.region.equation } } : {}) };
  }
  // A ratio a plain 1:N cannot carry (below 1:0.000001, 1:10^21 and up) is
  // refused here with its reason, never stored as an empty scale.
  const scaleString = viewportScaleString(n);
  if (!scaleString) return { error: 'scaleOutOfRange' };
  return { label: String(label ?? ''), scaleString, units: eq.realUnit, precision, equation: { ...eq } };
}
