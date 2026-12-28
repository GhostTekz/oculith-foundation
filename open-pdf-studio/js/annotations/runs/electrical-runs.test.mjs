// Electrical runs: every conduit type and trade size, the six cable tray
// styles, wireway and gutter, junction boxes, angled risers and drops, end
// caps and support counts (docs/reference/editor/raceways.md).

import assert from 'node:assert/strict';
import { setCodeTables, validatePack } from '../code-tables.js';
import test from 'node:test';
import {
  normalizeRaceway, conduitSizes, conduitOD, racewayLabel, racewayGeometry, racewayDrawing, CONDUIT_TYPE_IDS,
  CONDUIT_TYPES, TRAY_STYLES, TRAY_WIDTHS, RAIL_HEIGHTS, supportSpacingFt, supportCount, dashPath, fittingsText,
  centreRadiusIn, bandWidthIn, drawPxPerIn, SCHEMATIC_PX_PER_IN, normalizeMarks, kindAngles, nextCorner,
} from '../raceway.js';
import { trayLoadDepthIn, WIREWAY_SIZES } from './electrical-catalog.js';
import { verticalMark, verticalOf, validFittingKey, fittingName } from './fittings.js';
import {
  computeMeasureExtras, measureExtrasToJson, measureExtrasFromJson, setMeasureExtraProp,
} from '../measure-extras.js';

const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const QUARTER = { pixelsPerUnit: 18, unit: 'ft', calibrated: true }; // 1/4" = 1'-0": 1.5 pt per inch
const fmt = {
  formatMeasurement: (m) => `${m.value.toFixed(2)} ${m.unit}`,
  formatDimensionText: (m) => `${m.value.toFixed(2)} ${m.unit}`,
};
const run = (raceway, points) => {
  const ann = { type: 'measurePerimeter', measureKind: 'raceway', page: 1, points, raceway };
  Object.assign(ann, computeMeasureExtras(ann, QUARTER, fmt));
  return ann;
};

test('conduit catalogue: eleven types, trade sizes 3/8–6 where they exist, outside diameters grow', () => {
  assert.equal(CONDUIT_TYPE_IDS.length, 11);
  for (const id of CONDUIT_TYPE_IDS) {
    const sizes = conduitSizes(id);
    assert.ok(sizes.length >= 6, `${id} sizes`);
    const ods = sizes.map((s) => conduitOD({ conduitType: id, tradeSize: s }));
    assert.deepEqual(ods, ods.slice().sort((a, b) => a - b), `${id} outside diameters grow`);
    assert.ok(ods.every((v) => v > 0.5 && v < 7.5), `${id} outside diameters are plausible`);
    assert.ok(CONDUIT_TYPES[id].supportFt > 0, `${id} support spacing`);
  }
  // 3/8" only for the flexible types.
  assert.deepEqual(CONDUIT_TYPE_IDS.filter((id) => conduitSizes(id).includes('3/8')), ['FMC', 'LFMC', 'LFNC']);
  assert.equal(conduitSizes('EMT').at(-1), '4');
  assert.equal(conduitSizes('ENT').at(-1), '2');
  assert.equal(conduitSizes('ARMC').at(-1), '6');
  assert.equal(conduitSizes('PVCRMC').at(-1), '6');
  // Aluminum RMC has the steel RMC outside diameter; the PVC coat adds 80 mil.
  assert.equal(conduitOD({ conduitType: 'ARMC', tradeSize: '2' }), 2.375);
  near(conduitOD({ conduitType: 'PVCRMC', tradeSize: '2' }), 2.455, 1e-9);
  assert.equal(racewayLabel(normalizeRaceway({ conduitType: 'PVCRMC', tradeSize: '1' })), '1" PVC-coated RMC');
  assert.equal(racewayLabel(normalizeRaceway({ conduitType: 'LFNC', tradeSize: '3/8' })), '3/8" LFNC');
  // A size a type does not come in falls back.
  assert.equal(normalizeRaceway({ conduitType: 'ENT', tradeSize: '4' }).tradeSize, '3/4');
});

test('tray styles: defaults, labels, load depth', () => {
  assert.deepEqual(TRAY_STYLES, ['ladder', 'trough', 'solid', 'basket', 'channel', 'singleRail']);
  for (const s of TRAY_STYLES) {
    assert.ok(TRAY_WIDTHS[s].length && RAIL_HEIGHTS[s].length, s);
    const rw = normalizeRaceway({ kind: 'tray', trayStyle: s });
    assert.ok(TRAY_WIDTHS[s].includes(rw.widthIn), `${s} default width is a catalogue width`);
    assert.ok(RAIL_HEIGHTS[s].includes(rw.railIn), `${s} default rail is a catalogue rail`);
  }
  // Widths 2"–36" over the styles.
  const all = TRAY_STYLES.flatMap((s) => TRAY_WIDTHS[s]);
  assert.equal(Math.min(...all), 2);
  assert.equal(Math.max(...all), 36);
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'tray', trayStyle: 'trough', widthIn: 18, railIn: 6 })), '18" Ventilated trough tray, 6" rail');
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'tray', trayStyle: 'singleRail', widthIn: 24 })), '24" Single-rail tray, 4" spine');
  assert.equal(trayLoadDepthIn(normalizeRaceway({ kind: 'tray', railIn: 6 })), 5);
  assert.equal(trayLoadDepthIn(normalizeRaceway({ kind: 'tray', trayStyle: 'basket', railIn: 4 })), 4);
  const own = normalizeRaceway({ kind: 'tray', railIn: 6, loadDepthIn: 4 });
  assert.equal(own.loadDepthIn, 4);
  assert.equal(trayLoadDepthIn(own), 4);
  // A plain ladder tray stays as small as before (no load depth unless entered).
  assert.deepEqual(normalizeRaceway({ kind: 'tray' }), { kind: 'tray', trayStyle: 'ladder', widthIn: 12, railIn: 4, rungIn: 9 });
});

test('wireway and gutter: size, label, square elbows, drawn as a band without a scale too', () => {
  const rw = normalizeRaceway({ kind: 'wireway' });
  assert.deepEqual(rw, { kind: 'wireway', wirewayType: 'screw', widthIn: 4, heightIn: 4 });
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'wireway', widthIn: 6, heightIn: 6, wirewayType: 'raintight' })), '6"×6" Wireway, NEMA 3R');
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'wireway', widthIn: 8, heightIn: 8, wirewayType: 'gutter' })), '8"×8" Gutter');
  assert.deepEqual(WIREWAY_SIZES[0], [2.5, 2.5]);
  assert.equal(centreRadiusIn(rw), 0, 'wireway elbows are square');
  assert.equal(bandWidthIn(rw), 4);
  assert.equal(drawPxPerIn(rw, null), SCHEMATIC_PX_PER_IN);
  assert.deepEqual(kindAngles('wireway'), [45, 90]);
  // A 60° corner is not a wireway elbow: custom.
  const g = racewayGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 150, y: 86.6025 }], rw, 1.5);
  assert.deepEqual(g.fittings, [{ angle: 'custom', count: 1 }]);
  // Drawn at true width: two walls 4" × 1.5 pt apart.
  const d = racewayDrawing([{ x: 0, y: 0 }, { x: 200, y: 0 }], rw, 1.5);
  near(d.widthPx, 6);
  assert.ok(d.thin.length > 3, 'end closures and the centre dashes');
});

test('tray drawings differ per style; single-rail has a spine and no side rails', () => {
  const pts = [{ x: 0, y: 0 }, { x: 300, y: 0 }];
  const draw = (trayStyle) => racewayDrawing(pts, { kind: 'tray', trayStyle, widthIn: 24 }, 1.5);
  const ladder = draw('ladder'), trough = draw('trough'), solid = draw('solid'), channel = draw('channel'), single = draw('singleRail');
  assert.equal(ladder.lines.length, 2, 'ladder: two rails');
  assert.equal(single.lines.length, 1, 'single-rail: one spine');
  near(single.lines[0][0].y, 0, 1e-9, 'the spine is the centre line');
  // Trough slots every 4" stop short of the rails.
  assert.ok(trough.thin.length > ladder.thin.length, 'trough slots are closer than ladder rungs');
  const slot = trough.thin[2];
  assert.ok(Math.abs(slot[0].y - slot[1].y) < 36, 'a slot is narrower than the tray');
  // Solid bottom: diagonal hatch.
  const hatch = solid.thin[2];
  assert.ok(Math.abs(hatch[0].x - hatch[1].x) > 1, 'hatch lines are diagonal');
  assert.ok(channel.thin.length > 2, 'channel: centre slots');
});

test('dashPath cuts a path into dashes', () => {
  const d = dashPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], [3, 2]);
  assert.equal(d.length, 4);
  assert.deepEqual(d[0], [{ x: 0, y: 0 }, { x: 3, y: 0 }]);
  // Dashes keep their rhythm across the corner.
  assert.deepEqual(d[1].map((p) => [Math.round(p.x), Math.round(p.y)]), [[5, 0], [8, 0]]);
  assert.deepEqual(d[2].map((p) => [Math.round(p.x), Math.round(p.y)]), [[10, 0], [10, 3]]);
});

test('marks: a junction box splits the bend sections, an angled riser adds its angle, an end cap counts', () => {
  assert.equal(verticalMark('up', 45), 'up45');
  assert.equal(verticalMark('down', 90), 'down');
  assert.deepEqual(verticalOf('down30'), { dir: 'down', angle: 30 });
  const pts = [{ x: 0, y: 0 }, { x: 180, y: 0 }, { x: 180, y: 180 }, { x: 360, y: 180 }, { x: 360, y: 360 }];
  const g = racewayGeometry(pts, { kind: 'conduit', tradeSize: '1', marks: { 2: 'jbox', 4: 'up45' } }, 1.5);
  assert.deepEqual(g.bendSections, [90, 90 + 45]);
  assert.deepEqual(g.fittings, [{ angle: 90, count: 2 }, { angle: 'up45', count: 1 }, { angle: 'jbox', count: 1 }]);
  assert.equal(fittingsText(g.fittings), '2 × 90°, 1 × 45° up, 1 × junction box');
  // A junction box keeps its corner sharp (no elbow) like a pull box.
  assert.equal(g.corners.length, 2);
  // Marks are per kind: a tray takes an end cap, not a pull box.
  assert.deepEqual(normalizeMarks({ 0: 'cap', 1: 'pull', 2: 'down60' }, 'tray'), { 0: 'cap', 2: 'down60' });
  const tray = racewayGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], { kind: 'tray', marks: { 1: 'cap' } }, 1.5);
  assert.deepEqual(tray.fittings, [{ angle: 'cap', count: 1 }]);
  assert.equal(fittingName('cap'), 'end cap');
  // Marks draw (the cap bar lies across the run).
  const d = racewayDrawing([{ x: 0, y: 0 }, { x: 100, y: 0 }], { kind: 'tray', marks: { 1: 'cap' } }, 1.5);
  assert.ok(d.lines.some((l) => l.length === 2 && Math.abs(l[0].x - l[1].x) < 1e-9 && l[0].x === 100));
});

test('supports: one spacing per type, a run override, none without a scale', () => {
  assert.equal(supportSpacingFt(normalizeRaceway({ conduitType: 'EMT', tradeSize: '1' })), 10);
  assert.equal(supportSpacingFt(normalizeRaceway({ conduitType: 'PVC40', tradeSize: '3/4' })), 3);
  assert.equal(supportSpacingFt(normalizeRaceway({ conduitType: 'PVC40', tradeSize: '2' })), 3);
  assert.equal(supportSpacingFt(normalizeRaceway({ conduitType: 'PVC80', tradeSize: '6' })), 3);
  assert.equal(supportSpacingFt(normalizeRaceway({ conduitType: 'FMC', tradeSize: '1/2' })), 4.5);
  assert.equal(supportSpacingFt(normalizeRaceway({ kind: 'wireway' })), 5);
  assert.equal(supportSpacingFt(normalizeRaceway({ kind: 'tray', hangerFt: 8 })), 8);
  assert.equal(supportCount(normalizeRaceway({}), 25), 3);
  assert.equal(supportCount(normalizeRaceway({}), 20), 2);
  assert.equal(supportCount(normalizeRaceway({}), 0), null);
  // 50 ft of 3/4" EMT at 1/4" = 1'-0" (900 pt): 5 straps.
  const r = run({ kind: 'conduit', tradeSize: '3/4' }, [{ x: 0, y: 0 }, { x: 900, y: 0 }]);
  assert.equal(r.measureHangers, 5);
  const uncal = { type: 'measurePerimeter', measureKind: 'raceway', points: [{ x: 0, y: 0 }, { x: 900, y: 0 }], raceway: {} };
  Object.assign(uncal, computeMeasureExtras(uncal, { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, fmt));
  assert.equal(uncal.measureHangers, undefined, 'no supports without a physical length');
});

test('new fittings and supports persist in /OPS_MeasureExtra', () => {
  const r = run({ kind: 'wireway', widthIn: 6, heightIn: 6, marks: { 0: 'cap', 1: 'up30' }, hangerFt: 4 },
    [{ x: 0, y: 0 }, { x: 360, y: 0 }]);
  const back = measureExtrasFromJson('measurePerimeter', measureExtrasToJson(r));
  assert.deepEqual(back.raceway, r.raceway);
  assert.deepEqual(back.measureFittings, [{ angle: 'up30', count: 1 }, { angle: 'cap', count: 1 }]);
  assert.equal(back.measureHangers, 5);
  // A malformed fitting key from a file is dropped, a valid one kept.
  assert.equal(validFittingKey('jbox'), true);
  assert.equal(validFittingKey('<script>'), false);
  assert.equal(validFittingKey(90), true);
});

test('changing the kind in Properties starts from that kind; tag and marks it knows stay', () => {
  const ann = run({ kind: 'conduit', conduitType: 'RMC', tradeSize: '2', tag: 'F-1', marks: { 0: 'up', 1: 'pull' } },
    [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  ann.subject = racewayLabel(ann.raceway);
  setMeasureExtraProp(ann, 'raceway', { kind: 'wireway' });
  assert.deepEqual(ann.raceway, { kind: 'wireway', wirewayType: 'screw', widthIn: 4, heightIn: 4, marks: { 0: 'up' }, tag: 'F-1' });
  assert.equal(ann.subject, '4"×4" Wireway');
});

test('corner snapping follows the kind: wireway snaps to 45° and 90° only', () => {
  const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  // A cursor 30° off the leg: a conduit snaps to 30°, a wireway to 45°.
  const c = nextCorner(pts, 100 + 100 * Math.cos(Math.PI / 6), 100 * Math.sin(Math.PI / 6), { angles: kindAngles('conduit') });
  const w = nextCorner(pts, 100 + 100 * Math.cos(Math.PI / 6), 100 * Math.sin(Math.PI / 6), { angles: kindAngles('wireway') });
  assert.equal(Math.abs(c.deflection), 30);
  assert.equal(Math.abs(w.deflection), 45);
});

test('schedule: wireway rows after conduit and tray, supports summed, new fitting columns titled', async () => {
  const { racewaySchedule, racewayScheduleTable } = await import('../../quantities/raceway-schedule.js');
  const a = run({ kind: 'wireway', marks: { 1: 'cap' } }, [{ x: 0, y: 0 }, { x: 180, y: 0 }]);
  const b = run({ kind: 'wireway', marks: { 0: 'cap' } }, [{ x: 0, y: 50 }, { x: 360, y: 50 }]);
  const c = run({ kind: 'conduit', marks: { 1: 'jbox' } }, [{ x: 0, y: 100 }, { x: 180, y: 100 }, { x: 180, y: 200 }]);
  const rows = racewaySchedule([a, b, c]);
  assert.deepEqual(rows.map((r) => r.kind), ['conduit', 'wireway']);
  assert.equal(rows[1].count, 2);
  assert.equal(rows[1].hangers, 2 + 4, '10 ft and 20 ft of wireway at 5 ft');
  assert.deepEqual(rows[1].fittings, [{ angle: 'cap', count: 2 }]);
  const table = racewayScheduleTable(rows, { title: 'T', tag: 'Tag', size: 'Raceway', runs: 'Runs', length: 'Length', bends: 'Max bends' },
    (m) => `${m.value} ${m.unit}`);
  assert.ok(table.columns.includes('Junction box') && table.columns.includes('End cap'), table.columns.join(', '));
});

test('supports: a company\'s own spacing by size is used, and only where it has a row', () => {
  const at = (raceway) => supportSpacingFt(normalizeRaceway(raceway));
  const rows = [{ raceway: 'pvc40', trade_size: '4', spacing_ft: 6.25 }, { raceway: 'rmc', trade_size: '2', spacing_ft: 11.5 }];
  const { ok, pack, errors } = validatePack({ format: 'oculith-table-pack', version: 1, edition: 'TEST 2000', support_spacing: { table: null, rows } });
  assert.equal(ok, true, errors?.join('\n'));
  setCodeTables({ pack, loadedAt: 'x' });
  try {
    assert.equal(at({ conduitType: 'PVC40', tradeSize: '4' }), 6.25);
    assert.equal(at({ conduitType: 'PVC40', tradeSize: '4', hangerFt: 5 }), 5, 'the run\'s own comes first');
    assert.equal(at({ conduitType: 'PVC40', tradeSize: '3' }), 3);
    assert.equal(at({ conduitType: 'PVC80', tradeSize: '4' }), 3);
    assert.equal(at({ conduitType: 'ARMC', tradeSize: '2' }), 11.5, 'aluminum RMC is the same conduit');
    assert.equal(at({ conduitType: 'LFNC', tradeSize: '2' }), 3, 'a type without a name in the tables');
  } finally { setCodeTables(null); }
  assert.equal(at({ conduitType: 'PVC40', tradeSize: '4' }), 3);
});
