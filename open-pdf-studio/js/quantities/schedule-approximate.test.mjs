// An area whose rings had to be summed (the outline is over the work
// budget, or the polygon boolean failed) is marked "≈ " on the sheet. The
// quantity schedule carries the same mark on its row and on every total the
// row is in, and says what the mark means. The numbers are not touched.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { APPROXIMATE_MARK, areaState } from '../annotations/area-rule.js';
import { outlineKey, vlakRegion } from '../annotations/vlak-ringen.js';
import { COMMIT_WORK_BUDGET } from '../annotations/area-region.js';
import { areaApproximate } from './categories.js';
import { buildSchedule } from './engine.js';
import { scheduleResultToCsv } from './schedule-csv.js';
import { approximateNote, fmtTotal, formatCell, scheduleResultToTable } from './schedule-templates.js';

// An outline over the work budget: 1000 random vertices cross each other
// far more than 20,000 times (area-region.test.mjs uses the same one).
function scribble() {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const points = [];
  for (let k = 0; k < 1000; k++) points.push({ x: rnd() * 3000, y: rnd() * 3000 });
  return points;
}
const square = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

const heavy = { id: 'heavy', type: 'measureArea', page: 1, points: scribble(), measureValue: 12.5, measureUnit: 'm²', label: 'Heavy' };
const exact = { id: 'exact', type: 'measureArea', page: 1, points: square(0, 0, 100), measureValue: 4, measureUnit: 'm²', label: 'Exact' };
const other = { id: 'other', type: 'measureArea', page: 2, points: square(0, 0, 50), measureValue: 1, measureUnit: 'm²', label: 'Other' };
const cfg = { categories: ['area'], fields: ['label', 'area', 'realArea', 'count'], sort: [{ field: 'page', dir: 'asc', group: true }] };

test('the constructed outline is the fallback case: over the budget, rings summed', () => {
  assert.equal(COMMIT_WORK_BUDGET, 20000);
  const region = vlakRegion(heavy.points, undefined);
  assert.equal(region.exact, false);
  assert.equal(region.overBudget, true);
  assert.equal(areaState(heavy), 'approximate');
  assert.equal(areaState(exact), null);
  assert.equal(areaApproximate(heavy), true);
  assert.equal(areaApproximate(exact), false);
});

test('the row, its subtotal and the grand total carry the mark; the numbers are the same', () => {
  const r = buildSchedule([heavy, exact, other], cfg);
  const [page1, page2] = r.groups;
  const heavyRow = page1.rows.find((row) => row.el === heavy);
  const exactRow = page1.rows.find((row) => row.el === exact);
  assert.deepEqual(heavyRow.approximate, { area: true, realArea: true });
  assert.equal(exactRow.approximate, undefined);
  assert.deepEqual(page1.approximate, { area: true, realArea: true });
  assert.equal(page2.approximate, undefined);
  assert.deepEqual(r.grandApproximate, { area: true, realArea: true });
  assert.equal(r.approximateCount, 1);
  // Values: exactly what the markups hold, summed as before.
  assert.equal(heavyRow.vals.area, 12.5);
  assert.equal(page1.subtotals.area, 16.5);
  assert.equal(r.grandTotals.area, 17.5);

  const area = r.columns.find((c) => c.key === 'area');
  const count = r.columns.find((c) => c.key === 'count');
  assert.equal(formatCell(heavyRow.vals.area, area, heavyRow), `${APPROXIMATE_MARK}12.50`);
  assert.equal(formatCell(exactRow.vals.area, area, exactRow), '4.00');
  assert.equal(formatCell(heavyRow.vals.count, count, heavyRow), '1', 'only the area is approximate');
  assert.equal(fmtTotal(page1.subtotals.area, area, page1.approximate), `${APPROXIMATE_MARK}16.50 m²`);
  assert.equal(fmtTotal(page2.subtotals.area, area, page2.approximate), '1.00 m²');
  assert.equal(fmtTotal(r.grandTotals.area, area, r.grandApproximate), `${APPROXIMATE_MARK}17.50 m²`);
  assert.equal(fmtTotal(r.grandTotals.count, count, r.grandApproximate), '3');
});

test('the schedule says what the mark means, in words that are true of this case', () => {
  const r = buildSchedule([heavy, exact], cfg);
  const note = approximateNote(r);
  assert.match(note, /^≈ Not measured exactly/u);
  assert.match(note, /rings were summed/u);
  assert.match(note, /overlapping parts may count twice/u);
  // Overlaps are united in every build; only this fallback sums rings. The
  // sentence must not blame a missing library.
  assert.doesNotMatch(note, /library|not in this build/iu);
  for (const lang of ['en', 'nl']) {
    const text = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/properties.json`, import.meta.url), 'utf8')).quantities.approximateNote;
    assert.ok(text.startsWith(APPROXIMATE_MARK), lang);
  }
  assert.equal(JSON.parse(readFileSync(new URL('../i18n/locales/en/properties.json', import.meta.url), 'utf8')).quantities.approximateNote, note);
});

test('CSV: every number stays a number; the mark is in a column of its own beside the value', () => {
  const r = buildSchedule([heavy, exact, other], cfg);
  const lines = scheduleResultToCsv(r).split('\n');
  // A column "<name>: approximate" right after each column that has an approximate value; none after Count.
  assert.equal(lines[0], 'Label,Area (m²),Area: approximate,Actual area (m²),Actual area: approximate,Count');
  const cells = (l) => l.split(',');
  const heavyLine = cells(lines.find((l) => l.startsWith('Heavy,')));
  assert.deepEqual(heavyLine.slice(0, 6), ['Heavy', '12.50', '≈ approximate', '12.50', '≈ approximate', '1']);
  assert.deepEqual(cells(lines.find((l) => l.startsWith('Exact,'))).slice(0, 6), ['Exact', '4.00', '', '4.00', '', '1']);
  // No value cell carries the mark: the mark is only in its own column, and the sentence under the table.
  const body = lines.slice(1, -1);
  for (const l of body) for (const [i, c] of cells(l).entries()) if (i !== 2 && i !== 4) assert.doesNotMatch(c, /≈/u, l);
  for (const l of body.filter((x) => /^(Heavy|Exact|Other),/.test(x))) {
    for (const i of [1, 3, 5]) assert.ok(Number.isFinite(Number(cells(l)[i])), l);
  }
  // Totals: the figure as it was, the mark beside it for a total that includes the approximate area.
  const subtotals = lines.filter((l) => l.startsWith('Subtotal,')).map(cells);
  assert.deepEqual(subtotals[0].slice(0, 6), ['Subtotal', '16.50 m²', '≈ approximate', '16.50 m²', '≈ approximate', '2']);
  assert.deepEqual(subtotals[1].slice(0, 6), ['Subtotal', '1.00 m²', '', '1.00 m²', '', '1']);
  assert.deepEqual(cells(lines.find((l) => l.startsWith('Grand total,'))).slice(0, 6), ['Grand total', '17.50 m²', '≈ approximate', '17.50 m²', '≈ approximate', '3']);
  assert.match(lines.at(-1), /^"?≈ Not measured exactly/u);
  // The same figures as a schedule without the mark: only the new columns differ.
  const plain = scheduleResultToCsv(buildSchedule([{ ...heavy, points: square(0, 0, 80) }, exact, other], cfg)).split('\n');
  const drop = (l) => cells(l).filter((_, i) => i !== 2 && i !== 4).join(',');
  assert.deepEqual(lines.slice(1, -1).filter((l) => !/^Page|^\d/.test(l)).map(drop).filter((l) => l.split(',').length > 1),
    plain.slice(1).filter((l) => l.split(',').length > 1));
});

test('Dutch: the column and its word come from the Dutch bundle', () => {
  for (const [lang, header, word] of [['en', 'approximate', '≈ approximate'], ['nl', 'benaderd', '≈ benaderd']]) {
    const q = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/properties.json`, import.meta.url), 'utf8')).quantities;
    assert.equal(q.approximateColumn, header, lang);
    assert.equal(q.approximateCell, word, lang);
  }
});

test('the table placed on the page and the panels carry the mark in the cell', () => {
  const r = buildSchedule([heavy, exact, other], cfg);
  const table = scheduleResultToTable(r, 'Quantities');
  assert.ok(table.rows.some((row) => row.cells.includes('≈ 12.50')));
  assert.ok(table.rows.find((row) => row.grand).cells.includes('≈ 17.50 m²'));
});

test('a schedule with only exact areas is what it was', () => {
  const r = buildSchedule([exact, other], cfg);
  assert.deepEqual(Object.keys(r), ['columns', 'groups', 'grandTotals', 'count', 'itemize']);
  for (const g of r.groups) {
    assert.deepEqual(Object.keys(g), ['key', 'rows', 'subtotals']);
    for (const row of g.rows) assert.deepEqual(Object.keys(row), ['el', 'vals', 'units']);
  }
  assert.equal(approximateNote(r), '');
  const csv = scheduleResultToCsv(r);
  assert.doesNotMatch(csv, /≈/u);
  assert.equal(csv.split('\n').at(-1).startsWith('Grand total'), true);
});

test('a drawn shape is marked the same way, and not when the desktop engine measured it', () => {
  const shape = { id: 's', type: 'filledArea', page: 1, points: scribble(), __pxPerUnit: 1, __unit: 'mm' };
  assert.equal(areaApproximate(shape), true);
  const r = buildSchedule([shape], { categories: ['area'], fields: ['area'] });
  assert.deepEqual(r.groups[0].rows[0].approximate, { area: true, realArea: true });
  assert.deepEqual(r.grandApproximate, { area: true }, 'only the columns shown');
  assert.equal(r.groups[0].rows[0].vals.area, vlakRegion(shape.points, undefined).area / 1e6);
  // The engine's net area replaces the ring sum: exact, no mark. It is the
  // total of the outline it was measured over (vlak-ringen.js engineTotal).
  const tied = (points) => ({ points, enginePixels: 1234, engineOutline: outlineKey(points, undefined) });
  const measured = { ...shape, ...tied(scribble()) };
  assert.equal(areaApproximate(measured), false);
  assert.equal(areaApproximate({ ...heavy, ...tied(scribble()) }), false);
  // A total with no outline, or another outline's, is not this shape's.
  assert.equal(areaApproximate({ ...shape, points: scribble(), enginePixels: 1234 }), true);
  assert.equal(areaApproximate({ ...shape, ...tied(scribble()), points: scribble().map((p) => ({ x: p.x + 1, y: p.y })) }), true);
  // A rectangle and a circle have exact formulas.
  assert.equal(areaApproximate({ type: 'box', x: 0, y: 0, width: 10, height: 10 }), false);
  assert.equal(areaApproximate({ type: 'circle', x: 0, y: 0, width: 10, height: 10 }), false);
  // A filter that removes the approximate row removes the mark from the totals.
  const filtered = buildSchedule([heavy, exact], { ...cfg, filters: [{ field: 'label', op: '=', value: 'Exact' }] });
  assert.equal(filtered.grandApproximate, undefined);
});
