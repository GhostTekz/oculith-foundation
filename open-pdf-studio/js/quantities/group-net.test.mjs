// Schedule totals of area takeoffs that overlap (group-net.js): every build
// gives the sum of the rows, and the schedule names the rows of one group
// that overlap and the area they share. No total changes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { clearGroupNetCache, refineScheduleGroupNet, scheduleWithGroupNet, scheduleOverlaps } = await import('./group-net.js');
const { buildSchedule } = await import('./engine.js');
const { overlapNote } = await import('./schedule-templates.js');
const { scheduleResultToCsv } = await import('./schedule-csv.js');

const square = (x, y, size) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];
const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

const cfg = { categories: ['area'], fields: ['label', 'area'], itemize: true };
const byLabel = { ...cfg, sort: [{ field: 'label', group: true }] };
const shape = (label, points, extra = {}) => ({ type: 'filledArea', page: 1, label, points, __pxPerUnit: 1, __unit: 'pt', ...extra });

test('two overlapping takeoffs: the totals are the sum of the rows, the engine is not asked, the overlap is named', async () => {
  clearGroupNetCache();
  const left = shape('Carpet', square(0, 0, 10));
  const right = shape('Carpet', square(5, 0, 10));
  let asked = 0;
  const scheduled = await refineScheduleGroupNet([left, right], cfg, () => { asked += 1; return 150; });
  assert.equal(asked, 0, 'no build unites them');
  assert.equal(scheduled.grandTotals.area, 200, '100 + 100');
  assert.equal(scheduled.groups[0].subtotals.area, 200);
  assert.deepEqual(scheduled.groups[0].rows.map((row) => row.vals.area), [100, 100]);
  assert.equal(scheduled.overlaps.length, 1);
  const [o] = scheduled.overlaps;
  assert.deepEqual(o.rows, [1, 2]);
  assert.equal(o.label, 'Carpet');
  assert.equal(o.page, 1);
  assert.ok(Math.abs(o.area - 50) <= 1e-9, `shared ${o.area}`);
  assert.equal(o.unit, 'pt²');
  const note = overlapNote(scheduled);
  assert.match(note, /rows 1 and 2 \(“Carpet”\) share 50\.00 pt² on page 1/);
  assert.match(note, /Totals are the sum of the rows/);
  assert.ok(scheduleResultToCsv(scheduled).includes('share 50.00 pt²'), 'the CSV says it too');
});

test('a schedule with no overlap is exactly the schedule it was', () => {
  clearGroupNetCache();
  const elements = [
    shape('Room', square(0, 0, 10)),
    // Sharing an edge: no area in common.
    shape('Room', square(10, 0, 10)),
    // Its box meets the first one's, its outline does not.
    shape('Room', [{ x: 11, y: 11 }, { x: 30, y: 11 }, { x: 30, y: 30 }]),
    // Overlapping, but another kind of takeoff: a finish in its room.
    shape('Floor finish', square(2, 2, 6)),
    { type: 'circle', page: 1, x: 0, y: 0, width: 10, height: 10, __pxPerUnit: 1, __unit: 'pt' },
  ];
  const scheduled = scheduleWithGroupNet(elements, cfg);
  assert.equal(scheduled.overlaps, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(scheduled)), JSON.parse(JSON.stringify(buildSchedule(elements, cfg))));
  assert.equal(overlapNote(scheduled), '');
});

test('only takeoffs of one label, one group, one page and one scale are compared', () => {
  clearGroupNetCache();
  const finish = shape('Floor finish', square(0, 0, 10));
  const room = shape('Room', square(0, 0, 10));
  const otherPage = shape('Room', square(5, 0, 10), { page: 2 });
  const otherScale = shape('Room', square(5, 0, 10), { __pxPerUnit: 2 });
  const grouped = scheduleWithGroupNet([finish, room, otherPage, otherScale], byLabel);
  assert.equal(grouped.overlaps, undefined, JSON.stringify(grouped.overlaps));
  assert.equal(grouped.grandTotals.area, 100 + 100 + 100 + 100 / 4);
  // Two rooms on one page are, grouped or not; the row numbers run through the groups.
  const twin = shape('Room', square(2, 0, 10));
  const same = scheduleWithGroupNet([finish, room, twin], byLabel);
  assert.equal(same.overlaps.length, 1);
  assert.equal(same.overlaps[0].group, 'Room');
  assert.deepEqual(same.overlaps[0].rows, [2, 3]);
  assert.ok(Math.abs(same.overlaps[0].area - 80) <= 1e-9);
  assert.equal(same.grandTotals.area, 300);
  const flat = scheduleWithGroupNet([finish, room, twin], cfg);
  assert.equal(flat.overlaps.length, 1);
  assert.equal(flat.grandTotals.area, 300);
});

test('a live drag compares no new outline; the release does', () => {
  clearGroupNetCache();
  const pair = [shape('Room', square(0, 0, 10)), shape('Room', square(5, 0, 10))];
  state.isDragging = true;
  try {
    const live = scheduleWithGroupNet(pair, cfg);
    assert.equal(live.overlaps, undefined);
    assert.equal(live.grandTotals.area, 200);
  } finally {
    state.isDragging = false;
  }
  assert.equal(scheduleWithGroupNet(pair, cfg).overlaps.length, 1);
  // Measured once, it is still named while something else is dragged.
  state.isDragging = true;
  try {
    assert.equal(scheduleWithGroupNet(pair, cfg).overlaps.length, 1);
  } finally {
    state.isDragging = false;
  }
});

test('overlap no larger than rounding, or than the note shows, is not named', () => {
  clearGroupNetCache();
  // A seam drawn a hundred-millionth of a point into its neighbour.
  const scheduled = scheduleWithGroupNet([shape('Room', square(0, 0, 10)), shape('Room', square(10 - 1e-8, 0, 10))], cfg);
  assert.equal(scheduled.overlaps, undefined, JSON.stringify(scheduled.overlaps));
  // A seam a thousandth of a point wide: 0.01 pt² shows as 0.01, 0.0049 pt² as 0.00.
  assert.equal(scheduleWithGroupNet([shape('Room', square(0, 0, 10)), shape('Room', square(10 - 0.00049, 0, 10))], cfg).overlaps, undefined);
  const seam = scheduleWithGroupNet([shape('Room', square(0, 0, 10)), shape('Room', square(10 - 0.001, 0, 10))], cfg);
  assert.equal(seam.overlaps.length, 1);
  assert.match(overlapNote(seam), /share 0\.01 pt²/);
});

test('area measurements: the shared area in the unit of the column, the totals their stored values', () => {
  clearGroupNetCache();
  state.documents = [{ id: 'group-net', currentPage: 1, annotations: [], measureScale: { pixelsPerUnit: 18, unit: 'ft' } }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  const FT = 18;
  const area = (label, x) => ({ type: 'measureArea', page: 1, measureName: label, points: rect(x * FT, 0, 10 * FT, 10 * FT), measureValue: 100, measureUnit: 'ft²' });
  // Two 10 x 10 ft rooms sharing a 5 x 10 ft strip.
  const scheduled = scheduleWithGroupNet([area('Slab', 0), area('Slab', 5)], cfg);
  assert.equal(scheduled.grandTotals.area, 200);
  assert.equal(scheduled.overlaps.length, 1);
  assert.ok(Math.abs(scheduled.overlaps[0].area - 50) <= 1e-9, `${scheduled.overlaps[0].area}`);
  assert.equal(scheduled.overlaps[0].unit, 'ft²');
});

test('an outline too heavy to measure: named as a possible overlap, with no area', () => {
  clearGroupNetCache();
  // A star drawn in one stroke through 20,001 points: more vertices than the budget.
  const n = 20001;
  const star = Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * ((i * ((n - 1) / 2)) % n)) / n;
    return { x: 50 + 40 * Math.cos(a), y: 50 + 40 * Math.sin(a) };
  });
  const scheduled = scheduleWithGroupNet([shape('Room', star), shape('Room', square(40, 40, 20))], cfg);
  assert.equal(scheduled.overlaps.length, 1);
  assert.equal(scheduled.overlaps[0].area, null);
  assert.equal(scheduled.overlaps[0].approximate, true);
  assert.match(overlapNote(scheduled), /may overlap on page 1/);
});

test('an external-file measurement and a circle stay out of the comparison', () => {
  clearGroupNetCache();
  const ext = { ...shape('Ext', square(0, 0, 10)), type: 'measureArea', measureValue: 100, measureUnit: 'pt²', extMeasure: { r: 1 } };
  const circle = { type: 'circle', page: 1, label: 'C', x: 0, y: 0, width: 10, height: 10, __pxPerUnit: 1, __unit: 'pt' };
  assert.deepEqual(scheduleOverlaps(buildSchedule([ext, circle, shape('Room', square(2, 2, 5))], cfg)), []);
});
