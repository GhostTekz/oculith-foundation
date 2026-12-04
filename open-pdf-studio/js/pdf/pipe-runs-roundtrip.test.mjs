// Pipe runs on real PDF bytes (docs/reference/editor/pipe-and-duct-runs.md):
// every material, the plumbing and fire services with their line types,
// slope, insulation, true size, valves and cleanouts, and a wye into a
// sanitary main save and reopen on a /Rotate 90 sheet with an offset CropBox.
// Other viewers get the service abbreviations in the appearance.

import assert from 'node:assert/strict';
import test from 'node:test';
import { degrees, PDFDocument } from 'pdf-lib';
import { installRunTestHooks, openDocument, save, reopenRuns, runAppearances } from './run-roundtrip.testhulp.mjs';

const m = await installRunTestHooks();
const { PIPE_MATERIAL_IDS } = await import('../annotations/runs/pipe-catalog.js');
const { PIPE_SERVICE_IDS, PIPE_SERVICES } = await import('../annotations/runs/services.js');
const QUARTER_INCH = { pixelsPerUnit: 18, unit: 'ft' };

test('pipe runs save and reopen with their service, material, slope, insulation, marks and fittings', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([1224, 792]);
  page.setCropBox(20, 30, 1180, 740);
  page.setRotation(degrees(90));
  openDocument(QUARTER_INCH);
  const made = [];
  PIPE_MATERIAL_IDS.forEach((material, i) => {
    const y = 40 + i * 18;
    made.push(m.createRacewayAnnotation([{ x: 40, y }, { x: 400, y }],
      { kind: 'pipe', service: 'CW', material, marks: { 1: 'v-ball' }, trueSize: i % 3 === 0 }, 1));
  });
  PIPE_SERVICE_IDS.forEach((service, i) => {
    const y = 40 + i * 30;
    made.push(m.createRacewayAnnotation([{ x: 480, y }, { x: 900, y }, { x: 900, y: y + 20 }],
      { kind: 'pipe', service, size: '2', insulationIn: service === 'HW' ? 1 : undefined, marks: { 0: 'v-gate', 2: 'cap' } }, 1));
  });
  const main = m.createRacewayAnnotation([{ x: 40, y: 600 }, { x: 700, y: 600 }],
    { kind: 'pipe', service: 'SAN', size: '4', slope: { value: 0.25 }, marks: { 0: 'cleanout' } }, 1);
  main.id = 'san-main';
  const wye = m.createRacewayAnnotation([{ x: 300, y: 600 }, { x: 420, y: 480 }],
    { kind: 'pipe', service: 'SAN', size: '2', branchOf: { id: 'san-main', at: { x: 300, y: 600 } } }, 1);
  made.push(main, wye);
  openDocument(QUARTER_INCH, made);
  m.recalculateAllMeasurements();
  assert.deepEqual(wye.measureFittings, [{ angle: 'wye', count: 1 }, { angle: 'reducer', count: 1 }]);
  const saved = await save(await source.save(), made, QUARTER_INCH);
  const back = await reopenRuns(saved);
  assert.equal(back.length, made.length);
  for (const a of made) {
    const b = back.find((x) => JSON.stringify(x.raceway) === JSON.stringify(a.raceway));
    assert.ok(b, `${a.subject} reopens with the same run object`);
    assert.deepEqual(b.measureFittings, a.measureFittings, `${a.subject} fittings`);
    assert.equal(b.measureHangers, a.measureHangers, `${a.subject} hangers`);
    assert.equal(b.strokeColor || b.color, a.strokeColor, `${a.subject} keeps its service colour`);
  }
  const san = back.find((x) => x.raceway.service === 'SAN' && x.raceway.size === '4');
  assert.ok(Math.abs(san.measureFall - san.measureValue * 0.25 / 12) < 1e-9, 'fall = slope × length');
  assert.match(san.measureText, /4" SAN, Cast iron no-hub · 1 × cleanout · Slope 1\/4"\/ft · fall /u);
  assert.equal(back.find((x) => x.raceway.service === 'HW').raceway.insulationIn, 1);
  // Recalculated after reopening: the wye is found again (run ids are saved).
  openDocument(QUARTER_INCH, back);
  m.recalculateAllMeasurements();
  const w = back.find((x) => x.raceway.branchOf);
  assert.deepEqual(w.measureFittings, [{ angle: 'wye', count: 1 }, { angle: 'reducer', count: 1 }]);
  // Other viewers see the service abbreviations set along the lines.
  const aps = (await runAppearances(saved)).join('\n');
  for (const id of ['CW', 'SAN', 'G', 'FP']) assert.ok(aps.includes(`(${PIPE_SERVICES[id].abbr}) Tj`), `${id} in the appearance`);
  assert.match(aps, / Tm\n/u, 'rotated text along the line');
});

test('a placed takeoff table and the runs behind it survive save and reopen; the takeoff rebuilds the same', async () => {
  const { runTakeoff, runTakeoffTable, runTakeoffCsv } = await import('../quantities/run-schedule.js');
  const { createAnnotation } = await import('../annotations/factory.js');
  const source = await PDFDocument.create();
  source.addPage([1224, 792]);
  openDocument(QUARTER_INCH);
  const runs = [
    m.createRacewayAnnotation([{ x: 60, y: 100 }, { x: 600, y: 100 }], { kind: 'pipe', service: 'CW', size: '1', marks: { 1: 'v-ball' } }, 1),
    m.createRacewayAnnotation([{ x: 60, y: 200 }, { x: 600, y: 200 }, { x: 600, y: 400 }], { kind: 'duct', service: 'SA', widthIn: 20, heightIn: 10 }, 1),
    m.createRacewayAnnotation([{ x: 60, y: 300 }, { x: 400, y: 300 }], { kind: 'conduit', tradeSize: '1', tag: 'F-2' }, 1),
  ];
  const fmt = m.formatMeasurement;
  const before = runTakeoff(runs);
  const table = runTakeoffTable(before, { title: 'Takeoff' }, fmt);
  const placed = createAnnotation({ type: 'scheduleTable', page: 1, x: 36, y: 36, width: table.width, height: table.height,
    title: table.title, columns: table.columns, rows: table.rows, subject: 'Takeoff', color: '#000000', lineWidth: 0.5, opacity: 1 });
  const saved = await save(await source.save(), [...runs, placed], QUARTER_INCH);
  const back = await reopenRuns(saved);
  const after = runTakeoff(back);
  const shape = (rows) => rows.map((r) => [r.discipline, r.system, r.material, r.size, r.count, r.total.value.toFixed(6), r.total.unit,
    JSON.stringify(r.fittings), r.hangers, r.area ? r.area.value.toFixed(6) : null]);
  assert.deepEqual(shape(after), shape(before));
  assert.equal(runTakeoffCsv(after), runTakeoffCsv(before), 'the same CSV from the reopened file');
  // The placed table reopens with its columns and cells.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false, verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const colors = await m.extractAnnotationColors(1, await PDFDocument.load(saved));
    let tbl = null;
    for (const raw of await page.getAnnotations()) {
      const a = await m.convertPdfAnnotation(raw, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (a?.type === 'scheduleTable') tbl = a;
    }
    assert.ok(tbl, 'the table reopens');
    assert.deepEqual(tbl.columns, table.columns);
    assert.deepEqual(tbl.rows.map((r) => r.cells), table.rows.map((r) => r.cells));
  } finally {
    await task.destroy();
  }
});
