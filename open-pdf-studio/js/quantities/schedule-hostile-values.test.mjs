// Quantities from awkward input: curved lines, markups without a length, and
// labels from an outside drawing that a spreadsheet would run as a formula.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSchedule } from './engine.js';
import { scaleAnchor } from './categories.js';
import { scheduleResultToCsv } from './schedule-csv.js';
import { runTakeoffCsv } from './run-schedule.js';
import { csvCell } from '../core/csv-cell.js';

const arc = (startAngle, endAngle, extra = {}) => ({ type: 'arc', page: 1, centerX: 300, centerY: 300, radius: 90, startAngle, endAngle, __pxPerUnit: 9, __unit: 'ft', ...extra });
const lengthOf = (...els) => buildSchedule(els, { categories: ['line-based'], fields: ['length'] }).grandTotals.length;

test('an arc is as long as it is drawn, whichever way its angles are written', () => {
  const quarter = (10 * Math.PI) / 2;
  assert.ok(Math.abs(lengthOf(arc(0, Math.PI / 2)) - quarter) < 1e-9);
  assert.ok(Math.abs(lengthOf(arc(1.75 * Math.PI, 0.25 * Math.PI)) - quarter) < 1e-9, 'through angle zero');
  assert.ok(Math.abs(lengthOf(arc(-Math.PI / 2, 0)) - quarter) < 1e-9);
  assert.ok(Math.abs(lengthOf(arc(Math.PI / 2, 0)) - 3 * quarter) < 1e-9, 'the long way round');
  assert.ok(Math.abs(lengthOf(arc(0, 2 * Math.PI)) - 4 * quarter) < 1e-9);
});

test('a spline is as long as the curve drawn through its points, not as its chords', () => {
  const controlPoints = [{ x: 0, y: 0 }, { x: 90, y: 90 }, { x: 180, y: 0 }, { x: 270, y: 90 }];
  // The curve as the screen and the saved file draw it: uniform Catmull-Rom, its ends mirrored.
  const [a, b, c, d] = controlPoints;
  const mirror = (p, q) => ({ x: 2 * p.x - q.x, y: 2 * p.y - q.y });
  const ctrl = [mirror(a, b), a, b, c, d, mirror(d, c)];
  const at = (i, t, k) => 0.5 * (2 * ctrl[i][k] + (ctrl[i + 1][k] - ctrl[i - 1][k]) * t
    + (2 * ctrl[i - 1][k] - 5 * ctrl[i][k] + 4 * ctrl[i + 1][k] - ctrl[i + 2][k]) * t ** 2
    + (3 * ctrl[i][k] - ctrl[i - 1][k] - 3 * ctrl[i + 1][k] + ctrl[i + 2][k]) * t ** 3);
  let curve = 0;
  for (let i = 1; i <= 3; i++) for (let j = 0; j < 16; j++) curve += Math.hypot(at(i, (j + 1) / 16, 'x') - at(i, j / 16, 'x'), at(i, (j + 1) / 16, 'y') - at(i, j / 16, 'y')) / 9;
  const length = lengthOf({ type: 'spline', page: 1, controlPoints, __pxPerUnit: 9, __unit: 'ft' });
  assert.ok(Math.abs(length - curve) < 1e-6, `${length} against ${curve}`);
  assert.ok(length > (3 * Math.hypot(90, 90)) / 9);
});

test('curves count in the total beside straight lines; one without geometry stays blank', () => {
  const line = { type: 'line', page: 1, startX: 0, startY: 0, endX: 90, endY: 0, __pxPerUnit: 9, __unit: 'ft' };
  assert.ok(Math.abs(lengthOf(line, arc(0, Math.PI)) - (10 + 10 * Math.PI)) < 1e-9);
  assert.equal(lengthOf({ type: 'arc', page: 1, __pxPerUnit: 9, __unit: 'ft' }), null);
});

test('the scale of a curve is looked up on the curve, not at the page corner', () => {
  const mid = scaleAnchor(arc(0, Math.PI));
  assert.ok(Math.abs(mid.x - 300) < 1e-9 && Math.abs(mid.y - 390) < 1e-9);
  assert.deepEqual(scaleAnchor({ type: 'spline', controlPoints: [{ x: 10, y: 20 }, { x: 20, y: 40 }, { x: 30, y: 60 }] }), { x: 20, y: 40 });
  assert.deepEqual(scaleAnchor({ type: 'line', startX: 0, startY: 0, endX: 10, endY: 20 }), { x: 5, y: 10 });
  assert.deepEqual(scaleAnchor({ type: 'draw', path: [{ x: 0, y: 0 }, { x: 8, y: 4 }] }), { x: 4, y: 2 });
});

test('a filter on a length leaves out a markup that has none, and reads a thousands comma', () => {
  const at = (value) => ({ type: 'measureDistance', page: 1, measureValue: value, measureUnit: 'ft' });
  const els = [at(5), at(500), at(2000), { type: 'measureAngle', page: 1, measureValue: 90 }];
  const count = (op, value) => buildSchedule(els, { categories: ['line-based'], fields: ['length'], filters: [{ field: 'length', op, value }] }).count;
  assert.equal(count('<', '10'), 1);
  assert.equal(count('<=', '500'), 2);
  assert.equal(count('>=', '0'), 3);
  assert.equal(count('>', '1,250'), 1);
  assert.equal(count('<', '1,250'), 2);
  assert.equal(count('>', '4.5'), 3);
});

test('a label from the drawing never opens as a formula in a schedule or run CSV', () => {
  const evil = '=HYPERLINK("http://example.invalid","x")';
  const cells = scheduleResultToCsv(buildSchedule([{ type: 'line', page: 1, label: evil, startX: 0, startY: 0, endX: 1, endY: 0 }],
    { categories: ['line-based'], fields: ['label', 'length'], sort: [{ field: 'label', group: true }] }));
  assert.doesNotMatch(cells, /(^|,|\n)"?=/u);
  assert.match(cells, /"'=HYPERLINK\(""http/u);
  assert.equal(csvCell('+1 (cmd)'), "'+1 (cmd)");
  assert.equal(csvCell('\t@SUM(A1)'), "'\t@SUM(A1)");
  assert.equal(csvCell('a\rb'), '"a\rb"');
  assert.deepEqual([csvCell(-12.5), csvCell('-12.50'), csvCell('4" box'), csvCell(null)], ['-12.5', '-12.50', '"4"" box"', '']);
  assert.equal(typeof runTakeoffCsv([]), 'string');
});

test('the link list export writes a link address as text', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../ui/panels/links.js', import.meta.url), 'utf8');
  assert.match(source, /rows\.map\(row => row\.map\(csvCell\)\.join\(','\)\)/);
});
