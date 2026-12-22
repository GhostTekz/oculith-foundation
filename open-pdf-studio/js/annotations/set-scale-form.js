// Set Scale dialog rules without the UI: what the dialog shows when it opens
// (an existing page scale, a scale detected in the title block, the result
// of a Calibrate pick or a measurement line, a draft kept while the pick
// ran) and what Apply commits. SetScaleDialog.jsx only binds these to
// controls, so node tests the whole path.

import { SCALE_UNITS } from './scale-entry.js';
import {
  builtInPreset, equationFromScale, fieldText, isImperialUnit, matchingPreset,
  paperLengthFromPoints, parseScaleEquation, presetEquation, scaleDataFromEquation, equationHasThousandsGroup,
} from './scale-presets.js';
import { defaultPrecision, validPrecision } from './measure-precision.js';
import { parsePageRange } from './page-range.js';
import { calibrationRecord } from './calibration-record.js';

const PAGE_MODES = new Set(['all', 'current', 'custom']);

/**
 * @typedef {object} SetScaleForm
 * @property {'all'|'current'|'custom'} pagesMode
 * @property {string} rangeText
 * @property {string} presetId      built-in or user preset id, or 'custom'
 * @property {string} paperText
 * @property {string} paperUnit
 * @property {string} realText
 * @property {string} realUnit
 * @property {number|string} precision
 * @property {boolean} fromReference  the paper length is a picked/line length
 * @property {{pickedPt:number, points?:Array<{x:number,y:number}>, paperText:string, paperUnit:string}|null} [reference]
 *   the exact picked distance behind the paper field (Calibrate): the field
 *   shows it to 4 decimals, the scale is computed from the exact length
 *   while the field still shows that text
 * @property {'real'|null} focus     the field to focus on open
 */

/**
 * The equation for a scale found in the title block: an architectural or
 * engineering scale (1/4" = 1'-0") opens as inches = feet so it matches its
 * preset; a metric 1:N as millimetres.
 */
export function equationForDetected(ratio, imperial = false) {
  return imperial
    ? { paperValue: 1, paperUnit: 'in', realValue: ratio / 12, realUnit: 'ft' }
    : { paperValue: 1, paperUnit: 'mm', realValue: ratio, realUnit: 'mm' };
}

// Where drawings are dimensioned in feet and inches.
const IMPERIAL_REGIONS = new Set(['US', 'LR', 'MM']);

/**
 * The units a new scale starts in: 'imperial' (feet and inches) where the
 * locale's region uses them, else 'metric'. Both are in the dialog either way.
 */
export function defaultScaleSystem(locale = (typeof navigator !== 'undefined' && navigator.language) || '') {
  const region = String(locale).split(/[-_]/)[1]?.toUpperCase();
  return region && IMPERIAL_REGIONS.has(region) ? 'imperial' : 'metric';
}

function withEquation(form, eq, userPresets) {
  const preset = matchingPreset(eq, userPresets);
  // A built-in preset shows its own two sides (1/4 in = 1 ft), never its
  // paper side next to this equation's real side: 1 in = 4 ft is the same
  // scale, but 1/4 in = 4 ft is four times smaller.
  if (preset && !preset.user && preset.paperUnit === eq.paperUnit) {
    const own = presetEquation(preset, eq.realUnit);
    return { ...form, presetId: preset.id, paperText: own.paperText, paperUnit: own.paperUnit,
      realText: own.realText, realUnit: own.realUnit };
  }
  return { ...form, presetId: preset ? preset.id : 'custom',
    paperText: fieldText(eq.paperValue), paperUnit: eq.paperUnit,
    realText: fieldText(eq.realValue), realUnit: eq.realUnit };
}

/**
 * The form when the dialog opens.
 * @param {object} data   dialog data: pageNum, detectedRatio, referencePixelLength, draft,
 *   sheetUnits ('imperial' | 'metric': the units of the sheet's scale notes)
 * @param {object|null} scale  the page's current scale (paginaOfDocumentSchaal)
 * @param {Array<object>} [userPresets]
 * @returns {SetScaleForm}
 */
export function initialSetScaleForm(data = {}, scale = null, userPresets = [], { system = defaultScaleSystem() } = {}) {
  // A page without a scale starts at the usual scale of the units used
  // where the app runs: 1/4" = 1'-0" (feet and inches), else 1:100.
  const startId = system === 'imperial' ? 'arch:1/4' : 'metric:100';
  const start = builtInPreset(startId);
  const startEq = presetEquation(start, start.realUnit);
  /** @type {SetScaleForm} */
  let form = { pagesMode: 'current', rangeText: '', presetId: startId,
    paperText: startEq.paperText, paperUnit: startEq.paperUnit, realText: startEq.realText, realUnit: startEq.realUnit,
    precision: defaultPrecision(startEq.realUnit), fromReference: false, focus: null };

  const existing = equationFromScale(scale);
  if (existing) {
    form = withEquation(form, existing, userPresets);
    form.precision = validPrecision(scale.precision, existing.realUnit) ? scale.precision : defaultPrecision(existing.realUnit);
  } else {
    const detected = Number(data.detectedRatio);
    if (Number.isFinite(detected) && detected > 0) {
      form = withEquation(form, equationForDetected(detected, data.detectedImperial === true), userPresets);
      form.precision = defaultPrecision(form.realUnit);
    }
  }

  const draft = data.draft;
  if (draft && typeof draft === 'object') {
    if (PAGE_MODES.has(draft.pagesMode)) form.pagesMode = draft.pagesMode;
    if (typeof draft.rangeText === 'string') form.rangeText = draft.rangeText;
    if (SCALE_UNITS.includes(draft.paperUnit)) form.paperUnit = draft.paperUnit;
    if (SCALE_UNITS.includes(draft.realUnit)) form.realUnit = draft.realUnit;
    if (typeof draft.paperText === 'string') form.paperText = draft.paperText;
    if (typeof draft.realText === 'string') form.realText = draft.realText;
    if (typeof draft.presetId === 'string') form.presetId = draft.presetId;
    form.precision = validPrecision(draft.precision, form.realUnit) ? draft.precision : defaultPrecision(form.realUnit);
  }

  const points = Number(data.referencePixelLength);
  if (points > 0) {
    // 72 pt = 1 in on paper. Imperial scales measure paper in inches and
    // real lengths in feet; metric ones both in mm. With no scale yet, the
    // sheet's own units (its scale notes, sheet-units.js), else inches and
    // feet as before.
    if (!draft && !existing) {
      const units = data.sheetUnits === 'metric' ? 'metric' : 'imperial';
      form.paperUnit = units === 'imperial' ? 'in' : 'mm';
      form.realUnit = units === 'imperial' ? 'ft' : 'mm';
      form.precision = defaultPrecision(form.realUnit);
    }
    const paper = paperLengthFromPoints(points, form.paperUnit);
    form.paperText = fieldText(Number(paper.toFixed(4)));
    form.realText = '';
    form.presetId = 'custom';
    form.fromReference = true;
    form.focus = 'real';
    const picked = Array.isArray(data.referencePoints) && data.referencePoints.length === 2
      && data.referencePoints.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
      ? data.referencePoints.map((p) => ({ x: p.x, y: p.y })) : null;
    form.reference = { pickedPt: points, paperText: form.paperText, paperUnit: form.paperUnit, ...(picked ? { points: picked } : {}) };
  }
  return form;
}

/**
 * The paper length of a calibrated form, in its paper unit: the exact picked
 * distance while the paper field still shows it (the field is rounded to 4
 * decimals: on a short reference that is more than 0.01 %), else the typed
 * value. Null when the form is not a calibration.
 */
export function referencePaperValue(form) {
  const ref = form?.fromReference ? form.reference : null;
  if (!ref || !(ref.pickedPt > 0)) return null;
  if (form.paperUnit === ref.paperUnit && String(form.paperText).trim() === ref.paperText) {
    return paperLengthFromPoints(ref.pickedPt, form.paperUnit);
  }
  return null;
}

/**
 * The form after the paper unit changes. A picked distance (Calibrate) is a
 * length on the sheet: while the paper field still shows it, it is converted
 * to the new unit (2 in becomes 50.8 mm) and stays the exact picked length.
 * Keeping the number made the scale 25.4 times off between inches and
 * millimetres. A paper length the user typed keeps its number: there the
 * unit is part of what is being typed, with the ratio shown beside it.
 */
export function changePaperUnit(form, unit) {
  if (!SCALE_UNITS.includes(unit)) return form;
  if (referencePaperValue(form) == null) return { ...form, paperUnit: unit, fromReference: false };
  const paper = paperLengthFromPoints(form.reference.pickedPt, unit);
  const paperText = fieldText(Number(paper.toFixed(4)));
  return { ...form, paperUnit: unit, paperText, fromReference: true,
    reference: { ...form.reference, paperText, paperUnit: unit } };
}

/**
 * The form after the real unit changes. A built-in preset stays the same
 * scale when the unit is of its own system (1:100 in m is 1 mm = 0.1 m);
 * otherwise the typed number keeps its meaning in the new unit. A new unit
 * starts at its default precision.
 */
export function changeRealUnit(form, unit) {
  if (!SCALE_UNITS.includes(unit)) return form;
  const preset = builtInPreset(form.presetId);
  let next = { ...form, realUnit: unit };
  if (preset && isImperialUnit(preset.realUnit) === isImperialUnit(unit)) {
    const eq = presetEquation(preset, unit);
    next = { ...next, paperText: eq.paperText, paperUnit: eq.paperUnit, realText: eq.realText };
  }
  if (unit !== form.realUnit || !validPrecision(next.precision, unit)) next.precision = defaultPrecision(unit);
  return next;
}

/**
 * The form after a preset is chosen (built-in or user), or 'custom'.
 * @param {SetScaleForm} form
 * @param {string} presetId
 * @param {Array<object>} userPresets
 */
export function choosePreset(form, presetId, userPresets = []) {
  const preset = builtInPreset(presetId) || userPresets.find(p => p.id === presetId) || null;
  if (!preset) return { ...form, presetId: 'custom' };
  const eq = presetEquation(preset, form.realUnit);
  const next = { ...form, presetId: preset.id, paperText: eq.paperText, paperUnit: eq.paperUnit,
    realText: eq.realText, realUnit: eq.realUnit, fromReference: false };
  if (next.realUnit !== form.realUnit || !validPrecision(next.precision, next.realUnit)) {
    next.precision = defaultPrecision(next.realUnit);
  }
  return next;
}

/** The preset an edited equation now equals, else 'custom'. */
export function presetAfterEdit(form, userPresets = []) {
  const eq = parseScaleEquation(form.paperText, form.paperUnit, form.realText, form.realUnit);
  const preset = eq ? matchingPreset(eq, userPresets) : null;
  return preset ? preset.id : 'custom';
}

/**
 * The pages a form applies to.
 * @returns {{pages:'all'|number[]} | {error:string}}
 */
export function setScalePages(form, { pageNum, pageCount }) {
  if (form.pagesMode === 'all') return { pages: 'all' };
  if (form.pagesMode === 'custom') {
    const r = parsePageRange(form.rangeText, pageCount);
    return r.error ? { error: `range.${r.error}` } : { pages: r.pages };
  }
  return { pages: [Number(pageNum) || 1] };
}

/**
 * Why a form's equation is no scale: 'ambiguousNumber' for 1,000 typed where
 * the decimal mark is a point (one thousand or one: refused, not guessed),
 * else 'invalidEquation'.
 */
export function equationProblem(form, entry) {
  return equationHasThousandsGroup(form.paperText, form.realText, entry) ? 'ambiguousNumber' : 'invalidEquation';
}

/**
 * What Apply commits: the page scale and its pages, or the error to show.
 * `target.decimal`: the user's decimal mark (the device's when left out).
 * @param {SetScaleForm} form
 * @param {{pageNum:number, pageCount:number}} target
 * @returns {{scaleData:object, pages:'all'|number[]} | {error:string}}
 */
export function setScaleCommit(form, target) {
  const pages = setScalePages(form, target);
  if (pages.error) return pages;
  const entry = target.decimal ? { decimal: target.decimal } : undefined;
  const typed = parseScaleEquation(form.paperText, form.paperUnit, form.realText, form.realUnit, entry);
  if (!typed) return { error: equationProblem(form, entry) };
  const exactPaper = referencePaperValue(form);
  const eq = exactPaper ? { ...typed, paperValue: exactPaper } : typed;
  const precision = validPrecision(form.precision, eq.realUnit) ? form.precision : defaultPrecision(eq.realUnit);
  const scaleData = scaleDataFromEquation(eq, { method: form.fromReference ? 'reference' : 'ratio', precision });
  if (!scaleData) return { error: 'invalidEquation' };
  // The scale itself left as it opened (only the precision or the pages
  // changed): the page's stored scale stays bit for bit, with how it was
  // calibrated. Re-deriving it from the shown fields would move every
  // measurement (a scale read back from a file carries more digits than
  // the fields show).
  const kept = unchangedScale(form, target.opened);
  if (kept && kept.unit === scaleData.unit) {
    return { scaleData: { ...JSON.parse(JSON.stringify(kept)), precision }, pages: pages.pages };
  }
  // A two-point calibration keeps how it was made (calibration-record.js):
  // the picked points, their distance, the known length, who and when.
  const ref = form.fromReference ? form.reference : null;
  if (ref?.points) {
    const calibration = calibrationRecord({
      points: ref.points, pickedPt: ref.pickedPt, paperValue: eq.paperValue, paperUnit: eq.paperUnit,
      known: eq.realValue, unit: eq.realUnit, by: target.operator || '', at: target.at || '',
    });
    if (calibration) scaleData.calibration = calibration;
  }
  return { scaleData, pages: pages.pages };
}

/**
 * The scale the dialog opened with, when the form still shows its equation
 * unchanged and no new calibration was picked; else null.
 * @param {object} form
 * @param {{ scale?: object|null, form?: object }} [opened]
 */
export function unchangedScale(form, opened) {
  const scale = opened?.scale;
  if (!scale || !opened.form || form.fromReference || !(Number(scale.pixelsPerUnit) > 0)) return null;
  const same = ['paperText', 'paperUnit', 'realText', 'realUnit']
    .every((k) => String(form[k] ?? '') === String(opened.form[k] ?? ''));
  return same ? scale : null;
}

/** "1:48" for the equation in the form, '' while it is incomplete. */
export function formRatioText(form) {
  const r = setScaleCommit({ ...form, pagesMode: 'all' }, { pageNum: 1, pageCount: 1 });
  return r.scaleData ? r.scaleData.scaleRatio : '';
}
