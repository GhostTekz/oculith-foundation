// Duct runs and mechanical piping: rectangular, round and flat oval duct
// drawn double-line at true size, radius and mitered elbows, offsets,
// takeoffs, transitions, dampers, liner, insulation, sheet-metal area; and
// hydronic / refrigerant services on the pipe model
// (docs/reference/editor/pipe-and-duct-runs.md).

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeRaceway, racewayLabel, racewayGeometry, racewayDrawing, branchJunction, centreRadiusIn, bandWidthIn,
  drawPxPerIn, SCHEMATIC_PX_PER_IN, runDiscipline, fittingsText, supportSpacingFt,
} from '../raceway.js';
import { ductPerimeterIn, ductSectionIn2, ductPlanWidthIn } from './duct-catalog.js';
import { DUCT_SERVICES, PIPE_SERVICES } from './services.js';
import { computeMeasureExtras, measureExtrasToJson, measureExtrasFromJson, setMeasureExtraProp, RUN_KIND_NAMES } from '../measure-extras.js';
import { racewaySchedule, racewayScheduleTable } from '../../quantities/raceway-schedule.js';

const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const QUARTER = { pixelsPerUnit: 18, unit: 'ft', calibrated: true }; // 1.5 pt per inch
const fmt = {
  formatMeasurement: (m) => `${m.value.toFixed(2)} ${m.unit}`,
  formatDimensionText: (m) => `${m.value.toFixed(2)} ${m.unit}`,
};
const run = (raceway, points, id, annotations) => {
  const ann = { type: 'measurePerimeter', measureKind: 'raceway', page: 1, points, raceway, ...(id ? { id } : {}) };
  Object.assign(ann, computeMeasureExtras(ann, QUARTER, { ...fmt, annotations }));
  return ann;
};

test('duct model: shapes, sizes, labels, discipline', () => {
  assert.deepEqual(normalizeRaceway({ kind: 'duct' }),
    { kind: 'duct', service: 'SA', shape: 'rect', widthIn: 24, heightIn: 12, elbowStyle: 'radius' });
  assert.deepEqual(normalizeRaceway({ kind: 'duct', shape: 'round', diaIn: 14, service: 'RA' }),
    { kind: 'duct', service: 'RA', shape: 'round', diaIn: 14, elbowStyle: 'radius' });
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'duct' })), '24×12 SA');
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'duct', shape: 'round', diaIn: 14, service: 'EA' })), '14"Ø EA');
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'duct', shape: 'oval', widthIn: 30, heightIn: 12, material: 'Galvanized',
    gauge: '24', linerIn: 1, insulationIn: 2 })), '30×12 oval SA, Galvanized 24 ga, 1" liner, 2" insul.');
  assert.equal(runDiscipline(normalizeRaceway({ kind: 'duct' })), 'mechanical');
  assert.equal(RUN_KIND_NAMES.duct, 'Duct run');
  for (const id of ['SA', 'RA', 'EA', 'OA', 'TA']) assert.ok(DUCT_SERVICES[id], id);
  // Entered text is trimmed and bounded; an empty entry is gone.
  const d = normalizeRaceway({ kind: 'duct', material: '  ', gauge: 'x'.repeat(30) });
  assert.equal(d.material, undefined);
  assert.equal(d.gauge.length, 12);
});

test('sizes: perimeter, section, plan width, elbow radius', () => {
  const rect = normalizeRaceway({ kind: 'duct', widthIn: 24, heightIn: 12 });
  const round = normalizeRaceway({ kind: 'duct', shape: 'round', diaIn: 12 });
  const oval = normalizeRaceway({ kind: 'duct', shape: 'oval', widthIn: 30, heightIn: 12 });
  assert.equal(ductPerimeterIn(rect), 72);
  near(ductPerimeterIn(round), Math.PI * 12);
  near(ductPerimeterIn(oval), Math.PI * 12 + 2 * 18);
  assert.equal(ductPerimeterIn(rect, 1), 2 * (26 + 14), 'outside a 1" wrap');
  assert.equal(ductSectionIn2(rect), 288);
  assert.equal(ductPlanWidthIn(round), 12);
  assert.equal(centreRadiusIn(rect), 24, 'radius elbow: 1 × the width');
  assert.equal(centreRadiusIn(round), 18, 'round: 1.5 × the diameter');
  assert.equal(centreRadiusIn(normalizeRaceway({ kind: 'duct', elbowStyle: 'mitered' })), 0);
  assert.equal(bandWidthIn(normalizeRaceway({ kind: 'duct', widthIn: 24, insulationIn: 2 })), 28);
  assert.equal(drawPxPerIn(rect, null), SCHEMATIC_PX_PER_IN, 'duct reads as duct on a sheet without a scale');
  assert.equal(supportSpacingFt(rect), 10);
});

test('drawn double-line at true size: walls, end lines, liner, insulation, round centre line, vanes', () => {
  const pts = [{ x: 0, y: 0 }, { x: 300, y: 0 }];
  const d = racewayDrawing(pts, { kind: 'duct', widthIn: 24, heightIn: 12 }, 1.5);
  assert.equal(d.lines.length, 4, 'two walls and two end lines');
  const walls = d.lines.filter((l) => Math.abs(l[0].y - l[l.length - 1].y) < 1e-9 && l[0].x !== l[l.length - 1].x);
  assert.deepEqual(walls.map((l) => Math.abs(l[0].y)), [18, 18], '24" at 1.5 pt/in: walls 36 pt apart');
  assert.equal(d.thin.length, 0);
  const lined = racewayDrawing(pts, { kind: 'duct', widthIn: 24, linerIn: 1, insulationIn: 2 }, 1.5);
  const ys = [...new Set(lined.thin.map((l) => Math.abs(Math.round(l[0].y * 100) / 100)))].sort((a, b) => a - b);
  assert.deepEqual(ys, [16.5, 21], 'liner 1" inside, insulation 2" outside');
  const round = racewayDrawing(pts, { kind: 'duct', shape: 'round', diaIn: 16 }, 1.5);
  assert.ok(round.thin.length > 5 && round.thin.every((l) => Math.abs(l[0].y) < 1e-9), 'round: a dash-dot centre line');
  const mitered = racewayDrawing([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }], { kind: 'duct', elbowStyle: 'mitered' }, 1.5);
  assert.equal(mitered.thin.length, 5, 'a mitre line and four vanes');
});

test('fittings: radius and mitered elbows, offsets, dampers and caps', () => {
  const L = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }];
  assert.deepEqual(racewayGeometry(L, { kind: 'duct' }, 1.5).fittings, [{ angle: 90, count: 1 }]);
  assert.deepEqual(racewayGeometry(L, { kind: 'duct', elbowStyle: 'mitered' }, 1.5).fittings, [{ angle: 'm90', count: 1 }]);
  // Two opposite 45s 40 pt apart (under 4 × 24" = 144 pt): one offset.
  const jog = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 228.28, y: 28.28 }, { x: 428.28, y: 28.28 }];
  assert.deepEqual(racewayGeometry(jog, { kind: 'duct' }, 1.5).fittings, [{ angle: 'offset', count: 1 }]);
  // Far apart they stay two elbows; on a pipe they are always elbows.
  const far = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 341.42, y: 141.42 }, { x: 541.42, y: 141.42 }];
  assert.deepEqual(racewayGeometry(far, { kind: 'duct' }, 1.5).fittings, [{ angle: 45, count: 2 }]);
  assert.deepEqual(racewayGeometry(jog, { kind: 'pipe' }, 1.5).fittings, [{ angle: 45, count: 2 }]);
  const marks = racewayGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }, { x: 300, y: 0 }],
    { kind: 'duct', marks: { 0: 'up', 1: 'd-vd', 2: 'd-fsd', 3: 'cap' } }, 1.5);
  assert.equal(fittingsText(marks.fittings), '1 × 90° up, 1 × volume damper, 1 × fire/smoke damper, 1 × end cap');
  const d = racewayDrawing([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }], { kind: 'duct', marks: { 1: 'd-fd' } }, 1.5);
  assert.ok(d.lines.some((l) => l.length === 2 && Math.abs(l[0].x - l[1].x) < 1e-9 && Math.abs(l[0].y - l[1].y) > 20), 'fire damper bars cross the duct');
});

test('branches: a smaller duct is a takeoff, the same size a tee; a size change on an end a transition', () => {
  const main = run({ kind: 'duct', widthIn: 24, heightIn: 12 }, [{ x: 0, y: 0 }, { x: 400, y: 0 }], 'main');
  const tap = run({ kind: 'duct', shape: 'round', diaIn: 10, branchOf: { id: 'main', at: { x: 200, y: 0 } } },
    [{ x: 200, y: 0 }, { x: 200, y: 150 }], 'tap');
  assert.equal(branchJunction(tap, [main, tap]).fitting, 'takeoff');
  Object.assign(tap, computeMeasureExtras(tap, QUARTER, { ...fmt, annotations: [main, tap] }));
  assert.deepEqual(tap.measureFittings, [{ angle: 'takeoff', count: 1 }], 'a takeoff, no separate reducer');
  const tee = run({ kind: 'duct', widthIn: 24, heightIn: 12, branchOf: { id: 'main', at: { x: 100, y: 0 } } },
    [{ x: 100, y: 0 }, { x: 100, y: -150 }], 'tee', [main]);
  assert.deepEqual(tee.measureFittings, [{ angle: 'tee', count: 1 }]);
  const next = run({ kind: 'duct', widthIn: 18, heightIn: 12, branchOf: { id: 'main', at: { x: 400, y: 0 } } },
    [{ x: 400, y: 0 }, { x: 600, y: 0 }], 'next', [main]);
  assert.deepEqual(next.measureFittings, [{ angle: 'transition', count: 1 }]);
});

test('sheet-metal area and insulation wrap, saved and scheduled; none without a scale', () => {
  const a = run({ kind: 'duct', widthIn: 24, heightIn: 12, insulationIn: 1 }, [{ x: 0, y: 0 }, { x: 720, y: 0 }]);
  near(a.measureDuctArea, 6 * 40, 1e-9, '72" perimeter × 40 ft');
  near(a.measureWrapArea, 80 / 12 * 40, 1e-9);
  assert.equal(a.measureAreaUnit, 'ft²');
  assert.match(a.measureText, /Area 240\.00 ft²$/u);
  assert.equal(a.measureHangers, 4);
  const back = measureExtrasFromJson('measurePerimeter', measureExtrasToJson(a));
  assert.deepEqual(back.raceway, a.raceway);
  near(back.measureDuctArea, a.measureDuctArea);
  near(back.measureWrapArea, a.measureWrapArea);
  const b = run({ kind: 'duct', widthIn: 24, heightIn: 12, insulationIn: 1 }, [{ x: 0, y: 50 }, { x: 360, y: 50 }]);
  const rows = racewaySchedule([a, b]);
  assert.equal(rows.length, 1);
  near(rows[0].area.value, 360);
  const table = racewayScheduleTable(rows, { title: 'T', size: 'Size', runs: 'Runs', length: 'Length', bends: 'B' }, (m) => `${m.value} ${m.unit}`);
  assert.deepEqual(table.columns.slice(-2), ['Supports', 'Area']);
  assert.equal(table.rows[0].cells.at(-1), '360 ft²');
  const uncal = { type: 'measurePerimeter', measureKind: 'raceway', points: [{ x: 0, y: 0 }, { x: 720, y: 0 }], raceway: { kind: 'duct' } };
  Object.assign(uncal, computeMeasureExtras(uncal, { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, fmt));
  assert.equal(uncal.measureDuctArea, undefined);
  assert.doesNotMatch(uncal.measureText, /Area/u);
});

test('hydronic and refrigerant piping on the pipe model; duct colour follows its service', () => {
  for (const id of ['CHWS', 'CHWR', 'HHWS', 'HHWR', 'CWS', 'CWR', 'RS', 'RL']) {
    assert.equal(PIPE_SERVICES[id].discipline, 'mechanical', id);
  }
  const rs = normalizeRaceway({ kind: 'pipe', service: 'RS', size: '1-1/8' });
  assert.equal(rs.material, 'CU-ACR');
  assert.equal(racewayLabel(rs), '1-1/8" RS, Copper ACR');
  assert.equal(runDiscipline(rs), 'mechanical');
  assert.equal(runDiscipline(normalizeRaceway({ kind: 'pipe', service: 'FP' })), 'fire');
  const duct = run({ kind: 'duct', service: 'SA' }, [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  duct.strokeColor = duct.color = DUCT_SERVICES.SA.color;
  setMeasureExtraProp(duct, 'raceway', { service: 'EA' });
  assert.equal(duct.strokeColor, DUCT_SERVICES.EA.color);
  setMeasureExtraProp(duct, 'raceway', { shape: 'round' });
  assert.equal(duct.raceway.diaIn, 24, 'rect to round keeps the width as the diameter');
  setMeasureExtraProp(duct, 'raceway', { material: null });
  assert.equal(duct.raceway.material, undefined);
});
