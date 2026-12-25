// Run takeoff: one discipline-aware schedule of every run in a document
// (conduit, cable tray, wireway, pipe, duct), totalled by system / service,
// material and size, with fittings and marks counted, supports, duct surface
// area, a table to place on the page and CSV
// (docs/reference/editor/pipe-and-duct-runs.md, "Run schedule").
//
// Lengths add up only when every run of a row has the same unit and is
// calibrated; an uncalibrated row keeps page points with "Scale not set" and
// the CSV never shows a physical length for it. Pure, so node tests it;
// MeasurementsPanel shows it.

import { csvCell } from '../core/csv-cell.js';
import { convertLength, measureKindType } from '../annotations/measure-extras.js';
import { ambiguousCount, ambiguousTotalNote } from '../annotations/ambiguous-mark.js';
import {
  normalizeRaceway, racewayLabel, runDiscipline, CONDUIT_TYPES, TRAY_STYLE_LABELS, WIREWAY_TYPE_LABELS, NEC_MAX_BENDS,
} from '../annotations/raceway.js';
import { fittingKey, fittingRank, fittingTitle } from '../annotations/runs/fittings.js';
import { pipeService, ductService, DISCIPLINES } from '../annotations/runs/services.js';
import { PIPE_MATERIALS } from '../annotations/runs/pipe-catalog.js';
import { DUCT_SHAPE_LABELS } from '../annotations/runs/duct-catalog.js';

/** Schedules the view offers: all runs, or one family. */
export const RUN_SCHEDULES = Object.freeze(['all', 'raceway', 'piping', 'duct']);
/** Which run kinds a schedule holds. */
const SCHEDULE_KINDS = Object.freeze({
  all: null, raceway: ['conduit', 'tray', 'wireway'], piping: ['pipe'], duct: ['duct'],
});
/** English titles (i18n: properties racewaySchedule.title*). The all-runs
 * view lists pipe and duct too, which are not raceways: the "Run schedule".
 * Conduit, tray and wireway are the "Raceway schedule". */
export const RUN_SCHEDULE_TITLES = Object.freeze({
  all: 'Run schedule', raceway: 'Raceway schedule', piping: 'Piping schedule', duct: 'Duct schedule',
});

/**
 * The schedule whose title a view takes. A family's view takes its own. The
 * all-runs view takes the one family's title when the runs are of one family
 * only (a drawing with conduit and tray alone shows the Raceway schedule),
 * else the Run schedule. `present` is runSchedulesPresent's answer.
 */
export function runScheduleTitleKey(schedule, present = []) {
  if (schedule !== 'all') return schedule;
  const families = (present || []).filter((s) => s !== 'all');
  return families.length === 1 ? families[0] : 'all';
}
/** Grouping: system + material + size (default), by tag too, by material, by system. */
export const RUN_GROUPINGS = Object.freeze(['size', 'tag', 'material', 'system']);

const UNCALIBRATED = /^pt$/u;
const fmtIn = (v) => String(Number(Number(v).toFixed(3)));
const KIND_ORDER = ['conduit', 'tray', 'wireway', 'pipe', 'duct'];

/**
 * What a run is in takeoff terms: discipline, system (service abbreviation,
 * or the raceway kind), its name, the material and the size on its own.
 */
export function runParts(rw) {
  if (rw.kind === 'pipe') {
    const s = pipeService(rw.service);
    return { discipline: s.discipline, system: s.abbr, systemName: s.name,
      material: PIPE_MATERIALS[rw.material]?.label || rw.material,
      size: `${rw.size}"${rw.insulationIn ? `, ${fmtIn(rw.insulationIn)}" insul.` : ''}` };
  }
  if (rw.kind === 'duct') {
    const s = ductService(rw.service);
    const size = rw.shape === 'round' ? `${fmtIn(rw.diaIn)}"Ø` : `${fmtIn(rw.widthIn)}×${fmtIn(rw.heightIn)}`;
    const material = [rw.material, rw.gauge ? (/ga/i.test(rw.gauge) ? rw.gauge : `${rw.gauge} ga`) : ''].filter(Boolean).join(' ');
    const extra = [rw.linerIn ? `${fmtIn(rw.linerIn)}" liner` : '', rw.insulationIn ? `${fmtIn(rw.insulationIn)}" insul.` : ''].filter(Boolean);
    return { discipline: 'mechanical', system: s.abbr, systemName: s.name,
      material: material || DUCT_SHAPE_LABELS[rw.shape], size: [size, ...extra].join(', ') };
  }
  if (rw.kind === 'tray') {
    return { discipline: 'electrical', system: 'Cable tray', systemName: 'Cable tray',
      material: TRAY_STYLE_LABELS[rw.trayStyle] || rw.trayStyle, size: `${fmtIn(rw.widthIn)}", ${fmtIn(rw.railIn)}" rail` };
  }
  if (rw.kind === 'wireway') {
    return { discipline: 'electrical', system: 'Wireway', systemName: 'Wireway',
      material: WIREWAY_TYPE_LABELS[rw.wirewayType] || 'Wireway', size: `${fmtIn(rw.widthIn)}"×${fmtIn(rw.heightIn)}"` };
  }
  return { discipline: 'electrical', system: 'Conduit', systemName: 'Conduit',
    material: CONDUIT_TYPES[rw.conduitType]?.label || rw.conduitType, size: `${rw.tradeSize}"` };
}

/**
 * @typedef {object} RunRow
 * @property {string} key
 * @property {string} discipline   electrical | plumbing | mechanical | fire
 * @property {string} kind         the first run's kind
 * @property {string} system       'CW', 'SA', 'Conduit' ...; '' when grouped without it
 * @property {string} systemName
 * @property {string} material     '' when grouped without it
 * @property {string} size         '' when grouped without it
 * @property {string} tag          when grouped by tag
 * @property {string} label        the size label of the first run ('2" CW, Copper L')
 * @property {string} color
 * @property {number} count
 * @property {{value:number, unit:string, calibrated:boolean}|null} total
 * @property {'mixed'|'none'|null} noTotal
 * @property {Array<{angle:number|string, count:number}>} fittings
 * @property {number|null} hangers
 * @property {{value:number, unit:string}|null} area   duct sheet metal
 * @property {number|null} bendMax  conduit: the worst pull section
 * @property {boolean} over360
 * @property {string[]} ids
 */

/**
 * The takeoff rows of `annotations`.
 * @param {Array<object>} annotations
 * @param {{page?:number|null, schedule?:string, groupBy?:string}} [options]
 * @returns {RunRow[]}
 */
export function runTakeoff(annotations, options = {}) {
  const page = options.page ?? null;
  const kinds = SCHEDULE_KINDS[options.schedule] ?? null;
  const groupBy = RUN_GROUPINGS.includes(options.groupBy) ? options.groupBy : 'size';
  const groups = new Map();
  for (const ann of annotations || []) {
    if (measureKindType(ann) !== 'measureRaceway') continue;
    if (page != null && ann.page !== page) continue;
    const rw = normalizeRaceway(ann.raceway);
    if (kinds && !kinds.includes(rw.kind)) continue;
    const p = runParts(rw);
    const tag = groupBy === 'tag' ? (rw.tag || '') : '';
    const material = groupBy === 'system' ? '' : p.material;
    const size = groupBy === 'size' || groupBy === 'tag' ? p.size : '';
    const key = [p.discipline, p.system, material, size, tag].join('\u0000');
    let g = groups.get(key);
    if (!g) {
      const c = ann.strokeColor || ann.color;
      groups.set(key, g = { key, discipline: p.discipline, kind: rw.kind, system: p.system, systemName: p.systemName,
        material, size, tag, label: racewayLabel(rw), color: typeof c === 'string' && c ? c : '#000000', items: [] });
    }
    g.items.push({ ann, rw });
  }
  const rows = [...groups.values()].map((g) => {
    const anns = g.items.map((i) => i.ann);
    const row = { key: g.key, discipline: g.discipline, kind: g.kind, system: g.system, systemName: g.systemName,
      material: g.material, size: g.size, tag: g.tag, label: g.label, color: g.color, count: anns.length,
      total: null, noTotal: null, fittings: [], hangers: null, area: null, bendMax: null, over360: false,
      ids: anns.map((a) => a.id).filter((id) => id != null) };
    const measured = anns.filter((a) => Number.isFinite(a.measureValue));
    if (!measured.length) row.noTotal = 'none';
    else {
      const units = new Set(measured.map((a) => a.measureUnit || ''));
      const calib = new Set(measured.map((a) => a.measureCalibrated !== false && !UNCALIBRATED.test(a.measureUnit || '')));
      const unit = [...units][0];
      if (units.size !== 1 || !unit || calib.size !== 1 || measured.length !== anns.length) row.noTotal = 'mixed';
      else {
        // Runs whose points lie under two scales with none chosen (their label ends in (?)).
        const ambiguous = ambiguousCount(measured);
        const calibrated = [...calib][0];
        // With a scale, the height of the risers and drops is length like any other.
        const vertical = calibrated ? g.items.reduce((s, { rw }) => s + (rw.vertFt ? convertLength(rw.vertFt, 'ft', unit) || 0 : 0), 0) : 0;
        row.total = { value: measured.reduce((s, a) => s + a.measureValue, 0) + vertical, unit, calibrated,
          ...(ambiguous ? { unclearScale: ambiguous } : {}) };
      }
    }
    const counts = new Map();
    for (const a of anns) {
      for (const f of Array.isArray(a.measureFittings) ? a.measureFittings : []) {
        const n = Number(f?.count);
        if (!(n > 0)) continue;
        const k = fittingKey(f.angle);
        counts.set(k, (counts.get(k) || 0) + n);
      }
    }
    row.fittings = [...counts.entries()].sort((a, b) => fittingRank(a[0]) - fittingRank(b[0])).map(([angle, count]) => ({ angle, count }));
    const hung = anns.filter((a) => Number.isInteger(a.measureHangers));
    if (hung.length) row.hangers = hung.reduce((s, a) => s + a.measureHangers, 0);
    const sheet = anns.filter((a) => Number.isFinite(a.measureDuctArea));
    const aUnits = new Set(sheet.map((a) => a.measureAreaUnit));
    if (sheet.length && sheet.length === anns.length && aUnits.size === 1) {
      row.area = { value: sheet.reduce((s, a) => s + a.measureDuctArea, 0), unit: [...aUnits][0] };
    }
    for (const { ann: a, rw } of g.items) {
      if (rw.kind !== 'conduit') continue;
      const secs = Array.isArray(a.measureBendSections) && a.measureBendSections.length ? a.measureBendSections
        : (Number.isFinite(a.measureBendTotal) ? [a.measureBendTotal] : []);
      if (!secs.length) continue;
      const max = Math.max(...secs);
      row.bendMax = row.bendMax == null ? max : Math.max(row.bendMax, max);
      if (a.measureBendWarning || max > NEC_MAX_BENDS + 0.5) row.over360 = true;
    }
    return row;
  });
  const cmp = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  rows.sort((a, b) => DISCIPLINES.indexOf(a.discipline) - DISCIPLINES.indexOf(b.discipline)
    || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || cmp(a.system, b.system) || cmp(a.material, b.material) || sizeCompare(a.size, b.size) || cmp(a.tag, b.tag));
  return rows;
}

// Sizes in numeric order ('3/4"' before '1"' before '1-1/4"', '12×8' before '24×12').
function sizeCompare(a, b) {
  const n = (s) => {
    const m = String(s).match(/^(\d+)(?:-(\d+)\/(\d+))?(?:\/(\d+))?/);
    if (!m) return Infinity;
    if (m[4]) return Number(m[1]) / Number(m[4]);
    return Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
  };
  return n(a) - n(b) || String(a).localeCompare(String(b));
}

/** The schedules that have rows in `annotations` (for the view's tabs), 'all' first. */
export function runSchedulesPresent(annotations, options = {}) {
  return RUN_SCHEDULES.filter((s) => runTakeoff(annotations, { ...options, schedule: s }).length > 0);
}

/** Fitting kinds that occur in `rows`, in schedule order. */
export function takeoffFittingKinds(rows) {
  const present = new Set((rows || []).flatMap((r) => r.fittings.map((f) => fittingKey(f.angle))));
  return [...present].sort((a, b) => fittingRank(a) - fittingRank(b));
}

/**
 * A row's length as text: `format` is formatMeasurement (feet-inches for
 * imperial lengths, "Scale not set · 450 pt" when uncalibrated).
 */
export function runLengthText(row, format, labels = {}) {
  if (row.total) {
    const text = format({ value: row.total.value, unit: row.total.unit, calibrated: row.total.calibrated });
    const note = ambiguousTotalNote(row.total.unclearScale);
    return note ? `${text} (${note})` : text;
  }
  if (row.noTotal === 'mixed') return labels.mixed ?? 'Mixed or unknown units';
  return labels.none ?? '';
}

/**
 * A row's duct surface area as the measurement label shows it (a sheet in
 * mm reads "25.81 m²", not "25806400 mm²"); without `format`, the raw value.
 */
export function runAreaText(row, format) {
  if (!row?.area) return '';
  return format ? format({ value: row.area.value, unit: row.area.unit, calibrated: true })
    : `${Number(row.area.value.toFixed(1))} ${row.area.unit}`;
}

const DISCIPLINE_NAMES = Object.freeze({ electrical: 'Electrical', plumbing: 'Plumbing', mechanical: 'Mechanical', fire: 'Fire protection' });

/** The columns of a takeoff (the table and the CSV share them). */
function columnsOf(rows, labels, { csv = false } = {}) {
  const kinds = takeoffFittingKinds(rows);
  const has = (f) => rows.some(f);
  const L = (k, d) => labels[k] ?? d;
  const cols = [];
  if (csv || new Set(rows.map((r) => r.discipline)).size > 1) cols.push({ title: L('discipline', 'Discipline'), cell: (r) => (labels.disciplineName?.(r.discipline) ?? DISCIPLINE_NAMES[r.discipline]) });
  if (has((r) => r.tag)) cols.push({ title: L('tag', 'Tag'), cell: (r) => r.tag });
  cols.push({ title: L('system', 'System'), cell: (r) => r.system });
  if (csv || has((r) => r.material)) cols.push({ title: L('material', 'Material'), cell: (r) => r.material });
  if (csv || has((r) => r.size)) cols.push({ title: L('size', 'Size'), cell: (r) => r.size });
  cols.push({ title: L('runs', 'Runs'), cell: (r) => String(r.count) });
  return { cols, kinds, has, L };
}

const CHAR_W = 5.6, PAD = 12, MIN_COL = 56, MAX_COL = 150;

/**
 * The takeoff as scheduleTable content ({title, columns, rows, width, height})
 * to place on the page. Columns: Discipline (when mixed), Tag (when grouped by
 * tag), System, Material, Size, Runs, Length, one per fitting kind in use,
 * Max bends (conduit), Supports, Area (duct).
 */
export function runTakeoffTable(rows, labels, format, options = {}) {
  const { cols, kinds, has, L } = columnsOf(rows, labels);
  cols.push({ title: L('length', 'Length'), cell: (r) => runLengthText(r, format, labels) });
  for (const k of kinds) cols.push({ title: labels.fitting?.(k) ?? fittingTitle(k), cell: (r) => { const f = r.fittings.find((x) => fittingKey(x.angle) === k); return f ? String(f.count) : ''; } });
  if (has((r) => r.bendMax != null)) cols.push({ title: L('bends', 'Max bends'), cell: (r) => (r.bendMax == null ? '' : `${Math.round(r.bendMax)}°${r.over360 ? ' ⚠' : ''}`) });
  if (has((r) => r.hangers != null)) cols.push({ title: L('supports', 'Supports'), cell: (r) => (r.hangers == null ? '' : String(r.hangers)) });
  if (has((r) => r.area)) cols.push({ title: L('area', 'Area'), cell: (r) => runAreaText(r, format) });
  const tableRows = rows.map((r) => ({ cells: cols.map((c) => String(c.cell(r) ?? '')) }));
  const columns = cols.map((c) => c.title);
  const longest = Math.max(0, ...columns.map((c) => c.length), ...tableRows.flatMap((r) => r.cells.map((c) => c.length)));
  let colW = Math.min(MAX_COL, Math.max(MIN_COL, longest * CHAR_W + PAD));
  if (options.maxWidth > 0) colW = Math.max(MIN_COL / 2, Math.min(colW, options.maxWidth / columns.length));
  colW = Math.floor(colW);
  return { title: labels.title, columns, rows: tableRows, width: columns.length * colW, height: 22 + tableRows.length * 18 };
}

/**
 * The takeoff as CSV text (LF lines, no BOM). Length is a number in its own
 * Unit column only for a calibrated row; an uncalibrated row reads "Scale not
 * set" with its page-point length in "Page length (pt)", and a mixed row
 * "Mixed or unknown units". Area likewise has its own unit column.
 */
export function runTakeoffCsv(rows, labels = {}) {
  const { cols, kinds, L } = columnsOf(rows, labels, { csv: true });
  const num = (v) => String(Number(v.toFixed(4)));
  cols.push(
    { title: L('length', 'Length'), cell: (r) => (r.total?.calibrated ? num(r.total.value)
      : r.total ? (labels.scaleNotSet ?? 'Scale not set') : r.noTotal === 'mixed' ? (labels.mixed ?? 'Mixed or unknown units') : '') },
    { title: L('unit', 'Unit'), cell: (r) => (r.total?.calibrated ? r.total.unit : '') },
    { title: L('pageLength', 'Page length (pt)'), cell: (r) => (r.total && !r.total.calibrated ? num(r.total.value) : '') },
  );
  // The length stays a number; a total that includes an unclear scale says so in its own column.
  if (rows.some((r) => r.total?.unclearScale)) {
    cols.push({ title: L('scale', 'Scale'), cell: (r) => ambiguousTotalNote(r.total?.unclearScale) });
  }
  for (const k of kinds) cols.push({ title: labels.fitting?.(k) ?? fittingTitle(k), cell: (r) => { const f = r.fittings.find((x) => fittingKey(x.angle) === k); return f ? String(f.count) : ''; } });
  cols.push(
    { title: L('bends', 'Max bends'), cell: (r) => (r.bendMax == null ? '' : String(Math.round(r.bendMax))) },
    { title: L('supports', 'Supports'), cell: (r) => (r.hangers == null ? '' : String(r.hangers)) },
    { title: L('area', 'Area'), cell: (r) => (r.area ? num(r.area.value) : '') },
    { title: L('areaUnit', 'Area unit'), cell: (r) => (r.area ? r.area.unit : '') },
  );
  const lines = [cols.map((c) => csvCell(c.title)).join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(c.cell(r))).join(','));
  return lines.join('\n');
}

export { runDiscipline };
