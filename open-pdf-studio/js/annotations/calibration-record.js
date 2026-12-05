// How a page scale was calibrated, kept with the scale: the two picked
// points and their distance, the known length typed for them, who set it
// and when, and every check against a second known dimension (its points,
// the known length, what the scale measures, the disagreement as a
// percentage and as a length). A check never changes the scale.
//
// Stored on the page scale (doc.pageScales[page].calibration) and in the
// PDF as /OPS_CalibrationV1 (JSON text) on the editor's page-scale viewport
// (pdf/pagina-schaal-vp.js), beside an unchanged /Measure dictionary.
// No app state and no imports: the PDF viewport reader (also run in the
// pdf-lib worker) reads it. Node tests every rule.

const SCALE_UNITS = Object.freeze(['mm', 'cm', 'm', 'in', 'ft']);
// The same table as scale-entry.js (which brings the app's store with it).
const INCHES_PER_UNIT = Object.freeze({ mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254, in: 1, ft: 12 });

export const CALIBRATION_KEY = 'OPS_CalibrationV1';
/** Checks kept per calibration (the newest). */
export const MAX_CHECKS = 20;
const MAX_TEXT = 200;

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const positive = (n) => finite(n) && n > 0;
const text = (s) => (typeof s === 'string' ? s.trim().slice(0, MAX_TEXT) : '');
const isoTime = (s) => (typeof s === 'string' && !Number.isNaN(Date.parse(s)) ? s.slice(0, 40) : '');

function validPoints(points) {
  if (!Array.isArray(points) || points.length !== 2) return null;
  const out = points.map((p) => (p && finite(p.x) && finite(p.y) ? { x: p.x, y: p.y } : null));
  return out.every(Boolean) ? out : null;
}

/** A check against a second known dimension, sanitised, or null. */
export function validCheck(check) {
  if (!check || typeof check !== 'object') return null;
  const points = validPoints(check.points);
  if (!points || !positive(check.pickedPt) || !positive(check.known) || !SCALE_UNITS.includes(check.unit)) return null;
  if (!positive(check.measured) || !finite(check.errorPct) || !finite(check.difference)) return null;
  const out = { points, pickedPt: check.pickedPt, known: check.known, unit: check.unit,
    measured: check.measured, errorPct: check.errorPct, difference: check.difference };
  const by = text(check.by);
  const at = isoTime(check.at);
  if (by) out.by = by;
  if (at) out.at = at;
  return out;
}

/**
 * A calibration record, sanitised, or null when it is not one.
 * @param {any} cal
 * @returns {{method:'two-point', points:Array<{x:number,y:number}>, pickedPt:number,
 *   paperValue:number, paperUnit:string, known:number, unit:string, by?:string, at?:string,
 *   checks?:Array<object>}|null}
 */
export function validCalibration(cal) {
  if (!cal || typeof cal !== 'object' || cal.method !== 'two-point') return null;
  const points = validPoints(cal.points);
  if (!points || !positive(cal.pickedPt) || !positive(cal.known) || !SCALE_UNITS.includes(cal.unit)) return null;
  if (!positive(cal.paperValue) || !SCALE_UNITS.includes(cal.paperUnit)) return null;
  const out = { method: 'two-point', points, pickedPt: cal.pickedPt,
    paperValue: cal.paperValue, paperUnit: cal.paperUnit, known: cal.known, unit: cal.unit };
  const by = text(cal.by);
  const at = isoTime(cal.at);
  if (by) out.by = by;
  if (at) out.at = at;
  const checks = Array.isArray(cal.checks) ? cal.checks.map(validCheck).filter(Boolean).slice(-MAX_CHECKS) : [];
  if (checks.length) out.checks = checks;
  return out;
}

/**
 * The record of a two-point calibration.
 * @param {{points:Array<{x:number,y:number}>, pickedPt:number, paperValue:number, paperUnit:string,
 *   known:number, unit:string, by?:string, at?:string}} args
 */
export function calibrationRecord({ points, pickedPt, paperValue, paperUnit, known, unit, by = '', at = '' }) {
  return validCalibration({ method: 'two-point', points, pickedPt, paperValue, paperUnit, known, unit, by, at });
}

/**
 * The check of a scale against a second known dimension: what the scale
 * measures for the picked distance, in the known length's unit, and how far
 * that is from the known length (per cent, signed: + when the scale
 * measures long; and the same as a length). Null when unusable.
 * @param {{points:Array<{x:number,y:number}>, pickedPt:number, scale:{pixelsPerUnit:number, unit:string},
 *   known:number, unit:string, by?:string, at?:string}} args
 */
export function checkRecord({ points, pickedPt, scale, known, unit, by = '', at = '' }) {
  // As scale-check.js scaleCheck: the picked distance in the known length's unit.
  const ppu = Number(scale?.pixelsPerUnit);
  const from = INCHES_PER_UNIT[scale?.unit];
  const to = INCHES_PER_UNIT[unit];
  if (!(pickedPt > 0) || !(ppu > 0) || !from || !to || !(known > 0)) return null;
  const measured = ((pickedPt / ppu) * from) / to;
  return validCheck({ points, pickedPt, known, unit, measured, errorPct: ((measured - known) / known) * 100,
    difference: measured - known, by, at });
}

/** A page scale with `check` added to its calibration (a new object); null when it has none. */
export function scaleWithCheck(scaleData, check) {
  const cal = validCalibration(scaleData?.calibration);
  const ok = validCheck(check);
  if (!cal || !ok) return null;
  return { ...scaleData, calibration: { ...cal, checks: [...(cal.checks || []), ok].slice(-MAX_CHECKS) } };
}

/** The JSON text written to /OPS_CalibrationV1, or '' when there is no record. */
export function calibrationToJson(cal) {
  const ok = validCalibration(cal);
  return ok ? JSON.stringify({ v: 1, ...ok }) : '';
}

/** A record read from /OPS_CalibrationV1 text, or null. */
export function calibrationFromJson(json) {
  if (typeof json !== 'string' || !json || json.length > 64 * 1024) return null;
  try {
    const d = JSON.parse(json);
    return d && d.v === 1 ? validCalibration(d) : null;
  } catch {
    return null;
  }
}

/** A length with up to five significant digits: 12.346, 0.0254. */
export function shortNumber(n) {
  return finite(n) ? String(Number(n.toPrecision(5))) : '';
}

/** "+0.42 % (+0.021 ft)": a check's disagreement as a percentage and as a length. */
export function disagreementText(check) {
  if (!check || !finite(check.errorPct) || !finite(check.difference)) return '';
  const sign = (n) => (n >= 0 ? '+' : '');
  return `${sign(check.errorPct)}${check.errorPct.toFixed(2)} % (${sign(check.difference)}${shortNumber(check.difference)} ${check.unit})`;
}

const fill = (fallback, vars = {}) => fallback.replace(/\{\{(\w+)\}\}/gu, (_m, k) => String(vars[k] ?? ''));

/**
 * One line on how a scale was calibrated: "Calibrated on two points:
 * 12.5 ft, by A. Field, 2026-12-04. Last check: +0.42 % (+0.021 ft)."
 * '' without a record.
 * @param {any} calibration
 * @param {(key:string, fallback:string, vars?:object) => string} [t]
 */
export function calibrationSummaryText(calibration, t = (_k, fallback, vars) => fill(fallback, vars)) {
  const cal = validCalibration(calibration);
  if (!cal) return '';
  const known = `${shortNumber(cal.known)} ${cal.unit}`;
  // The day it was set, in the operator's own time zone.
  const when = cal.at ? new Date(cal.at) : null;
  const pad = (n) => String(n).padStart(2, '0');
  const date = when && !Number.isNaN(when.getTime())
    ? `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}` : '';
  const who = [cal.by, date].filter(Boolean).join(', ');
  let line = who
    ? t('calibration.summaryBy', 'Calibrated on two points: {{known}}, by {{who}}.', { known, who })
    : t('calibration.summary', 'Calibrated on two points: {{known}}.', { known });
  const last = cal.checks?.[cal.checks.length - 1];
  if (last) line += ` ${t('calibration.lastCheck', 'Last check: {{diff}}.', { diff: disagreementText(last) })}`;
  return line;
}
