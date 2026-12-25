// The run takeoff: every run kind in one discipline-aware schedule, totals by
// system, material and size, fittings and marks counted, supports and duct
// area, lengths only when calibrated, table and CSV.

import assert from 'node:assert/strict';
import test from 'node:test';
import { computeMeasureExtras } from '../annotations/measure-extras.js';
import {
  runTakeoff, runTakeoffTable, runTakeoffCsv, runLengthText, runAreaText, runSchedulesPresent, runParts,
  RUN_SCHEDULE_TITLES, runScheduleTitleKey,
} from './run-schedule.js';
import { normalizeRaceway } from '../annotations/raceway.js';

const QUARTER = { pixelsPerUnit: 18, unit: 'ft', calibrated: true };
const NONE = { pixelsPerUnit: 1, unit: 'pt', calibrated: false };
const fmt = {
  formatMeasurement: (m) => (m.calibrated === false || m.unit === 'pt' ? `Scale not set · ${m.value} pt` : `${m.value.toFixed(2)} ${m.unit}`),
  formatDimensionText: (m) => `${m.value.toFixed(2)} ${m.unit}`,
};
let n = 0;
const run = (raceway, points, { scale = QUARTER, page = 1, color = '#123456' } = {}) => {
  const ann = { id: `r${++n}`, type: 'measurePerimeter', measureKind: 'raceway', page, points, raceway, strokeColor: color };
  Object.assign(ann, computeMeasureExtras(ann, scale, fmt));
  return ann;
};
const straight = (y, len = 360) => [{ x: 0, y }, { x: len, y }];
const ell = (y) => [{ x: 0, y }, { x: 180, y }, { x: 180, y: y + 180 }];

function sample() {
  return [
    run({ kind: 'duct', widthIn: 24, heightIn: 12, marks: { 0: 'd-vd' } }, straight(0)),
    run({ kind: 'pipe', service: 'FP', size: '2' }, straight(10)),
    run({ kind: 'conduit', tradeSize: '3/4', marks: { 2: 'pull' } }, ell(20)),
    run({ kind: 'conduit', tradeSize: '3/4' }, straight(30)),
    run({ kind: 'conduit', tradeSize: '1' }, straight(40)),
    run({ kind: 'tray', widthIn: 24 }, straight(50)),
    run({ kind: 'pipe', service: 'CW', size: '1', marks: { 1: 'v-ball' } }, straight(60)),
    run({ kind: 'pipe', service: 'CW', size: '1' }, ell(70)),
    run({ kind: 'pipe', service: 'CHWS', size: '3' }, straight(80)),
    run({ kind: 'duct', widthIn: 24, heightIn: 12 }, ell(90)),
    run({ kind: 'wireway' }, straight(100)),
  ];
}

test('parts: system, material and size of each kind', () => {
  assert.deepEqual(runParts(normalizeRaceway({ kind: 'conduit', conduitType: 'PVC40', tradeSize: '2' })),
    { discipline: 'electrical', system: 'Conduit', systemName: 'Conduit', material: 'PVC Sch 40', size: '2"' });
  assert.equal(runParts(normalizeRaceway({ kind: 'pipe', service: 'HW', size: '3/4', insulationIn: 1 })).size, '3/4", 1" insul.');
  assert.equal(runParts(normalizeRaceway({ kind: 'pipe', service: 'FP' })).discipline, 'fire');
  assert.deepEqual(runParts(normalizeRaceway({ kind: 'duct', shape: 'round', diaIn: 14, material: 'Galvanized', gauge: '26' })),
    { discipline: 'mechanical', system: 'SA', systemName: 'Supply air', material: 'Galvanized 26 ga', size: '14"Ø' });
  assert.equal(runParts(normalizeRaceway({ kind: 'duct' })).material, 'Rectangular', 'no entered material: the shape');
});

test('rows by discipline, system, material and size; lengths, fittings, supports and area add up', () => {
  const anns = sample();
  const rows = runTakeoff(anns);
  assert.deepEqual(rows.map((r) => [r.discipline, r.system, r.material, r.size, r.count]), [
    ['electrical', 'Conduit', 'EMT', '3/4"', 2],
    ['electrical', 'Conduit', 'EMT', '1"', 1],
    ['electrical', 'Cable tray', 'Ladder', '24", 4" rail', 1],
    ['electrical', 'Wireway', 'Wireway', '4"×4"', 1],
    ['plumbing', 'CW', 'Copper L', '1"', 2],
    ['mechanical', 'CHWS', 'Steel Sch 40', '3"', 1],
    ['mechanical', 'SA', 'Rectangular', '24×12', 2],
    ['fire', 'FP', 'Steel Sch 40', '2"', 1],
  ]);
  const emt = rows[0];
  assert.equal(emt.total.unit, 'ft');
  const emtRuns = anns.filter((a) => a.raceway.kind === 'conduit' && a.raceway.tradeSize === '3/4');
  assert.ok(Math.abs(emt.total.value - emtRuns.reduce((s, a) => s + a.measureValue, 0)) < 1e-9, 'developed lengths add up');
  assert.deepEqual(emt.fittings, [{ angle: 90, count: 1 }, { angle: 'pull', count: 1 }]);
  assert.equal(emt.bendMax, 90);
  assert.equal(rows[4].hangers, 4 + 4, '1" copper at 6 ft: 20 ft → 4, the elbow run (19.x ft developed) → 4');
  const duct = rows[6];
  assert.ok(duct.area.value > 200 && duct.area.unit === 'ft²');
  assert.deepEqual(duct.fittings, [{ angle: 90, count: 1 }, { angle: 'd-vd', count: 1 }]);
});

test('schedules: Raceway, Piping, Duct or all; tabs only for what is there', () => {
  const anns = sample();
  assert.deepEqual(runSchedulesPresent(anns), ['all', 'raceway', 'piping', 'duct']);
  assert.deepEqual([...new Set(runTakeoff(anns, { schedule: 'raceway' }).map((r) => r.discipline))], ['electrical']);
  assert.deepEqual(runTakeoff(anns, { schedule: 'piping' }).map((r) => r.system), ['CW', 'CHWS', 'FP']);
  assert.deepEqual(runTakeoff(anns, { schedule: 'duct' }).map((r) => r.system), ['SA']);
  assert.deepEqual(runSchedulesPresent(anns.filter((a) => a.raceway.kind === 'pipe')), ['all', 'piping']);
});

test('grouping: by system and material merges sizes, by system merges materials, by tag splits tags', () => {
  const anns = [...sample(), run({ kind: 'conduit', conduitType: 'RMC', tradeSize: '2', tag: 'F-1' }, straight(110))];
  const bySystem = runTakeoff(anns, { schedule: 'raceway', groupBy: 'system' });
  assert.deepEqual(bySystem.map((r) => [r.system, r.material, r.size, r.count]),
    [['Conduit', '', '', 4], ['Cable tray', '', '', 1], ['Wireway', '', '', 1]]);
  const byMaterial = runTakeoff(anns, { schedule: 'raceway', groupBy: 'material' });
  assert.deepEqual(byMaterial.filter((r) => r.system === 'Conduit').map((r) => [r.material, r.count]), [['EMT', 3], ['RMC', 1]]);
  const byTag = runTakeoff(anns, { schedule: 'raceway', groupBy: 'tag' });
  assert.ok(byTag.some((r) => r.tag === 'F-1'));
});

test('lengths only when calibrated: Scale not set, never feet; mixed calibration has no total', () => {
  const unc = [run({ kind: 'pipe', service: 'SAN', size: '4' }, straight(0), { scale: NONE }),
    run({ kind: 'pipe', service: 'SAN', size: '4' }, straight(10), { scale: NONE })];
  const [row] = runTakeoff(unc);
  assert.equal(row.total.calibrated, false);
  assert.equal(row.total.unit, 'pt');
  assert.equal(runLengthText(row, fmt.formatMeasurement), 'Scale not set · 720 pt');
  assert.equal(row.hangers, null, 'no hangers without a physical length');
  const csv = runTakeoffCsv([row]).split('\n');
  const head = csv[0].split(',');
  const cells = csv[1].split(',');
  assert.equal(cells[head.indexOf('Length')], 'Scale not set');
  assert.equal(cells[head.indexOf('Unit')], '');
  assert.equal(cells[head.indexOf('Page length (pt)')], '720');
  assert.doesNotMatch(csv[1], /ft/u);
  const mixed = runTakeoff([unc[0], run({ kind: 'pipe', service: 'SAN', size: '4' }, straight(20))]);
  assert.equal(mixed[0].total, null);
  assert.equal(mixed[0].noTotal, 'mixed');
  assert.equal(runLengthText(mixed[0], fmt.formatMeasurement), 'Mixed or unknown units');
});

test('CSV: one header, every row; discipline, system, material, size, numbers with units apart', () => {
  const rows = runTakeoff(sample());
  const lines = runTakeoffCsv(rows).split('\n');
  assert.equal(lines.length, rows.length + 1);
  const head = lines[0].split(',');
  assert.deepEqual(head.slice(0, 5), ['Discipline', 'System', 'Material', 'Size', 'Runs']);
  for (const h of ['Length', 'Unit', 'Page length (pt)', '90°', 'Pull box', 'Ball valve', 'Volume damper', 'Max bends', 'Supports', 'Area', 'Area unit']) {
    assert.ok(head.includes(h), h);
  }
  const duct = lines.find((l) => l.startsWith('Mechanical,SA,')).split(',');
  assert.equal(duct[head.indexOf('Area unit')], 'ft²');
  assert.equal(duct[head.indexOf('Unit')], 'ft');
  assert.match(duct[head.indexOf('Length')], /^\d+(\.\d+)?$/u);
  // Sizes with a comma or quote are quoted.
  const tray = lines.find((l) => l.includes('Cable tray'));
  assert.match(tray, /,"24"", 4"" rail",/u);
});

test('table to place on the page: discipline column when mixed, supports and area columns', () => {
  const rows = runTakeoff(sample());
  const t = runTakeoffTable(rows, { title: 'Takeoff' }, fmt.formatMeasurement);
  assert.equal(t.title, 'Takeoff');
  assert.deepEqual(t.columns.slice(0, 6), ['Discipline', 'System', 'Material', 'Size', 'Runs', 'Length']);
  assert.ok(t.columns.includes('Supports') && t.columns.includes('Area') && t.columns.includes('Max bends'));
  assert.ok(t.rows.every((r) => r.cells.length === t.columns.length));
  const pipes = runTakeoffTable(runTakeoff(sample(), { schedule: 'duct' }), { title: 'Duct schedule' }, fmt.formatMeasurement);
  assert.equal(pipes.columns[0], 'System', 'one discipline: no discipline column');
  assert.ok(!pipes.columns.includes('Max bends'));
  const narrow = runTakeoffTable(rows, { title: 'Takeoff' }, fmt.formatMeasurement, { maxWidth: 600 });
  assert.ok(narrow.width <= 600);
});

test('page scope', () => {
  const anns = [run({ kind: 'conduit' }, straight(0), { page: 1 }), run({ kind: 'duct' }, straight(0), { page: 2 })];
  assert.deepEqual(runTakeoff(anns, { page: 2 }).map((r) => r.kind), ['duct']);
  assert.deepEqual(runSchedulesPresent(anns, { page: 1 }), ['all', 'raceway']);
});

test('the duct area reads as the measurement label shows it, through the sheet format', () => {
  const duct = runTakeoff(sample()).find((r) => r.kind === 'duct');
  const shown = runAreaText(duct, (m) => `${(m.value / 1e6).toFixed(2)} m²·${m.unit}`);
  assert.match(shown, /m²·ft²$/, 'the format gets the value and its unit');
  assert.equal(runAreaText(duct), `${Number(duct.area.value.toFixed(1))} ${duct.area.unit}`);
  assert.equal(runAreaText({ area: null }, fmt.formatMeasurement), '');
  const t = runTakeoffTable([duct], { title: 'Duct schedule' }, (m) => `F(${m.unit})`);
  assert.equal(t.rows[0].cells[t.columns.indexOf('Area')], 'F(ft²)');
});

test('Properties: the sheet metal area through the sheet format', async () => {
  const { runQuantitiesText } = await import('../annotations/raceway.js');
  const duct = { raceway: { kind: 'duct', widthIn: 24, heightIn: 12 }, measureDuctArea: 25806400, measureAreaUnit: 'mm²' };
  assert.match(runQuantitiesText(duct), /sheet metal 25806400 mm²/);
  assert.match(runQuantitiesText(duct, (m) => `${(m.value / 1e6).toFixed(2)} m²`), /sheet metal 25\.81 m²/);
});

test('pipe and duct are not raceways: the all-runs view is the Run schedule; conduit, tray and wireway stay the Raceway schedule', async () => {
  const { readFileSync } = await import('node:fs');
  const bundle = (lang) => JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/properties.json`, import.meta.url), 'utf8')).racewaySchedule;
  const en = bundle('en');
  assert.deepEqual(RUN_SCHEDULE_TITLES, { all: 'Run schedule', raceway: 'Raceway schedule', piping: 'Piping schedule', duct: 'Duct schedule' });
  assert.deepEqual([en.titleAll, en.title, en.titlePipe, en.titleDuct], ['Run schedule', 'Raceway schedule', 'Piping schedule', 'Duct schedule']);
  const nl = bundle('nl');
  assert.equal(nl.titleAll, 'Tracéstaat');
  assert.equal(nl.title, 'Kabelgotenstaat');
  // One name per tab, and the all-runs tab is named as its section: no separate tab label.
  for (const b of [en, nl]) {
    const tabs = [b.titleAll, b.title, b.titlePipe, b.titleDuct];
    assert.equal(new Set(tabs).size, tabs.length);
    assert.equal(b.tabAll, undefined);
    for (const k of ['title', 'titleAll', 'titlePipe', 'titleDuct']) assert.notEqual(b[k], 'Takeoff');
  }
  // Which title a view takes. With pipe or duct on the drawing, all runs are the Run schedule.
  const anns = sample();
  assert.equal(runScheduleTitleKey('all', runSchedulesPresent(anns)), 'all');
  for (const k of ['raceway', 'piping', 'duct']) assert.equal(runScheduleTitleKey(k, runSchedulesPresent(anns)), k);
  // Only conduit, tray and wireway: the all-runs view is one family, the Raceway schedule.
  const electrical = anns.filter((a) => ['conduit', 'tray', 'wireway'].includes(a.raceway.kind));
  assert.deepEqual(runSchedulesPresent(electrical), ['all', 'raceway']);
  assert.equal(runScheduleTitleKey('all', runSchedulesPresent(electrical)), 'raceway');
  // Only pipe: the Piping schedule, never Raceway.
  assert.equal(runScheduleTitleKey('all', runSchedulesPresent(anns.filter((a) => a.raceway.kind === 'pipe'))), 'piping');
  // Nothing there: the all-runs title.
  assert.equal(runScheduleTitleKey('all', []), 'all');
});

test('the height of risers and drops adds to the length and the duct area', () => {
  const total = (raceway, points) => runTakeoff([run(raceway, points)], { schedule: 'all' })[0];
  const feet = (row) => row.total.value * (row.total.unit === 'ft' ? 1 : NaN);
  const pipe = { kind: 'pipe', size: '1' };
  assert.ok(Math.abs(feet(total({ ...pipe, vertFt: 12 }, straight(100))) - feet(total(pipe, straight(100))) - 12) < 1e-6);
  const duct = { kind: 'duct', widthIn: 24, heightIn: 12 };
  // 6 ft around, 10 ft up: 60 square feet more.
  assert.ok(Math.abs(total({ ...duct, vertFt: 10 }, straight(100)).area.value - total(duct, straight(100)).area.value - 60) < 1e-6);
});
