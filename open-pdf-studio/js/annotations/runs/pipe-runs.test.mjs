// Pipe runs: materials and sizes, services and their line types, slope and
// fall, insulation, valves and cleanouts as run marks, drainage branch
// fittings, hanger counts (docs/reference/editor/pipe-and-duct-runs.md).

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeRaceway, racewayLabel, racewayGeometry, racewayDrawing, branchJunction, supportSpacingFt, bandWidthIn,
  slopeRatio, slopeText, serviceLine, kindAngles, fittingsText, centreRadiusIn,
} from '../raceway.js';
import { PIPE_MATERIALS, PIPE_MATERIAL_IDS, pipeSizes, pipeOD, pipeHangerFt } from './pipe-catalog.js';
import { PIPE_SERVICES, PIPE_SERVICE_IDS, isDrainService } from './services.js';
import { computeMeasureExtras, measureExtrasToJson, measureExtrasFromJson, setMeasureExtraProp } from '../measure-extras.js';
import { racewaySchedule } from '../../quantities/raceway-schedule.js';

const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const QUARTER = { pixelsPerUnit: 18, unit: 'ft', calibrated: true };
const fmt = {
  formatMeasurement: (m) => `${m.value.toFixed(3)} ${m.unit}`,
  formatDimensionText: (m) => `${m.value.toFixed(3)} ${m.unit}`,
};
const run = (raceway, points, id) => {
  const ann = { type: 'measurePerimeter', measureKind: 'raceway', page: 1, points, raceway, ...(id ? { id } : {}) };
  Object.assign(ann, computeMeasureExtras(ann, QUARTER, fmt));
  return ann;
};

test('materials: every one has sizes with outside diameters that grow', () => {
  assert.equal(PIPE_MATERIAL_IDS.length, 18);
  for (const id of PIPE_MATERIAL_IDS) {
    const sizes = pipeSizes(id);
    assert.ok(sizes.length >= 5, `${id} sizes`);
    const ods = sizes.map((s) => pipeOD(id, s));
    assert.deepEqual(ods, ods.slice().sort((a, b) => a - b), `${id} outside diameters grow`);
    for (const s of sizes) assert.ok(pipeHangerFt(id, s) > 0, `${id} ${s} hanger spacing`);
  }
  // Copper tube: outside diameter = nominal + 1/8".
  assert.equal(pipeOD('CU-L', '3/4'), 0.875);
  assert.equal(pipeOD('CU-K', '2'), 2.125);
  assert.equal(pipeOD('PEX', '1'), 1.125);
  // Iron pipe size.
  assert.equal(pipeOD('STL40', '2'), 2.375);
  assert.equal(pipeOD('PVC80', '4'), 4.5);
  assert.equal(pipeOD('HDPE', '24'), 24);
  // ACR tube is named by its outside diameter.
  assert.equal(pipeOD('CU-ACR', '7/8'), 0.875);
  assert.equal(pipeOD('DI', '6'), 6.9);
  assert.equal(pipeOD('CI-NH', '4'), 4.38);
  assert.deepEqual(pipeSizes('CU-DWV').slice(0, 2), ['1-1/4', '1-1/2']);
  assert.equal(pipeSizes('CPVC').at(-1), '2');
});

test('services: abbreviations, disciplines, drains, default materials exist', () => {
  for (const id of ['CW', 'HW', 'HWR', 'TW', 'SAN', 'W', 'V', 'ST', 'OST', 'G', 'CA', 'CD', 'FP', 'SP']) {
    assert.ok(PIPE_SERVICES[id], id);
    assert.ok(PIPE_MATERIALS[PIPE_SERVICES[id].material], `${id} default material`);
    assert.match(PIPE_SERVICES[id].color, /^#[0-9a-f]{6}$/u);
  }
  assert.equal(PIPE_SERVICES.FP.discipline, 'fire');
  assert.equal(isDrainService('SAN'), true);
  assert.equal(isDrainService('V'), false);
  assert.equal(isDrainService('CW'), false);
  assert.ok(PIPE_SERVICE_IDS.length >= 14);
});

test('normalising: defaults, the service picks the material, sizes per material, slope and insulation only when set', () => {
  assert.deepEqual(normalizeRaceway({ kind: 'pipe' }), { kind: 'pipe', service: 'CW', material: 'CU-L', size: '3/4', trueSize: false });
  assert.deepEqual(normalizeRaceway({ kind: 'pipe', service: 'SAN' }), { kind: 'pipe', service: 'SAN', material: 'CI-NH', size: '1-1/2', trueSize: false });
  assert.equal(normalizeRaceway({ kind: 'pipe', material: 'CI-NH', size: '1/2' }).size, '1-1/2', 'no 1/2" no-hub: the first size from 3/4"');
  const p = normalizeRaceway({ kind: 'pipe', service: 'HW', size: '1', insulationIn: 1, slope: { value: 0.25 } });
  assert.deepEqual(p.slope, { value: 0.25, unit: 'inft' });
  assert.equal(p.insulationIn, 1);
  assert.equal(normalizeRaceway({ kind: 'pipe', slope: { value: -1 } }).slope, undefined);
  assert.equal(racewayLabel(p), '1" HW, Copper L, 1" insul.');
  assert.equal(racewayLabel(normalizeRaceway({ kind: 'pipe', service: 'SAN', size: '4' })), '4" SAN, Cast iron no-hub');
});

test('hanger spacing after IPC Table 308.5', () => {
  const sp = (material, size) => supportSpacingFt(normalizeRaceway({ kind: 'pipe', material, size }));
  assert.equal(sp('CU-L', '1'), 6);
  assert.equal(sp('CU-L', '1-1/4'), 6);
  assert.equal(sp('CU-L', '2'), 10);
  near(sp('PEX', '3/4'), 32 / 12);
  assert.equal(sp('PEX', '1-1/2'), 4);
  assert.equal(sp('CPVC', '1'), 3);
  assert.equal(sp('PVC40', '2'), 4);
  assert.equal(sp('STL40', '2'), 12);
  assert.equal(sp('CI-NH', '4'), 5);
  // 40 ft of 1" copper (720 pt at 1/4" = 1'-0"): 7 hangers at 6 ft.
  assert.equal(run({ kind: 'pipe', size: '1' }, [{ x: 0, y: 0 }, { x: 720, y: 0 }]).measureHangers, 7);
});

test('slope: 1/4"/ft over 40 ft falls 10" (0.833 ft); percent too; none without a scale', () => {
  assert.equal(slopeRatio({ value: 0.25, unit: 'inft' }), 0.25 / 12);
  assert.equal(slopeRatio({ value: 2, unit: 'pct' }), 0.02);
  assert.equal(slopeText({ value: 0.125, unit: 'inft' }), '1/8"/ft');
  assert.equal(slopeText({ value: 1, unit: 'pct' }), '1%');
  const san = run({ kind: 'pipe', service: 'SAN', size: '4', slope: { value: 0.25 } }, [{ x: 0, y: 0 }, { x: 720, y: 0 }]);
  near(san.measureFall, 40 * 0.25 / 12, 1e-9);
  assert.match(san.measureText, /4" SAN, Cast iron no-hub · Slope 1\/4"\/ft · fall 0\.833 ft$/u);
  const back = measureExtrasFromJson('measurePerimeter', measureExtrasToJson(san));
  near(back.measureFall, san.measureFall);
  const uncal = { type: 'measurePerimeter', measureKind: 'raceway', points: [{ x: 0, y: 0 }, { x: 720, y: 0 }],
    raceway: { kind: 'pipe', service: 'SAN', slope: { value: 0.25 } } };
  Object.assign(uncal, computeMeasureExtras(uncal, { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, fmt));
  assert.equal(uncal.measureFall, undefined);
  assert.match(uncal.measureText, /^Scale not set · .*Slope 1\/4"\/ft$/u);
});

test('service line: dash pattern and the abbreviation in breaks every 2"', () => {
  const path = [{ x: 0, y: 0 }, { x: 600, y: 0 }];
  const cw = serviceLine(path, PIPE_SERVICES.CW);
  assert.equal(cw.texts.length, 4, 'breaks at 72, 216, 360, 504');
  assert.equal(cw.lines.length, 5, 'solid: one piece between breaks');
  assert.deepEqual(cw.texts.map((t) => t.text), ['CW', 'CW', 'CW', 'CW']);
  near(cw.texts[0].x, 72);
  const hw = serviceLine(path, PIPE_SERVICES.HW);
  assert.ok(hw.lines.length > 30, 'HW is dashed');
  // A short run gets one break in the middle; a very short one none.
  assert.equal(serviceLine([{ x: 0, y: 0 }, { x: 100, y: 0 }], PIPE_SERVICES.CW).texts.length, 1);
  assert.equal(serviceLine([{ x: 0, y: 0 }, { x: 20, y: 0 }], PIPE_SERVICES.CW).texts.length, 0);
  // Text never reads upside down.
  const back = serviceLine([{ x: 600, y: 0 }, { x: 0, y: 0 }], PIPE_SERVICES.CW);
  assert.ok(Math.abs(back.texts[0].angle) < 1e-9);
  // The drawing carries the texts.
  const d = racewayDrawing(path, { kind: 'pipe', service: 'G' }, 1.5);
  assert.equal(d.texts[0].text, 'G');
});

test('true size: two walls at the outside diameter, insulation as a dashed outer pair', () => {
  const rw = { kind: 'pipe', material: 'STL40', size: '4', trueSize: true, insulationIn: 1.5 };
  assert.equal(bandWidthIn(normalizeRaceway(rw)), 4.5 + 3);
  const d = racewayDrawing([{ x: 0, y: 0 }, { x: 300, y: 0 }], rw, 1.5);
  const walls = d.lines.filter((l) => l.length >= 2 && Math.abs(l[0].y - l[l.length - 1].y) < 1e-9);
  assert.deepEqual(walls.map((l) => Math.abs(l[0].y)).sort(), [4.5 * 1.5 / 2, 4.5 * 1.5 / 2]);
  assert.ok(d.thin.length > 10 && d.thin.every((l) => Math.abs(Math.abs(l[0].y) - 7.5 * 1.5 / 2) < 1e-9), 'dashed insulation lines');
  assert.deepEqual(d.texts, []);
  // Long-radius steel elbow: 1.5 × OD.
  near(centreRadiusIn(normalizeRaceway(rw)), 6.75);
});

test('pipe elbows: 22-1/2° and 11-1/4° bends count; valves, cleanout and cap as marks', () => {
  assert.deepEqual(kindAngles('pipe').slice().sort((a, b) => a - b), [11.25, 22.5, 45, 60, 90]);
  const a = 22.5 * Math.PI / 180;
  const pts = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200 + 200 * Math.cos(a), y: 200 * Math.sin(a) }, { x: 600, y: 200 * Math.sin(a) + 1e-9 }];
  const g = racewayGeometry(pts, { kind: 'pipe', marks: { 0: 'v-gate', 1: 'cleanout', 3: 'cap' } }, 1.5);
  assert.deepEqual(g.fittings.map((f) => f.angle), [22.5, 'v-gate', 'cleanout', 'cap']);
  assert.equal(g.fittings.find((f) => f.angle === 22.5).count, 2);
  assert.equal(fittingsText([{ angle: 'v-bfp', count: 1 }, { angle: 'v-prv', count: 2 }]), '1 × backflow preventer, 2 × PRV');
  // Every valve draws as a run mark.
  for (const v of ['v-gate', 'v-ball', 'v-check', 'v-prv', 'v-bfp', 'v-bfly']) {
    const d = racewayDrawing([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }], { kind: 'pipe', marks: { 1: v } }, 1.5);
    assert.ok(d.lines.length >= 2, v);
  }
  // Pipe marks are kept, a conduit pull box on a pipe is dropped.
  assert.deepEqual(normalizeRaceway({ kind: 'pipe', marks: { 0: 'v-check', 1: 'pull' } }).marks, { 0: 'v-check' });
});

test('branches into a drain are wyes and combos; into a supply or vent, tees', () => {
  const main = (service) => run({ kind: 'pipe', service, size: '4' }, [{ x: 0, y: 0 }, { x: 400, y: 0 }], 'main');
  const branch = (service, end) => run({ kind: 'pipe', service, size: '2', branchOf: { id: 'main', at: { x: 200, y: 0 } } },
    [{ x: 200, y: 0 }, end], 'b');
  const at45 = { x: 300, y: 100 }, at90 = { x: 200, y: 150 };
  const j = (service, end) => { const m = main(service); const b = branch(service, end); return branchJunction(b, [m, b]); };
  assert.equal(j('SAN', at45).fitting, 'wye');
  assert.equal(j('SAN', at90).fitting, 'combo');
  assert.equal(j('ST', at90).fitting, 'combo');
  assert.equal(j('V', at90).fitting, 'tee');
  assert.equal(j('CW', at90).fitting, 'tee');
  const m = main('SAN');
  const b = branch('SAN', at45);
  Object.assign(b, computeMeasureExtras(b, QUARTER, { ...fmt, annotations: [m, b] }));
  assert.deepEqual(b.measureFittings, [{ angle: 'wye', count: 1 }, { angle: 'reducer', count: 1 }]);
});

test('a pipe in its service colour follows a service change; the schedule groups by size, service and material', () => {
  const ann = run({ kind: 'pipe', service: 'CW', size: '1' }, [{ x: 0, y: 0 }, { x: 360, y: 0 }]);
  ann.strokeColor = ann.color = PIPE_SERVICES.CW.color;
  ann.subject = racewayLabel(ann.raceway);
  setMeasureExtraProp(ann, 'raceway', { service: 'HW' });
  assert.equal(ann.strokeColor, PIPE_SERVICES.HW.color);
  assert.equal(ann.subject, '1" HW, Copper L');
  setMeasureExtraProp(ann, 'raceway', { slope: { value: 0.125 } });
  assert.deepEqual(ann.raceway.slope, { value: 0.125, unit: 'inft' });
  setMeasureExtraProp(ann, 'raceway', { slope: null });
  assert.equal(ann.raceway.slope, undefined, 'a cleared slope is gone');
  const rows = racewaySchedule([
    run({ kind: 'pipe', service: 'CW', size: '1' }, [{ x: 0, y: 0 }, { x: 360, y: 0 }]),
    run({ kind: 'pipe', service: 'CW', size: '1', marks: { 1: 'v-ball' } }, [{ x: 0, y: 50 }, { x: 360, y: 50 }]),
    run({ kind: 'conduit' }, [{ x: 0, y: 100 }, { x: 360, y: 100 }]),
  ]);
  assert.deepEqual(rows.map((r) => [r.kind, r.size, r.count]), [['conduit', '3/4" EMT', 1], ['pipe', '1" CW, Copper L', 2]]);
  assert.deepEqual(rows[1].fittings, [{ angle: 'v-ball', count: 1 }]);
  assert.equal(rows[1].hangers, 8, '2 × 20 ft of 1" copper at 6 ft');
});

test('height of risers and drops: shown apart, the drawn length and the hangers stay, only on a scaled sheet', () => {
  const pts = [{ x: 0, y: 0 }, { x: 720, y: 0 }];
  const flat = run({ kind: 'pipe', size: '1' }, pts);
  const up = run({ kind: 'pipe', size: '1', vertFt: 12 }, pts);
  near(up.measureValue, flat.measureValue);
  assert.equal(up.measureHangers, flat.measureHangers);
  assert.match(up.measureText, / \+ .*12.* vertical · /u);
  assert.doesNotMatch(flat.measureText, /vertical/u);
  const uncal = { type: 'measurePerimeter', measureKind: 'raceway', points: pts, raceway: { kind: 'pipe', vertFt: 12 } };
  Object.assign(uncal, computeMeasureExtras(uncal, { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, fmt));
  assert.doesNotMatch(uncal.measureText, /vertical/u);
  // It survives a save and a reopen.
  assert.equal(measureExtrasFromJson('measurePerimeter', measureExtrasToJson(up)).raceway.vertFt, 12);
  // Pipe and duct only, and never a negative or absurd height.
  assert.equal(normalizeRaceway({ kind: 'conduit', vertFt: 12 }).vertFt, undefined);
  for (const vertFt of [0, -4, 'x', Infinity, 5000]) assert.equal(normalizeRaceway({ kind: 'duct', vertFt }).vertFt, undefined);
});
