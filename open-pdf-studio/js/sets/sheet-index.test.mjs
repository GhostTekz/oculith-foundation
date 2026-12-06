// The tablet sheet index (sets/sheet-index.js): discipline groups read from
// the sheet numbers, the search, the windowed list and the recents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

// The search is Go to Sheet's (solid/commands/go-to-sheet.js), which loads app modules.
register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const {
  DISCIPLINE_LETTERS, disciplineOf, indexRows, isNamed, groupSheets, OTHER_GROUP, filterSheets, rowMetrics, layoutItems, layoutRows,
  windowOf, leadingHeader, scrollTopFor, addRecent, currentRecents, parseRecents, recentName, RECENTS_KEPT, RECENTS_SHOWN,
} = await import('./sheet-index.js');
const { makeSheetNamer } = await import('./sheet-name.js');

const rowsOf = (numbers, titles = []) => indexRows(numbers.length, (p) => ({ number: numbers[p - 1], title: titles[p - 1] || '' }));
const numbers = (list) => list.map((r) => r.number || `p${r.page}`);

test('the discipline is the first letter of a sheet number that starts as one does', () => {
  assert.deepEqual(disciplineOf('E-201'), { letter: 'E', known: true });
  assert.deepEqual(disciplineOf('e201'), { letter: 'E', known: true });
  assert.deepEqual(disciplineOf('A1.01'), { letter: 'A', known: true });
  assert.deepEqual(disciplineOf('M 001'), { letter: 'M', known: true });
  assert.deepEqual(disciplineOf('EP-101'), { letter: 'E', known: true }, 'a second letter refines the discipline, it does not change it');
  assert.deepEqual(disciplineOf('FA-101'), { letter: 'F', known: true });
  assert.deepEqual(disciplineOf(' S-301A LEVEL 3 FRAMING'), { letter: 'S', known: true });
  assert.deepEqual(disciplineOf('K-100'), { letter: 'K', known: false }, 'a letter the standard does not name');
  for (const not of ['101', '37', 'COVER', 'E', '', null, undefined, 'MEP-001', 'Sheet 4', 'iv', '-101']) assert.equal(disciplineOf(not), null, String(not));
  assert.equal(DISCIPLINE_LETTERS.length, 21);
  assert.deepEqual(DISCIPLINE_LETTERS.filter((l) => !/^[A-Z]$/.test(l)), []);
  // Every letter has its name in both languages.
  for (const lang of ['en', 'nl']) {
    const names = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/common.json`, import.meta.url), 'utf8')).sheetIndex.discipline;
    assert.deepEqual(Object.keys(names).sort(), [...DISCIPLINE_LETTERS].sort(), lang);
  }
});

test('rows come from the namer; a page without a number or title is unnamed', () => {
  const namer = makeSheetNamer({ labels: ['E-201', '2', ' A-101 '], filePath: 'set.pdf',
    register: [{ label: 'A-101', title: 'Floor Plan', filePath: 'SET.pdf', page: 3 }] });
  const rows = indexRows(3, namer.parts);
  assert.deepEqual(rows, [{ page: 1, number: 'E-201', title: '' }, { page: 2, number: '', title: '' }, { page: 3, number: 'A-101', title: 'Floor Plan' }]);
  assert.deepEqual(rows.map(isNamed), [true, false, true]);
  assert.deepEqual(indexRows(2), [{ page: 1, number: '', title: '' }, { page: 2, number: '', title: '' }], 'before the names are read');
  assert.deepEqual(indexRows(0), []);
  // The name and its parts agree: one lookup.
  assert.equal(namer(3), 'A-101 Floor Plan');
  assert.equal(namer(2), 'Page 2');
});

test('sheets group by discipline in the order of the set, each group in page order', () => {
  const rows = rowsOf(['G-001', 'A-101', 'A-102', 'E-101', 'A-103', 'EP-201', 'K-1']);
  const { grouped, groups } = groupSheets(rows);
  assert.equal(grouped, true);
  assert.deepEqual(groups.map((g) => [g.key, g.known, g.rows.map((r) => r.page)]),
    [['G', true, [1]], ['A', true, [2, 3, 5]], ['E', true, [4, 6]], ['K', false, [7]]]);
});

test('sheets whose number names no discipline form the last group', () => {
  const rows = rowsOf(['', 'A-101', 'A-102', 'E-101', 'DETAILS', 'E-102']);
  const { grouped, groups } = groupSheets(rows);
  assert.equal(grouped, true);
  assert.deepEqual(groups.map((g) => g.key), ['A', 'E', OTHER_GROUP]);
  assert.deepEqual(groups[2].rows.map((r) => r.page), [1, 5]);
});

test('no groups when the numbers do not follow the convention, or give one group only', () => {
  const flat = (rows) => { const g = groupSheets(rows); return !g.grouped && g.groups.length === 1 && g.groups[0].rows === rows; };
  assert.ok(flat(rowsOf(['', '', '', ''])), 'no names');
  assert.ok(flat(rowsOf(['101', '102', '201', '202'])), 'numbers only');
  assert.ok(flat(rowsOf(['FA-101', 'FA-102', 'FA-103'])), 'one discipline: a list needs no heading');
  assert.ok(flat(rowsOf(['A-101', 'E-101', '', '', ''])), 'fewer than half of the sheets carry a sheet number');
  assert.ok(flat(rowsOf(['A-101', 'E-101', '', ''])), 'exactly half is not more than half');
  assert.equal(groupSheets(rowsOf(['A-101', 'E-101', ''])).grouped, true, 'more than half');
  assert.deepEqual(groupSheets([]), { grouped: false, groups: [] });
});

test('digits are a page number first, then sheet numbers; text matches as Go to Sheet does', () => {
  const list = ['G-001', 'A-101', 'A-137', 'E-201', 'E-202', 'E-370', 'M-101'];
  const rows = rowsOf(list, ['Cover', 'Floor Plan Level 1', 'Reflected Ceiling Plan', 'Lighting Plan Level 2', 'Power Plan Level 2', 'One-Line Diagram', 'HVAC Plan']);
  assert.equal(filterSheets(rows, ''), null, 'nothing typed: no filter');
  assert.equal(filterSheets(rows, '   '), null);
  assert.deepEqual(numbers(filterSheets(rows, '3')).slice(0, 2), ['A-137', 'E-370'], 'page 3 first, then a number starting with 3');
  assert.equal(filterSheets(rows, '3')[0].page, 3);
  assert.deepEqual(numbers(filterSheets(rows, '37')), ['E-370', 'A-137'], 'no page 37 in seven sheets: the sheet numbers');
  assert.deepEqual(numbers(filterSheets(rows, '201')), ['E-201'], 'the digits of a sheet number');
  for (const q of ['e2', 'E 2', 'E-2', 'e-2']) assert.deepEqual(numbers(filterSheets(rows, q)), ['E-201', 'E-202'], q);
  assert.deepEqual(numbers(filterSheets(rows, 'e201')), ['E-201']);
  assert.deepEqual(numbers(filterSheets(rows, 'lighting')), ['E-201']);
  assert.deepEqual(numbers(filterSheets(rows, 'plan level 2')), ['E-201', 'E-202']);
  assert.deepEqual(numbers(filterSheets(rows, 'e-202 power')), ['E-202']);
  assert.deepEqual(filterSheets(rows, 'zzz'), []);
  assert.deepEqual(filterSheets(rows, '99'), [], 'no such page and no such number');
});

test('a page number finds a sheet that has no name', () => {
  const rows = rowsOf(Array.from({ length: 149 }, () => ''));
  assert.deepEqual(filterSheets(rows, '37').map((r) => r.page), [37]);
  assert.deepEqual(filterSheets(rows, '150'), []);
  assert.deepEqual(filterSheets(rows, '0'), []);
  assert.deepEqual(filterSheets(rows, 'e2'), [], 'a sheet number finds nothing until the sheets are named');
});

test('every match is listed, not the first forty', () => {
  const rows = rowsOf(Array.from({ length: 500 }, (_, i) => `E-${1000 + i}`));
  assert.equal(filterSheets(rows, 'e1').length, 500);
});

test('rows are 56 dp and headings 48 dp, 80 dp in glove mode, and grow with the text', () => {
  assert.deepEqual(rowMetrics(), { row: 56, header: 48 });
  assert.deepEqual(rowMetrics({ glove: true }), { row: 80, header: 80 });
  assert.deepEqual(rowMetrics({ textScale: 1.5 }), { row: 84, header: 72 });
  assert.deepEqual(rowMetrics({ textScale: 0.85 }), { row: 56, header: 48 }, 'never under the touch target');
});

test('the list is laid out with headings; a folded group keeps its heading only', () => {
  const { groups } = groupSheets(rowsOf(['A-101', 'A-102', 'E-101', 'E-102', 'E-103']));
  const open = layoutItems(groups, { row: 56, header: 48 });
  assert.deepEqual(open.items.map((it) => [it.type, it.top]), [['header', 0], ['sheet', 48], ['sheet', 104], ['header', 160], ['sheet', 208], ['sheet', 264], ['sheet', 320]]);
  assert.equal(open.height, 376);
  assert.deepEqual([open.items[0].count, open.items[3].count], [2, 3]);
  const folded = layoutItems(groups, { row: 56, header: 48, collapsed: new Set(['A']) });
  assert.deepEqual(folded.items.map((it) => [it.type, it.top, it.type === 'header' ? it.collapsed : it.row.page]),
    [['header', 0, true], ['header', 48, false], ['sheet', 96, 3], ['sheet', 152, 4], ['sheet', 208, 5]]);
  const flat = layoutItems([{ key: '', rows: rowsOf(['', '', '']) }], { grouped: false, row: 56, header: 48 });
  assert.deepEqual(flat.items.map((it) => [it.type, it.top]), [['sheet', 0], ['sheet', 56], ['sheet', 112]]);
  assert.deepEqual(layoutRows(rowsOf(['E-1', 'E-2']), { row: 80 }).items.map((it) => it.top), [0, 80]);
  assert.equal(layoutRows([], { row: 80 }).height, 0);
});

test('only the rows in view exist: 500 sheets cost what a screenful does', () => {
  const rows = rowsOf(Array.from({ length: 500 }, (_, i) => `${'ACEM'[i % 4]}-${100 + i}`));
  const { items, height } = layoutRows(rows, { row: 56 });
  assert.equal(height, 28000);
  const top = windowOf(items, 0, 600);
  assert.deepEqual(top, { start: 0, end: 16 }, '600 px of view and 240 px below it');
  const mid = windowOf(items, 14000, 600);
  assert.equal(items[mid.start].top <= 14000 - 240, true);
  assert.equal(items[mid.end - 1].top >= 14000 + 600 + 240 - 56, true);
  assert.ok(mid.end - mid.start <= 22, `${mid.end - mid.start} rows`);
  const end = windowOf(items, 28000 - 600, 600);
  assert.equal(end.end, 500);
  assert.deepEqual(windowOf([], 0, 600), { start: 0, end: 0 });
  assert.deepEqual(windowOf(items, 99999, 600), { start: 499, end: 500 }, 'past the end: the last row');
});

test('the heading of the group in view, and where to scroll for a sheet', () => {
  const { groups } = groupSheets(rowsOf(['A-101', 'A-102', 'E-101', 'E-102', 'E-103']));
  const { items, height } = layoutItems(groups, { row: 56, header: 48 });
  assert.equal(leadingHeader(items, 0).group.key, 'A');
  assert.equal(leadingHeader(items, 159).group.key, 'A');
  assert.equal(leadingHeader(items, 160).group.key, 'E');
  assert.equal(leadingHeader(items, 300).group.key, 'E');
  assert.equal(leadingHeader([], 0), null);
  // Sheet 4 (top 264) in the middle of a 200 px view, within the list's ends.
  assert.equal(scrollTopFor(items, 4, 200, height), Math.min(height - 200, 264 - (200 - 56) / 2));
  assert.equal(scrollTopFor(items, 1, 200, height), 0);
  assert.equal(scrollTopFor(items, 5, 200, height), height - 200);
  assert.equal(scrollTopFor(items, 9, 200, height), null, 'not in the list (its group is folded, or filtered out)');
  assert.equal(scrollTopFor(items, 4, 2000, height), 0, 'the whole list fits');
});

test('recents: newest first, no sheet twice, a few kept', () => {
  let list = [];
  for (const p of [3, 7, 3, 12]) list = addRecent(list, p, `S-${p}`);
  assert.deepEqual(list, [{ page: 12, name: 'S-12' }, { page: 3, name: 'S-3' }, { page: 7, name: 'S-7' }]);
  for (let p = 20; p < 40; p++) list = addRecent(list, p, '');
  assert.equal(list.length, RECENTS_KEPT);
  assert.equal(list[0].page, 39);
  assert.deepEqual(addRecent(list, 0), list);
  assert.deepEqual(addRecent(null, 'x'), []);
});

test('recents shown: without the sheet on screen, only sheets that still carry their name', () => {
  const rows = rowsOf(['A-101', 'A-102', '', 'E-101'], ['Plan', '', '', 'Power']);
  const list = [{ page: 4, name: 'E-101 Power' }, { page: 2, name: 'A-102' }, { page: 3, name: '' }, { page: 1, name: 'A-100 Plan' }, { page: 9, name: '' }];
  assert.deepEqual(currentRecents(list, rows, 2).map((r) => r.page), [4, 3], 'page 1 was renamed, page 9 is gone, page 2 is on screen');
  assert.deepEqual(currentRecents(list, rows, 7, 1).map((r) => r.page), [4]);
  assert.equal(recentName(rows[0]), 'A-101 Plan');
  assert.equal(recentName(rows[2]), '');
  assert.ok(RECENTS_SHOWN <= RECENTS_KEPT);
  assert.deepEqual(currentRecents(null, rows, 1), []);
});

test('stored recents are read back with care', () => {
  assert.deepEqual(parseRecents([{ page: 3, name: 'E-1' }, { page: 0 }, null, { page: 2.5 }, { page: 4, name: 7 }]), [{ page: 3, name: 'E-1' }, { page: 4, name: '' }]);
  assert.deepEqual(parseRecents('x'), []);
  assert.equal(parseRecents(Array.from({ length: 30 }, (_, i) => ({ page: i + 1 }))).length, RECENTS_KEPT);
});

test('the index reads names through the shared lookup and never a page\'s content', () => {
  const store = readFileSync(new URL('../solid/stores/sheetIndexStore.js', import.meta.url), 'utf8');
  assert.match(store, /import \{ sheetNamerForDocument \} from '\.\.\/\.\.\/sets\/sheet-name\.js';/);
  const pane = readFileSync(new URL('../solid/components/tablet/TabletSheetIndex.jsx', import.meta.url), 'utf8');
  assert.match(pane, /indexRows\(numPages\(\), sheetNamerOf\(doc\(\)\)\?\.parts\)/);
  for (const text of [store, pane, readFileSync(new URL('./sheet-index.js', import.meta.url), 'utf8')]) {
    assert.doesNotMatch(text, /getPage\(|getTextContent|getOperatorList|markDocumentModified|\.modified\s*=/, 'no page is opened and the document is never marked changed');
  }
  const bar = readFileSync(new URL('../solid/components/NavigationBar.jsx', import.meta.url), 'utf8');
  assert.match(bar, /sheetNamerOf\(doc\(\)\)\?\.parts\(page\(\)\)/, 'the chip');
  const markups = readFileSync(new URL('../solid/components/tablet/TabletMarkupsPane.jsx', import.meta.url), 'utf8');
  assert.match(markups, /const parts = sheetNamerOf\(doc\(\)\)\?\.parts\(page\);/, 'the Markups pane\'s sheet headings');
});
