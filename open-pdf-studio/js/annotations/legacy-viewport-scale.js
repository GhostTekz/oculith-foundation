// "Set Viewport Scale" (the legacy viewport markup, type 'viewport') without
// the UI: what the dialog shows when it opens on a viewport and what Apply
// stores. ViewportScaleDialog.jsx only binds these to controls, so node
// tests that an Apply nobody edited changes nothing.
//
// A viewport stores pixelsPerUnit (PDF points per unit), its unit and, for a
// ratio, scaleRatio ("1:100").

import { isThousandsGroup, ratioToDouble, readDecimal } from '../core/typed-decimal.js';
import { entryDecimalMark } from '../core/typed-number.js';
import { exactScaleString, parseScaleString, ratioPointsPerUnit } from './scale-string.js';

export const VIEWPORT_PRESET_RATIOS = Object.freeze([
  10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 1250, 2000, 2500, 5000,
]);

/** Points per millimetre at 1:`ratio`, as the preset list stores it. */
export const presetPixelsPerUnit = (ratio) => 72 / (25.4 * ratio);

const SCALE_FIELDS = ['mode', 'presetRatio', 'customValue', 'customUnit', 'refPixels'];

/**
 * The preset a viewport's scale is, or null. Only a scale the list can show
 * as it is stored: a listed 1:N, in millimetres, with the points per unit
 * of that ratio. 1:53.4, or 1:48 in feet, is not a preset: shown as one it
 * read 1:100 mm, and Apply stored that.
 */
export function viewportPreset(ann) {
  const n = Number(String(ann?.scaleRatio || '').match(/^1:(\d+)$/)?.[1]);
  if (!VIEWPORT_PRESET_RATIOS.includes(n) || ann.unit !== 'mm') return null;
  const ppu = presetPixelsPerUnit(n);
  return Math.abs(ann.pixelsPerUnit - ppu) <= 1e-12 * ppu ? n : null;
}

/**
 * The dialog's fields when it opens.
 * @param {object|null} ann    the viewport
 * @param {boolean} [isNew]    just drawn (the tool gave it 1:100 mm)
 * @returns {{mode:'preset'|'custom', presetRatio:string, customValue:string,
 *   customUnit:string, refPixels:string, name:string}}
 */
export function openedViewportScale(ann, isNew = false) {
  const preset = ann ? viewportPreset(ann) : null;
  const hasScale = !!ann && ann.pixelsPerUnit > 0;
  // A scale that is no preset opens as what is stored: so many points for
  // one unit. String() of a number reads back as the same number.
  const custom = hasScale && preset == null;
  return {
    mode: !custom && (isNew || preset != null) ? 'preset' : 'custom',
    presetRatio: String(preset ?? 100),
    customValue: custom ? '1' : '',
    customUnit: ann?.unit || 'mm',
    refPixels: custom ? String(ann.pixelsPerUnit) : '',
    name: ann?.name || '',
  };
}

// A field of the custom scale: a positive number, read whole or not at all.
// A thousands group written with the mark that is not the region's (1,000
// where the mark is a point) is refused, never read as 1.
function positive(text, decimal) {
  const s = String(text ?? '').trim();
  if (decimal !== 'either' && isThousandsGroup(s, decimal)) return null;
  const r = readDecimal(s);
  if (!r || r.n === 0n) return null;
  const n = ratioToDouble(r.n, r.d);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * What Apply stores for the dialog's fields:
 *  - { kind: 'same' }: nothing was edited on an existing viewport, so its
 *    scale, unit, ratio and name stay as they are, bit for bit;
 *  - { kind: 'store', pixelsPerUnit, unit, scaleRatio, name };
 *  - { kind: 'invalid' }: the fields are no scale; nothing is stored.
 * While only the name was edited the stored scale is kept as it is.
 * @param {object} fields   the dialog's fields now
 * @param {object} opened   openedViewportScale() of the same viewport
 * @param {object} ann      the viewport
 * @param {boolean} [isNew]
 * @param {{decimal?:'.'|','|'either'}} [entry]  the mark typed numbers are read with (entryDecimalMark)
 */
export function viewportScaleApply(fields, opened, ann, isNew = false, { decimal = entryDecimalMark() } = {}) {
  const scaleSame = !isNew && ann?.pixelsPerUnit > 0 && SCALE_FIELDS.every((k) => fields[k] === opened[k]);
  const nameSame = fields.name === opened.name;
  if (scaleSame && nameSame) return { kind: 'same' };
  let scale;
  if (scaleSame) {
    scale = { pixelsPerUnit: ann.pixelsPerUnit, unit: ann.unit, scaleRatio: ann.scaleRatio || '' };
  } else if (fields.mode === 'preset') {
    const ratio = Number(fields.presetRatio);
    if (!VIEWPORT_PRESET_RATIOS.includes(ratio)) return { kind: 'invalid' };
    scale = { pixelsPerUnit: presetPixelsPerUnit(ratio), unit: 'mm', scaleRatio: `1:${ratio}` };
  } else {
    const real = positive(fields.customValue, decimal);
    const points = positive(fields.refPixels, decimal);
    if (real == null || points == null) return { kind: 'invalid' };
    scale = { pixelsPerUnit: points / real, unit: fields.customUnit, scaleRatio: '' };
  }
  const name = nameSame && ann?.name ? ann.name : (fields.name || scale.scaleRatio || 'Viewport');
  return { kind: 'store', ...scale, name };
}

/**
 * What a ratio given to the viewport's Scale property stores (the
 * Properties list, or a typed 53.4):
 *  - { kind: 'same' }: it is the ratio the viewport has;
 *  - { kind: 'store', pixelsPerUnit, unit, scaleRatio }: 1:N in the
 *    viewport's own unit. The ratio is read whole (53.4 was cut to 53) and
 *    the unit stays (it was forced to millimetres);
 *  - { kind: 'invalid' }: the text is no ratio above zero.
 * @param {object} ann    the viewport
 * @param {string|number} value  N, or "1:N"
 */
export function viewportRatioCommit(ann, value, { decimal = entryDecimalMark() } = {}) {
  const text = String(value ?? '').trim().replace(/^1\s*:\s*/, '');
  const n = positive(text, decimal);
  const scaleRatio = n == null ? null : exactScaleString(n);
  const unit = ann?.unit || 'mm';
  const pixelsPerUnit = scaleRatio ? ratioPointsPerUnit(n, unit) : null;
  if (!pixelsPerUnit) return { kind: 'invalid' };
  if (parseScaleString(ann?.scaleRatio) === n && ann.pixelsPerUnit > 0) return { kind: 'same' };
  return { kind: 'store', pixelsPerUnit, unit, scaleRatio };
}
