// Duct runs and mechanical piping on real PDF bytes
// (docs/reference/editor/pipe-and-duct-runs.md): rectangular, round and flat
// oval duct with liner, insulation, mitered elbows, dampers, a takeoff and a
// transition, and hydronic / refrigerant pipe, saved and reopened on a
// /Rotate 90 sheet with an offset CropBox; the drawn wall spacing in the
// saved appearance is the duct width through the page scale.

import assert from 'node:assert/strict';
import test from 'node:test';
import { degrees, PDFDocument } from 'pdf-lib';
import { installRunTestHooks, openDocument, save, reopenRuns, runAppearances } from './run-roundtrip.testhulp.mjs';

const m = await installRunTestHooks();
const { DUCT_SERVICE_IDS } = await import('../annotations/runs/services.js');
const QUARTER_INCH = { pixelsPerUnit: 18, unit: 'ft' };

test('duct and hydronic runs save and reopen with sizes, marks, fittings, areas and hangers', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([1224, 792]);
  page.setCropBox(20, 30, 1180, 740);
  page.setRotation(degrees(90));
  openDocument(QUARTER_INCH);
  const main = m.createRacewayAnnotation([{ x: 60, y: 100 }, { x: 700, y: 100 }, { x: 700, y: 400 }],
    { kind: 'duct', service: 'SA', widthIn: 36, heightIn: 18, linerIn: 1, material: 'Galvanized', gauge: '22',
      marks: { 0: 'd-fd', 1: 'd-vd' }, tag: 'AHU-1 SA' }, 1);
  main.id = 'sa-main';
  const tap = m.createRacewayAnnotation([{ x: 300, y: 100 }, { x: 300, y: 300 }],
    { kind: 'duct', shape: 'round', diaIn: 12, branchOf: { id: 'sa-main', at: { x: 300, y: 100 } }, marks: { 1: 'd-vd' } }, 1);
  const trans = m.createRacewayAnnotation([{ x: 700, y: 400 }, { x: 700, y: 600 }],
    { kind: 'duct', widthIn: 24, heightIn: 18, branchOf: { id: 'sa-main', at: { x: 700, y: 400 } } }, 1);
  const made = [main, tap, trans];
  DUCT_SERVICE_IDS.forEach((service, i) => {
    const x = 60 + i * 120;
    made.push(m.createRacewayAnnotation([{ x, y: 500 }, { x: x + 80, y: 500 }, { x: x + 80, y: 580 }],
      { kind: 'duct', service, shape: i % 2 ? 'oval' : 'rect', widthIn: 16, heightIn: 10, elbowStyle: 'mitered', insulationIn: 1.5, marks: { 2: 'cap' } }, 1));
  });
  for (const [i, service] of ['CHWS', 'CHWR', 'HHWS', 'HHWR', 'CWS', 'CWR', 'RS', 'RL'].entries()) {
    made.push(m.createRacewayAnnotation([{ x: 800, y: 60 + i * 30 }, { x: 1100, y: 60 + i * 30 }],
      { kind: 'pipe', service, size: service.startsWith('R') ? '7/8' : '3', insulationIn: 1, marks: { 1: 'v-bfly' } }, 1));
  }
  openDocument(QUARTER_INCH, made);
  m.recalculateAllMeasurements();
  assert.deepEqual(tap.measureFittings, [{ angle: 'd-vd', count: 1 }, { angle: 'takeoff', count: 1 }]);
  assert.deepEqual(trans.measureFittings, [{ angle: 'transition', count: 1 }]);
  const saved = await save(await source.save(), made, QUARTER_INCH);
  const back = await reopenRuns(saved);
  assert.equal(back.length, made.length);
  for (const a of made) {
    const b = back.find((x) => JSON.stringify(x.raceway) === JSON.stringify(a.raceway));
    assert.ok(b, `${a.subject} reopens with the same run object`);
    assert.deepEqual(b.measureFittings, a.measureFittings, `${a.subject} fittings`);
    assert.equal(b.measureHangers, a.measureHangers, `${a.subject} hangers`);
    if (a.raceway.kind === 'duct') {
      assert.ok(Math.abs(b.measureDuctArea - a.measureDuctArea) < 1e-6, `${a.subject} sheet-metal area`);
      assert.equal(b.measureAreaUnit, 'ft²');
    }
  }
  const sa = back.find((x) => x.raceway.tag === 'AHU-1 SA');
  assert.match(sa.measureText, /^AHU-1 SA · .* · 36×18 SA, Galvanized 22 ga, 1" liner · 1 × 90°, 1 × volume damper, 1 × fire damper · Area /u);
  // Branches are found again after reopening.
  openDocument(QUARTER_INCH, back);
  m.recalculateAllMeasurements();
  assert.deepEqual(back.find((x) => x.raceway.shape === 'round').measureFittings, [{ angle: 'd-vd', count: 1 }, { angle: 'takeoff', count: 1 }]);
  // The appearance draws the 36" duct's walls 54 pt apart (36 in × 1.5 pt/in):
  // on the rotated page the first leg runs along PDF y, so the walls are two
  // vertical lines at x and x + 54.
  const aps = await runAppearances(saved);
  const ap = aps.find((s) => s.includes('(AHU-1 SA') || s.includes('AHU-1 SA'));
  assert.ok(ap, 'the main duct has an appearance');
  const xs = [...ap.matchAll(/([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l/g)].map((g) => [Number(g[1]), Number(g[3])])
    .filter(([a, b]) => Math.abs(a - b) < 1e-3).map(([a]) => a);
  const span = Math.max(...xs) - Math.min(...xs);
  assert.ok(xs.some((x) => xs.some((y) => Math.abs(Math.abs(x - y) - 54) < 0.05)), `walls 54 pt apart (${span})`);
});
