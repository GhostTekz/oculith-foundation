// Totals and exports of a measurement whose points lie under two scales:
// value columns stay numeric, the scale is said in a column of its own, and
// a total that includes an unresolved crossing says so beside it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { computeMeasureExtras } = await import('../annotations/measure-extras.js');
const { markupCsv, markupSummaryRows } = await import('../annotations/markup-csv.js');
const { markupSummaryXml } = await import('../annotations/markup-xml.js');
const { hasAmbiguousMark, stripAmbiguousMark } = await import('../annotations/ambiguous-mark.js');
const { selectionMeasureTotal, sumMeasurements, totalWithScaleNote } = await import('./measurement-summary.js');
const { legendTotalText, measurementLegend } = await import('./measurement-legend.js');
const { runLengthText, runTakeoff, runTakeoffCsv } = await import('./run-schedule.js');
const { combineSummaries, summaryTable, totalsOf, totalsTable, totalsText } = await import('../batch/summary-output.js');
const { fileSummaryRows } = await import('../batch/summary-read.js');

const NOTE = 'ambiguous: Detail 3 (1:20) / Page scale (1:100)';
const crossing = { id: 'a', type: 'measureDistance', page: 1, measureValue: 1270, measureUnit: 'mm', measureText: '1270 (?)',
  measureCalibrated: true, subject: 'Run' };
const plain = { id: 'b', type: 'measureDistance', page: 1, measureValue: 500, measureUnit: 'mm', measureText: '500',
  measureCalibrated: true, subject: 'Run' };
const chosen = { id: 'c', type: 'measureDistance', page: 1, measureValue: 6350, measureUnit: 'mm', measureText: '6350',
  measureCalibrated: true, subject: 'Run', measureScaleChoice: { source: 'page', ppm: 28.346 } };
const scaleNote = (a) => (a.id === 'a' ? { ambiguous: true, text: NOTE } : a.id === 'c' ? { ambiguous: false, text: 'chosen: Page scale (1:100)' } : null);

const parseCsv = (text) => text.replace(/^﻿/u, '').trim().split('\r\n')
  .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/gu)].map((m) => m[1].replaceAll('""', '"')));

test('the marker helpers', () => {
  assert.equal(hasAmbiguousMark('1270 (?)'), true);
  assert.equal(hasAmbiguousMark(crossing), true);
  assert.equal(hasAmbiguousMark(plain), false);
  assert.equal(stripAmbiguousMark('23\'-10 1/2" (?)'), '23\'-10 1/2"');
  assert.equal(stripAmbiguousMark('500'), '500');
});

test('markups CSV: the measurement text has no (?), the scale has its own column', () => {
  const [header, ...rows] = parseCsv(markupCsv([crossing, plain, chosen], null, '', null, null, null, null, '', null, null, { scaleNote }));
  const shown = header.indexOf('Measurement shown');
  const scale = header.indexOf('Measurement scale');
  assert.ok(scale > shown, header.join('|'));
  assert.equal(scale, header.length - 1, 'added last, so earlier columns keep their place');
  assert.deepEqual(rows.map((r) => r[shown]), ['1270', '500', '6350']);
  assert.deepEqual(rows.map((r) => r[scale]), [NOTE, '', 'chosen: Page scale (1:100)']);
  // Without a crossing the export is as before: no scale column.
  const [plainHeader] = parseCsv(markupCsv([plain], null, '', null, null, null, null, '', null, null, { scaleNote }));
  assert.equal(plainHeader.includes('Measurement scale'), false);
  // Without the app's note a marked label still flags the row.
  const rowsNoNote = markupSummaryRows([crossing]);
  assert.equal(rowsNoNote[0].measurementScale, 'ambiguous');
  assert.equal(rowsNoNote[0].measurementText, '1270');
});

test('markups XML: the scale is an attribute, the text has no (?)', () => {
  const xml = markupSummaryXml({ sourcePath: 'set.pdf', rows: markupSummaryRows([crossing, plain], null, null, null, null, null, null, null, { scaleNote }) });
  assert.match(xml, /<Measurement status="UNVERIFIED" scale="ambiguous: Detail 3 \(1:20\) \/ Page scale \(1:100\)">1270<\/Measurement>/u);
  assert.match(xml, /<Measurement status="UNVERIFIED">500<\/Measurement>/u);
});

test('panel, selection and legend totals add the numbers and say when one has an unclear scale', () => {
  const total = sumMeasurements([crossing, plain]);
  assert.deepEqual(total, { value: 1770, unit: 'mm', unclearScale: 1 });
  assert.deepEqual(sumMeasurements([plain, chosen]), { value: 6850, unit: 'mm' }, 'a chosen scale is resolved');
  assert.equal(totalWithScaleNote('1770 mm', total), '1770 mm (includes 1 with unclear scale (?))');
  assert.equal(totalWithScaleNote('6850 mm', sumMeasurements([plain, chosen])), '6850 mm');
  assert.equal(selectionMeasureTotal([crossing, plain]).unclearScale, 1);
  const [row] = measurementLegend([crossing, plain, chosen]);
  assert.equal(row.total.value, 8120);
  assert.equal(row.total.unclearScale, 1);
  assert.equal(legendTotalText(row, (m) => `${m.value} ${m.unit}`), '8120 mm (includes 1 with unclear scale (?))');
});

test('run takeoff: the length stays a number, the Scale column says it', () => {
  const fmt = { formatMeasurement: (m) => `${m.value.toFixed(2)} ${m.unit}`, formatDimensionText: (m) => `${m.value.toFixed(2)} ${m.unit}` };
  const run = (id, y, mark) => {
    const ann = { id, type: 'measurePerimeter', measureKind: 'raceway', page: 1, points: [{ x: 0, y }, { x: 360, y }],
      raceway: { kind: 'conduit', tradeSize: '3/4' } };
    Object.assign(ann, computeMeasureExtras(ann, { pixelsPerUnit: 18, unit: 'ft', calibrated: true }, fmt));
    if (mark) ann.measureText = `${ann.measureText} (?)`;
    return ann;
  };
  const [row] = runTakeoff([run('r1', 0, true), run('r2', 10, false)]);
  assert.equal(row.total.unclearScale, 1);
  assert.equal(runLengthText(row, fmt.formatMeasurement), '40.00 ft (includes 1 with unclear scale (?))');
  const [head, line] = runTakeoffCsv([row]).split('\n').map((l) => l.split(','));
  assert.equal(line[head.indexOf('Length')], '40');
  assert.equal(line[head.indexOf('Scale')], 'includes 1 with unclear scale (?)');
  const [clean] = runTakeoff([run('r3', 0, false)]);
  assert.equal(runTakeoffCsv([clean]).split('\n')[0].split(',').includes('Scale'), false);
});

test('batch summary (CSV, XLSX, PDF): Value numeric, Scale column, totals with a note', () => {
  const read = { annotations: [crossing, plain], columns: {} };
  const rows = fileSummaryRows(read, { file: 'A.pdf' });
  assert.deepEqual(rows.map((r) => [r.measurement, r.value, r.unit, r.scale]),
    [['1270 mm', 1270, 'mm', 'ambiguous'], ['500 mm', 500, 'mm', '']]);
  const summary = combineSummaries([{ file: { name: 'A.pdf', path: 'A.pdf' }, rows }], { log: [{ name: 'A.pdf', path: 'A.pdf', ok: true }] });
  const table = summaryTable(summary);
  assert.deepEqual(table.header.slice(-4), ['Measurement', 'Value', 'Unit', 'Scale']);
  assert.equal(table.header[table.valueIndex], 'Value');
  assert.deepEqual(table.rows.map((r) => [typeof r[table.valueIndex], r.at(-1)]), [['number', 'ambiguous'], ['number', '']]);
  const totals = totalsOf(summary.rows);
  assert.equal(totals.unclearScale, 1);
  assert.equal(totalsText(totals), '1770 mm; includes 1 with unclear scale (?)');
  assert.equal(totalsTable(summary).rows.at(-1)[2], '1770 mm; includes 1 with unclear scale (?)');
});
