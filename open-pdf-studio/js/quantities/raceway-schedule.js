// Raceway schedule (the external editor's Legend / Markups Summary for raceways): one row
// per run tag and size ('F-3' + '3/4" EMT'), or per size when the runs carry
// no tag, with the number of runs, the developed length, the fittings by
// angle and, for conduit, the worst pull section's bends. Lengths add up only
// when every run of a row has the same unit and calibration state; an
// uncalibrated row stays in page units with "Scale not set" (never feet).
// Pure, so node tests it; MeasurementsPanel shows it and places it on the
// page as a scheduleTable, the same way as the measurement legend.

import { measureKindType } from '../annotations/measure-extras.js';
import { ambiguousCount, ambiguousTotalNote } from '../annotations/ambiguous-mark.js';
import { normalizeRaceway, racewayLabel, NEC_MAX_BENDS, RACEWAY_KINDS } from '../annotations/raceway.js';
import { FITTING_ORDER, fittingKey, fittingRank, fittingTitle } from '../annotations/runs/fittings.js';

export { FITTING_ORDER };

const UNCALIBRATED = /^pt$/u;

/** Is `ann` a raceway run (a measurePerimeter with measureKind 'raceway')? */
export function isRaceway(ann) {
  return !!ann && measureKindType(ann) === 'measureRaceway';
}


/** The bend total per pull section of a run: [180, 45]; [] when unknown. */
export function runBendSections(ann) {
  if (Array.isArray(ann?.measureBendSections) && ann.measureBendSections.length) {
    return ann.measureBendSections.filter(Number.isFinite);
  }
  return Number.isFinite(ann?.measureBendTotal) ? [ann.measureBendTotal] : [];
}

/** Bends per pull section as text: '180° | 45°' ('' when unknown). */
export function runBendsText(ann) {
  return runBendSections(ann).map(v => `${Math.round(v)}°`).join(' | ');
}

/**
 * @typedef {object} RacewayRow
 * @property {string} key
 * @property {string} tag        run tag, '' when untagged
 * @property {string} size       size label ('3/4" EMT', '24" Ladder tray, 4" rail')
 * @property {'conduit'|'tray'} kind
 * @property {string} color      colour of the first run
 * @property {number} count      number of runs
 * @property {{value:number, unit:string, calibrated:boolean}|null} total  developed length
 * @property {'mixed'|'none'|null} noTotal  why there is no total
 * @property {Array<{angle:number|string, count:number}>} fittings  in FITTING_ORDER
 * @property {number|null} bendMax  conduit: the worst pull section of any run (degrees)
 * @property {boolean} over360      conduit: a run has a section over 360°
 * @property {number|null} hangers  supports (straps, hangers) of the calibrated runs; null when none is known
 * @property {{value:number, unit:string}|null} area  duct: sheet metal surface of the calibrated runs (one unit)
 * @property {string[]} ids
 */

/**
 * The schedule rows of `annotations`.
 * @param {Array<object>} annotations
 * @param {{page?:number|null}} [options]  page: only that page; null/undefined: the whole document
 * @returns {RacewayRow[]}
 */
export function racewaySchedule(annotations, options = {}) {
  const page = options.page ?? null;
  const groups = new Map();
  for (const ann of annotations || []) {
    if (!isRaceway(ann)) continue;
    if (page != null && ann.page !== page) continue;
    const rw = normalizeRaceway(ann.raceway);
    const tag = rw.tag || '';
    const size = String(ann.subject ?? '').trim() || racewayLabel(rw);
    const key = `${tag}\u0000${rw.kind}\u0000${size}`;
    let g = groups.get(key);
    if (!g) {
      const c = ann.strokeColor || ann.color;
      groups.set(key, g = { key, tag, size, kind: rw.kind, color: typeof c === 'string' && c ? c : '#000000', items: [] });
    }
    g.items.push(ann);
  }
  const rows = [...groups.values()].map(g => {
    const row = { key: g.key, tag: g.tag, size: g.size, kind: g.kind, color: g.color, count: g.items.length,
      total: null, noTotal: null, fittings: [], bendMax: null, over360: false, hangers: null, area: null,
      ids: g.items.map(a => a.id).filter(id => id != null) };
    // Length: one unit and one calibration state, or no total.
    const measured = g.items.filter(a => Number.isFinite(a.measureValue));
    if (!measured.length) row.noTotal = 'none';
    else {
      const units = new Set(measured.map(a => a.measureUnit || ''));
      const calib = new Set(measured.map(a => a.measureCalibrated !== false && !UNCALIBRATED.test(a.measureUnit || '')));
      const unit = [...units][0];
      if (units.size !== 1 || !unit || calib.size !== 1 || measured.length !== g.items.length) row.noTotal = 'mixed';
      else {
        // Runs whose points lie under two scales with none chosen (their label ends in (?)).
        const ambiguous = ambiguousCount(measured);
        row.total = { value: measured.reduce((s, a) => s + a.measureValue, 0), unit, calibrated: [...calib][0],
          ...(ambiguous ? { unclearScale: ambiguous } : {}) };
      }
    }
    // Fittings by kind.
    const counts = new Map();
    for (const a of g.items) {
      for (const f of Array.isArray(a.measureFittings) ? a.measureFittings : []) {
        const n = Number(f?.count);
        if (!(n > 0)) continue;
        const k = fittingKey(f.angle);
        counts.set(k, (counts.get(k) || 0) + n);
      }
    }
    row.fittings = [...counts.entries()].sort((a, b) => fittingRank(a[0]) - fittingRank(b[0]))
      .map(([angle, count]) => ({ angle, count }));
    // Supports: only from runs with a physical length (measureHangers).
    const hung = g.items.filter(a => Number.isInteger(a.measureHangers));
    if (hung.length) row.hangers = hung.reduce((s, a) => s + a.measureHangers, 0);
    // Duct surface: only when every run has one, in one unit.
    const sheet = g.items.filter(a => Number.isFinite(a.measureDuctArea));
    const aUnits = new Set(sheet.map(a => a.measureAreaUnit));
    if (sheet.length && sheet.length === g.items.length && aUnits.size === 1) {
      row.area = { value: sheet.reduce((s, a) => s + a.measureDuctArea, 0), unit: [...aUnits][0] };
    }
    // NEC bends (conduit): the worst pull section of any run.
    if (g.kind === 'conduit') {
      for (const a of g.items) {
        const secs = runBendSections(a);
        if (!secs.length) continue;
        const max = Math.max(...secs);
        row.bendMax = row.bendMax == null ? max : Math.max(row.bendMax, max);
        if (a.measureBendWarning || max > NEC_MAX_BENDS + 0.5) row.over360 = true;
      }
    }
    return row;
  });
  const cmp = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  rows.sort((a, b) => (a.tag ? 0 : 1) - (b.tag ? 0 : 1) || cmp(a.tag, b.tag)
    || RACEWAY_KINDS.indexOf(a.kind) - RACEWAY_KINDS.indexOf(b.kind) || cmp(a.size, b.size));
  return rows;
}

/**
 * The text of a row's length: `format` is formatMeasurement (feet-inches for
 * imperial lengths, "Scale not set · 450 pt" when uncalibrated);
 * `labels.mixed` / `labels.none` when there is no total.
 */
export function racewayLengthText(row, format, labels = {}) {
  if (row.total) {
    const text = format({ value: row.total.value, unit: row.total.unit, calibrated: row.total.calibrated });
    const note = ambiguousTotalNote(row.total.unclearScale);
    return note ? `${text} (${note})` : text;
  }
  if (row.noTotal === 'mixed') return labels.mixed ?? 'Mixed or unknown units';
  return labels.none ?? '';
}

/** A row's worst bends as text: '270°', '450° ⚠' ('' for tray). */
export function racewayBendText(row) {
  if (row.bendMax == null) return '';
  return `${Math.round(row.bendMax)}°${row.over360 ? ' ⚠' : ''}`;
}

/** Fitting kinds that occur in `rows`, in FITTING_ORDER. */
export function scheduleFittingKinds(rows) {
  const present = new Set((rows || []).flatMap(r => r.fittings.map(f => fittingKey(f.angle))));
  return [...present].sort((a, b) => fittingRank(a) - fittingRank(b));
}

const CHAR_W = 5.6, PAD = 12, MIN_COL = 64, MAX_COL = 140;

/**
 * The schedule as scheduleTable content ({title, columns, rows, width, height}),
 * the shape legendTable gives, for placing it on the page. A Tag column only
 * when a row has a tag, one column per fitting kind in use, a Max bends
 * column only when there is conduit.
 * @param {RacewayRow[]} rows
 * @param {{title:string, tag:string, size:string, runs:string, length:string, bends:string,
 *   fitting?:(kind:number|string)=>string, mixed?:string, none?:string}} labels
 * @param {(m:object)=>string} format  formatMeasurement
 * @param {{maxWidth?:number}} [options]  maxWidth: narrow the columns (cells clip) to fit the page
 */
export function racewayScheduleTable(rows, labels, format, options = {}) {
  const withTag = rows.some(r => r.tag);
  const withBends = rows.some(r => r.kind === 'conduit');
  const withSupports = rows.some(r => r.hangers != null);
  const withArea = rows.some(r => r.area);
  const kinds = scheduleFittingKinds(rows);
  const fittingName = (k) => labels.fitting?.(k) ?? fittingTitle(k);
  const columns = [...(withTag ? [labels.tag] : []), labels.size, labels.runs, labels.length,
    ...kinds.map(fittingName), ...(withBends ? [labels.bends] : []), ...(withSupports ? [labels.supports ?? 'Supports'] : []),
    ...(withArea ? [labels.area ?? 'Area'] : [])];
  const tableRows = rows.map(r => {
    const by = new Map(r.fittings.map(f => [f.angle, f.count]));
    return { cells: [
      ...(withTag ? [r.tag] : []),
      r.size,
      String(r.count),
      racewayLengthText(r, format, labels),
      ...kinds.map(k => (by.has(k) ? String(by.get(k)) : '')),
      ...(withBends ? [racewayBendText(r)] : []),
      ...(withSupports ? [r.hangers != null ? String(r.hangers) : ''] : []),
      ...(withArea ? [r.area ? `${Number(r.area.value.toFixed(1))} ${r.area.unit}` : ''] : []),
    ] };
  });
  // Equal columns (the table draws them so): wide enough for the longest cell.
  const longest = Math.max(0, ...columns.map(c => String(c).length),
    ...tableRows.flatMap(r => r.cells.map(c => String(c).length)));
  let colW = Math.min(MAX_COL, Math.max(MIN_COL, longest * CHAR_W + PAD));
  if (options.maxWidth > 0) colW = Math.max(MIN_COL / 2, Math.min(colW, options.maxWidth / columns.length));
  colW = Math.floor(colW);
  return { title: labels.title, columns, rows: tableRows, width: columns.length * colW, height: 22 + tableRows.length * 18 };
}
