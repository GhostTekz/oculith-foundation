// The tablet Markups list decisions (tablet-markups-model.js): docking by
// window width, snap sizes, densities, columns by priority without sideways
// scrolling, rows, chips, search, grouping and sorting.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dockMode, snapSize, nextSnap, snapForSize, SNAPS, DENSITIES, DEFAULT_DENSITY, stepDensity, densityOf,
  fitColumns, markupRows, filterRows, groupBySheet, chipOptions, middleEllipsis, markupValue, rowSpeech,
} from './tablet-markups-model.js';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { flashFrame, FLASH_MS, STILL_MS } = await import('../../annotations/markup-flash.js');

test('docking follows the window width, not the orientation', () => {
  assert.equal(dockMode(1280), 'side');
  assert.equal(dockMode(840), 'side');
  assert.equal(dockMode(839), 'bottom');
  assert.equal(dockMode(600), 'bottom');
  assert.equal(dockMode(599), 'sheet');
});

test('snaps: hidden, 30 % with a 320 dp floor for a side pane, 50 %; a tap steps, a drag ends on the nearest', () => {
  assert.deepEqual(SNAPS, [0, 0.3, 0.5]);
  assert.equal(snapSize(0.3, 1280, 'side'), 384);
  assert.equal(snapSize(0.3, 900, 'side'), 320, 'the floor');
  assert.equal(snapSize(0.5, 1280, 'side'), 640);
  assert.equal(snapSize(0, 1280, 'side'), 0);
  assert.equal(snapSize(0.3, 800, 'bottom'), 240);
  assert.equal(nextSnap(0.3), 0.5);
  assert.equal(nextSnap(0.5), 0);
  assert.equal(nextSnap(0), 0.3);
  assert.equal(snapForSize(600, 1280, 'side'), 0.5);
  assert.equal(snapForSize(400, 1280, 'side'), 0.3);
  assert.equal(snapForSize(60, 1280, 'side'), 0);
});

test('densities: 72 / 56 (default) / 44 / 32 dp, nothing below 32; glove mode keeps 72', () => {
  assert.deepEqual(DENSITIES.map((d) => d.row), [72, 56, 44, 32]);
  assert.equal(densityOf(DEFAULT_DENSITY).row, 56);
  assert.equal(stepDensity(1, 1), 2);
  assert.equal(stepDensity(3, 1), 3, 'no step below dense');
  assert.equal(stepDensity(0, -1), 0);
  assert.equal(stepDensity(2, 1, true), 0);
  assert.equal(densityOf(3, true).row, 72);
  assert.ok(DENSITIES.every((d) => d.font >= 14), 'text never below 14 px');
});

test('columns fit by priority; the sheet column goes while grouped by sheet; dense keeps the essentials', () => {
  assert.deepEqual(fitColumns(320).shown, ['value'], 'at the 320 dp floor: label and value');
  assert.deepEqual(fitColumns(640).shown, ['value', 'author', 'date', 'status']);
  assert.deepEqual(fitColumns(640).hidden, []);
  assert.deepEqual(fitColumns(1000, { groupedBySheet: false }).shown, ['value', 'author', 'date', 'status', 'sheet']);
  assert.deepEqual(fitColumns(1000, { dense: true, groupedBySheet: false }).shown, ['value', 'sheet']);
  assert.deepEqual(fitColumns(640, { chosen: ['date'] }).shown, ['date'], 'the column chooser');
  assert.deepEqual(fitColumns(380).hidden, ['author', 'date', 'status'], 'what does not fit goes to the row detail');
});

const anns = [
  { id: 'a', type: 'rectangle', page: 2, subject: 'Relocate panel', author: 'Ann', modifiedAt: '2026-12-01T10:00:00Z', color: '#ff0000' },
  { id: 'b', type: 'measureDistance', page: 1, measureText: "12' 6\"", author: 'Bob', color: '#00f' },
  { id: 'c', type: 'comment', page: 1, issue: { look: 'photo', status: 'open' }, capturePhotos: [{}, {}], color: '#1d4ed8' },
  { id: 'd', type: 'count', page: 3, points: [{}, {}, {}], color: '#0a0' },
  { id: 'r', type: 'reply', parentId: 'a', page: 2 },
];
const rows = markupRows(anns, { labelOf: (a) => a.type, sheetOf: (p) => `E-${200 + p}`, statusOf: (a) => a.issue?.status || '' });

test('rows: label, sheet, value, photos; replies are not rows', () => {
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.type), ['rectangle', 'measureDistance', 'photoPin', 'count']);
  assert.equal(rows[0].label, 'Relocate panel');
  assert.equal(rows[0].sheet, 'E-202');
  assert.equal(rows[1].value, "12' 6\"");
  assert.equal(rows[2].photos, 2);
  assert.equal(rows[3].value, '3');
  assert.equal(markupValue({ type: 'measureArea', measureValue: 12.5, measureUnit: 'm²' }), '12.5 m²');
  assert.equal(rowSpeech(rows[0]), "rectangle, Relocate panel, sheet E-202");
});

test('chips and search filter; groups follow the sheets, collapsible, with counts; sorting', () => {
  assert.deepEqual(filterRows(rows, { hasPhoto: true }).map((r) => r.id), ['c']);
  assert.deepEqual(filterRows(rows, { types: new Set(['count', 'rectangle']) }).map((r) => r.id), ['a', 'd']);
  assert.deepEqual(filterRows(rows, { sheets: new Set([1]) }).map((r) => r.id), ['b', 'c']);
  assert.deepEqual(filterRows(rows, { statuses: new Set(['open']) }).map((r) => r.id), ['c']);
  assert.deepEqual(filterRows(rows, { query: 'relocate' }).map((r) => r.id), ['a']);
  assert.deepEqual(filterRows(rows, { query: 'e-203' }).map((r) => r.id), ['d'], 'search finds the sheet');
  const groups = groupBySheet(rows);
  assert.deepEqual(groups.map((g) => [g.page, g.sheet, g.count]), [[1, 'E-201', 2], [2, 'E-202', 1], [3, 'E-203', 1]]);
  // Sheet E-201 holds 'measureDistance' (b) and 'comment' (c): by label c comes first.
  assert.deepEqual(groupBySheet(rows, { sort: 'label' })[0].rows.map((r) => r.id), ['c', 'b']);
  assert.deepEqual(groupBySheet(rows, { sort: 'label', descending: true })[0].rows.map((r) => r.id), ['b', 'c']);
  const opts = chipOptions(rows);
  assert.equal(opts.photos, 1);
  assert.deepEqual(opts.sheets.map((s) => s.label), ['E-201', 'E-202', 'E-203']);
  assert.deepEqual(opts.statuses, ['open']);
});

test('a long label keeps its end visible', () => {
  assert.equal(middleEllipsis('short'), 'short');
  const m = middleEllipsis('Level 2 mechanical room riser relocation E-201-A', 20);
  assert.equal(m.length, 20);
  assert.ok(m.endsWith('1-A'));
  assert.ok(m.includes('…'));
});

test('the flash is one pulse in 0.8 s; with reduced motion a still outline for 2 s', () => {
  assert.equal(flashFrame(-1), null);
  assert.ok(flashFrame(FLASH_MS / 2).alpha > 0.99);
  assert.equal(flashFrame(FLASH_MS), null);
  assert.deepEqual(flashFrame(100, true), { alpha: 1, grow: 0 });
  assert.equal(flashFrame(STILL_MS, true), null);
});

test('larger interface text widens the columns, so fewer fit', async () => {
  const { fitColumns: fit } = await import('./tablet-markups-model.js');
  const at100 = fit(560, { groupedBySheet: true });
  const at150 = fit(560, { groupedBySheet: true, textScale: 1.5 });
  assert.ok(at150.shown.length < at100.shown.length, `${at100.shown} vs ${at150.shown}`);
  assert.deepEqual(fit(560, { groupedBySheet: true, textScale: 1 }), at100);
  assert.equal(at150.shown[0], 'value', 'the value stays first to fit');
});

test('under the drawing the smallest snap still shows three rows', async () => {
  const { bottomSizeWithRows, snapSize, BOTTOM_MIN_ROWS } = await import('./tablet-markups-model.js');
  assert.equal(BOTTOM_MIN_ROWS, 3);
  const base = snapSize(0.3, 1280, 'bottom'); // 384 px in portrait
  // Header, search, chips and a group heading take 250 px; rows 56 px: 3 rows need 418.
  assert.equal(bottomSizeWithRows(base, 1280, 250, 56), 418);
  // At 150 % text the rows grow to 84 px: 502.
  assert.equal(bottomSizeWithRows(base, 1280, 250, 84), 502);
  // Large enough already: unchanged.
  assert.equal(bottomSizeWithRows(640, 1280, 250, 56), 640);
  // Never more than 85 % of the window side.
  assert.equal(bottomSizeWithRows(base, 600, 450, 84), 510);
  assert.equal(bottomSizeWithRows(0, 1280, 250, 56), 0, 'hidden stays hidden');
});
