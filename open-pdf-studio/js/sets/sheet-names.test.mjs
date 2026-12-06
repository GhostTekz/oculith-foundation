// The names of the sheets of a drawing (sheet-names.js): where they come
// from, what the review list flags, and how they are kept as bookmarks.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseSheetBookmark, splitBookmarkName, sheetBookmarkGroup, bookmarkCoverageNeeded, namesFromDocument,
  namingPrompt, unnamedCount, reviewFlags, reviewCounts, namesFromRows, bookmarksForNames, SHEETS_FOLDER_TITLE,
  namesSignature, remapPageList, sheetFromFileName, usableLabel, sheetNumberKey, cleanSheetNumber, cleanSheetTitle,
} from './sheet-names.js';

const bm = (id, title, page, parentId = null, sortOrder = 0) => ({ id, title, page, parentId, sortOrder, expanded: true });
const perPage = (titles, parentId = null, from = 1) => titles.map((t, i) => bm(`${parentId || 'top'}_${i}`, t, from + i, parentId, i));

test('a bookmark is a sheet number and a title when its first word is a number', () => {
  const cases = [
    ['E-201 - LIGHTING PLAN', 'E-201', 'LIGHTING PLAN'],
    ['E-201 LIGHTING PLAN', 'E-201', 'LIGHTING PLAN'],
    ['E-201: Lighting Plan', 'E-201', 'Lighting Plan'],
    ['E-201 – Lighting Plan', 'E-201', 'Lighting Plan'],
    ['E-201 | Lighting Plan', 'E-201', 'Lighting Plan'],
    ['  A1.01   FLOOR  PLAN ', 'A1.01', 'FLOOR PLAN'],
    ['M-001A Schedules', 'M-001A', 'Schedules'],
    ['E201', 'E201', ''],
    ['12 Site plan', '12', 'Site plan'],
    ['1. Introduction', '1', 'Introduction'],
    ['FA-001/2 Riser', 'FA-001/2', 'Riser'],
    // No number to be sure of: the whole text is the title.
    ['LIGHTING PLAN', '', 'LIGHTING PLAN'],
    ['Sheet 12', '', 'Sheet 12'],
    ['E-201-LIGHTING PLAN', '', 'E-201-LIGHTING PLAN'],
    ['LIGHTING PLAN - E-201', '', 'LIGHTING PLAN - E-201'],
    ['E-201ABC Plan', '', 'E-201ABC Plan'],
    ['ABCDEFGHIJKLMNOP1 Plan', '', 'ABCDEFGHIJKLMNOP1 Plan'],
    ['', '', ''],
  ];
  for (const [text, number, title] of cases) assert.deepEqual(parseSheetBookmark(text), { number, title }, text);
});

test('on a page with a page label the bookmark gives the title after the label', () => {
  assert.deepEqual(splitBookmarkName('E 201 Lighting Plan', 'E 201'), { number: 'E 201', title: 'Lighting Plan', anchored: true });
  assert.deepEqual(splitBookmarkName('E-201', 'E-201'), { number: 'E-201', title: '', anchored: true });
  assert.deepEqual(splitBookmarkName('E-201 - LIGHTING', 'E-201'), { number: 'E-201', title: 'LIGHTING', anchored: true });
  assert.deepEqual(splitBookmarkName('E-2010 LIGHTING', 'E-201'), { number: 'E-201', title: 'E-2010 LIGHTING', anchored: false });
  assert.deepEqual(splitBookmarkName('E201 - LIGHTING', 'E-201'), { number: 'E-201', title: 'LIGHTING', anchored: false });
  assert.deepEqual(splitBookmarkName('LIGHTING PLAN', 'E-201'), { number: 'E-201', title: 'LIGHTING PLAN', anchored: false });
  assert.deepEqual(splitBookmarkName('E-201 PLAN', ''), { number: 'E-201', title: 'PLAN', anchored: false });
});

test('about one bookmark per page: 80 % of the pages, each on its own page, in page order', () => {
  assert.deepEqual([1, 2, 5, 10, 149].map(bookmarkCoverageNeeded), [1, 2, 4, 8, 120]);
  const titles = ['E-101 A', 'E-102 B', 'E-103 C', 'E-104 D', 'E-105 E', 'E-106 F', 'E-107 G', 'E-108 H', 'E-109 I', 'E-110 J'];
  const all = perPage(titles);
  assert.equal(sheetBookmarkGroup(all, [], 10).items.length, 10);
  assert.equal(sheetBookmarkGroup(all.slice(0, 8), [], 10).items.length, 8, '8 of 10');
  assert.equal(sheetBookmarkGroup(all.slice(0, 7), [], 10), null, '7 of 10 is not one per page');
  // Two bookmarks on one page, or out of page order: not sheet names.
  assert.equal(sheetBookmarkGroup([...all.slice(0, 9), bm('x', 'E-109 again', 9, null, 9)], [], 10), null);
  assert.equal(sheetBookmarkGroup([all[1], all[0], ...all.slice(2)].map((b, i) => ({ ...b, sortOrder: i })), [], 10), null);
  // A bookmark without a place in the file (page 1 by default) breaks a group that already has page 1.
  assert.equal(sheetBookmarkGroup([...all, bm('y', 'Appendix', 1, null, 10)], [], 10), null);
  // Chapters of a specification: far fewer than the pages.
  assert.equal(sheetBookmarkGroup(perPage(['1 General', '2 Products', '3 Execution']), [], 60), null);
  assert.equal(sheetBookmarkGroup([], [], 10), null);
  assert.equal(sheetBookmarkGroup(null, [], 10), null);
});

test('the group may sit under one bookmark, and the largest group that fits wins', () => {
  const titles = Array.from({ length: 10 }, (_, i) => `E-${101 + i} Sheet ${i + 1}`);
  const list = [bm('root', 'Electrical set', 1), ...perPage(titles, 'root'), bm('notes', 'Notes', 3, null, 1)];
  const group = sheetBookmarkGroup(list, [], 10);
  assert.equal(group.parentId, 'root');
  assert.equal(group.items.length, 10);
  // Details under each sheet do not make a group of their own.
  const details = [...perPage(titles), bm('d1', 'Detail 1', 2, 'top_1', 0), bm('d2', 'Detail 2', 2, 'top_1', 1)];
  assert.equal(sheetBookmarkGroup(details, [], 10).parentId, null);
});

test('bookmarks that start with their page label name the sheets however few they are', () => {
  const labels = ['E-101', 'E-102', '', '', '', '', '', '', '', ''];
  const few = [bm('a', 'E-101 Lighting', 1, 'f', 0), bm('b', 'E-102 Power', 2, 'f', 1), bm('f', 'Sheets', 1), bm('o', 'Office notes', 4, null, 1)];
  const group = sheetBookmarkGroup(few, labels, 10);
  assert.deepEqual([group.parentId, group.items.length, group.anchored], ['f', 2, true]);
  // One that does not start with its label: the group is like any other, and too small.
  few[1] = bm('b', 'Power', 2, 'f', 1);
  assert.equal(sheetBookmarkGroup(few, labels, 10), null);
  // A label-led group is preferred to a larger group that is not.
  const titles = Array.from({ length: 10 }, (_, i) => `Drawing ${i + 1}`);
  const both = [...perPage(titles), bm('f', 'Sheets', 1, null, 10), bm('a', 'E-101 Lighting', 1, 'f', 0), bm('b', 'E-102 Power', 2, 'f', 1)];
  assert.equal(sheetBookmarkGroup(both, labels, 10).parentId, 'f');
});

test('the names a file gives its pages: labels, then bookmarks, then the file name', () => {
  // 1. Page labels; a label that is just the page number is no name.
  assert.deepEqual(namesFromDocument({ pageCount: 3, labels: ['E-201', '2', 'E-203'] }),
    { numbers: ['E-201', '', 'E-203'], titles: ['', '', ''] });
  // 2. Bookmarks, about one per page.
  const titles = ['E-201 - LIGHTING PLAN', 'E-202 - POWER PLAN', 'GENERAL NOTES', '4 Site plan', 'E-205'];
  assert.deepEqual(namesFromDocument({ pageCount: 5, bookmarks: perPage(titles) }),
    { numbers: ['E-201', 'E-202', '', '', 'E-205'], titles: ['LIGHTING PLAN', 'POWER PLAN', 'GENERAL NOTES', 'Site plan', ''] });
  // Labels and bookmarks together: the label is the number, the bookmark gives the title.
  assert.deepEqual(namesFromDocument({ pageCount: 3, labels: ['E 201', 'E 202', ''], bookmarks: perPage(['E 201 Lighting', 'Power plan', 'E-203 Grounding']) }),
    { numbers: ['E 201', 'E 202', 'E-203'], titles: ['Lighting', 'Power plan', 'Grounding'] });
  // Too few bookmarks: they are not names.
  assert.deepEqual(namesFromDocument({ pageCount: 6, bookmarks: perPage(['E-201 A', 'E-202 B']) }).numbers, ['', '', '', '', '', '']);
  // 3. The file name, for a one-sheet file only.
  assert.deepEqual(namesFromDocument({ pageCount: 1, fileName: 'E-101 Lighting Plan.pdf' }), { numbers: ['E-101'], titles: ['Lighting Plan'] });
  assert.deepEqual(namesFromDocument({ pageCount: 2, fileName: 'E-101 Lighting Plan.pdf' }), { numbers: ['', ''], titles: ['', ''] });
  assert.deepEqual(namesFromDocument({ pageCount: 1, fileName: 'Lighting Plan.pdf' }), { numbers: [''], titles: [''] });
  assert.deepEqual(namesFromDocument({ pageCount: 1, labels: ['A-1'], fileName: 'E-101 Lighting Plan.pdf' }), { numbers: ['A-1'], titles: [''] });
  assert.deepEqual(sheetFromFileName('ep201_power_plan.PDF'), { number: 'EP201', title: 'power plan' });
  assert.equal(sheetFromFileName('Specification.pdf'), null);
});

test('naming is offered for more than five pages, most of them unnamed, once', () => {
  const none = { numbers: new Array(149).fill(''), titles: new Array(149).fill('') };
  assert.deepEqual(namingPrompt({ pageCount: 149, names: none }), { offer: true, unnamed: 149 });
  assert.equal(namingPrompt({ pageCount: 149, names: none, dismissed: true }).offer, false);
  assert.equal(namingPrompt({ pageCount: 5, names: { numbers: [], titles: [] } }).offer, false, 'five pages or fewer');
  assert.equal(namingPrompt({ pageCount: 6, names: { numbers: [], titles: [] } }).offer, true);
  const half = { numbers: ['A', 'B', 'C', '', '', ''], titles: [] };
  assert.deepEqual(namingPrompt({ pageCount: 6, names: half }), { offer: false, unnamed: 3 });
  const cover = { numbers: ['i', ...new Array(9).fill('')], titles: [] };
  assert.deepEqual(namingPrompt({ pageCount: 10, names: cover }), { offer: true, unnamed: 9 });
  assert.equal(unnamedCount({ numbers: ['', ''], titles: ['Notes', ''] }, 2), 1, 'a title alone is a name to show');
});

test('the review list flags every row that is empty, duplicated or doubtful', () => {
  const rows = [
    { page: 1, number: 'E-201', title: 'A' },
    { page: 2, number: '', title: 'B', reason: 'layout' },
    { page: 3, number: '', title: '', reason: 'noText' },
    { page: 4, number: 'E-201', title: 'C' },
    { page: 5, number: 'E-205', title: 'D', doubt: 'edge' },
    { page: 6, number: 'E-206', title: 'E', doubt: 'mixed' },
    { page: 7, number: '', title: '' },
    { page: 8, number: 'e201', title: 'same sheet, other spelling' },
    { page: 9, number: 'E-209', title: '' },
  ];
  assert.deepEqual(reviewFlags(rows), [['duplicate'], ['layout', 'empty'], ['noText', 'empty'], ['duplicate'], ['edge'], ['mixed'], ['empty'],
    ['duplicate'], []]);
  assert.deepEqual(reviewCounts(rows), { total: 9, named: 1, need: 8 });
  // A row the operator typed is the operator's: the read's reason and doubt go, the text still counts.
  const fixed = rows.map((r) => ({ ...r }));
  Object.assign(fixed[1], { number: 'E-202', edited: true });
  Object.assign(fixed[3], { number: 'E-204', edited: true });
  Object.assign(fixed[4], { edited: true });
  Object.assign(fixed[7], { number: 'E-208', edited: true });
  assert.deepEqual(reviewFlags(fixed), [[], [], ['noText', 'empty'], [], [], ['mixed'], ['empty'], [], []]);
  assert.deepEqual(reviewCounts(fixed), { total: 9, named: 6, need: 3 });
  Object.assign(fixed[2], { number: '', edited: true });
  assert.deepEqual(reviewFlags(fixed)[2], ['empty'], 'cleared by hand: empty, nothing more');
});

test('141 of 149 named, 8 need you', () => {
  const rows = Array.from({ length: 149 }, (_, i) => ({ page: i + 1, number: `E-${100 + i}`, title: 'T' }));
  for (const i of [3, 4, 5]) Object.assign(rows[i], { number: '', reason: 'noText' });
  for (const i of [20, 21]) Object.assign(rows[i], { number: '', reason: 'layout' });
  rows[40].number = rows[41].number;
  rows[60].doubt = 'edge';
  assert.deepEqual(reviewCounts(rows), { total: 149, named: 141, need: 8 });
});

test('Apply keeps the list as shown; a title without a number is not kept', () => {
  const rows = [{ page: 1, number: ' E-201 ', title: ' Lighting\tPlan ' }, { page: 2, number: '', title: 'Orphan title' }, { page: 3, number: 'E-203', title: '' }];
  assert.deepEqual(namesFromRows(rows, 4), { numbers: ['E-201', '', 'E-203', ''], titles: ['Lighting Plan', '', '', ''] });
  assert.equal(cleanSheetNumber('x'.repeat(200)).length, 128);
  assert.equal(cleanSheetTitle(`a\u0007b ${'y'.repeat(300)}`).length, 200);
  assert.equal(usableLabel(' 7 ', 7), '');
  assert.equal(sheetNumberKey('E - 2.01a'), 'e201a');
});

const names = (numbers, titles) => ({ numbers, titles });

test('names are kept as one bookmark per named sheet, and read back the same', () => {
  const want = names(['E-201', 'E 202', '', 'A1.01', '5'], ['Lighting Plan', 'Power Plan', '', '', 'Cover']);
  const made = bookmarksForNames([], want, [], 5, 's');
  assert.deepEqual(made.map((b) => [b.title, b.page, b.parentId, b.sortOrder]),
    [['E-201 Lighting Plan', 1, null, 0], ['E 202 Power Plan', 2, null, 1], ['A1.01', 4, null, 2], ['5 Cover', 5, null, 3]]);
  assert.ok(made.every((b) => b.fromPdf === false && b.id.endsWith('_s')));
  // Read back with the page labels the numbers became ("5" on page 5 is the page's own number).
  assert.deepEqual(namesFromDocument({ pageCount: 5, labels: want.numbers, bookmarks: made }),
    names(['E-201', 'E 202', '', 'A1.01', ''], ['Lighting Plan', 'Power Plan', '', '', 'Cover']));
  // A few named sheets of many: still read back, by their labels.
  const few = names(['E-201', '', '', '', '', '', '', '', '', 'E-210'], ['Lighting Plan', '', '', '', '', '', '', '', '', 'Schedules']);
  const fewMade = bookmarksForNames([], few, [], 10, 's');
  assert.equal(fewMade.length, 2);
  assert.deepEqual(namesFromDocument({ pageCount: 10, labels: few.numbers, bookmarks: fewMade }), few);
});

test('a flat one-per-page outline is replaced; an outline of its own is kept, with the sheets under "Sheets"', () => {
  const flat = perPage(['E-201 OLD A', 'E-202 OLD B', 'E-203 OLD C']);
  const want = names(['E-201', 'E-202', 'E-203'], ['Lighting', 'Power', 'Grounding']);
  assert.deepEqual(bookmarksForNames(flat, want, [], 3, 's').map((b) => b.title), ['E-201 Lighting', 'E-202 Power', 'E-203 Grounding']);

  const outline = [bm('c1', 'General', 1, null, 0), bm('c2', 'Power', 2, null, 1), bm('c2a', 'One-lines', 2, 'c2', 0)];
  const kept = bookmarksForNames(outline, want, [], 3, 's');
  assert.deepEqual(kept.slice(0, 3), outline, 'the outline is as it was');
  const folder = kept[3];
  assert.deepEqual([folder.title, folder.parentId, folder.sortOrder, folder.page], [SHEETS_FOLDER_TITLE, null, 2, 1]);
  assert.deepEqual(kept.slice(4).map((b) => [b.title, b.parentId]), [['E-201 Lighting', folder.id], ['E-202 Power', folder.id], ['E-203 Grounding', folder.id]]);
  assert.deepEqual(namesFromDocument({ pageCount: 3, labels: want.numbers, bookmarks: kept }), want);

  // Naming again reuses that folder and replaces its sheets.
  const again = names(['E-201', '', 'E-203R'], ['Lighting (revised)', '', 'Grounding']);
  const next = bookmarksForNames(kept, again, want.numbers, 3, 't');
  assert.deepEqual(next.filter((b) => b.parentId === null).map((b) => b.title), ['General', 'Power', SHEETS_FOLDER_TITLE]);
  assert.deepEqual(next.filter((b) => b.parentId === folder.id).map((b) => b.title), ['E-201 Lighting (revised)', 'E-203R Grounding']);
  assert.deepEqual(namesFromDocument({ pageCount: 3, labels: again.numbers, bookmarks: next }), again);

  // Every name cleared: the sheets and their folder go, the outline stays.
  const none = bookmarksForNames(next, names(['', '', ''], ['', '', '']), again.numbers, 3, 'u');
  assert.deepEqual(none, outline);
  // Nothing named and no group: nothing changes.
  assert.deepEqual(bookmarksForNames(outline, names(['', '', ''], ['', '', '']), [], 3, 'u'), outline);
  // The given list is not changed.
  assert.equal(outline.length, 3);
});

test('sheets with details under them are not replaced: the names go under "Sheets"', () => {
  const sheets = perPage(['E-201 A', 'E-202 B', 'E-203 C'], 'root');
  const list = [bm('root', 'Set', 1), ...sheets, bm('d', 'Detail 4', 2, sheets[1].id, 0)];
  const out = bookmarksForNames(list, names(['E-201', 'E-202', 'E-203'], ['X', 'Y', 'Z']), [], 3, 's');
  assert.deepEqual(out.slice(0, list.length), list);
  assert.equal(out[list.length].title, SHEETS_FOLDER_TITLE);
  assert.deepEqual(namesFromDocument({ pageCount: 3, labels: ['E-201', 'E-202', 'E-203'], bookmarks: out }).titles, ['X', 'Y', 'Z']);
});

test('a signature tells whether names changed, and a page change carries a list along', () => {
  const a = names(['E-1', ''], ['A', '']);
  assert.equal(namesSignature(a), namesSignature(names(['E-1', ''], ['A', ''])));
  assert.notEqual(namesSignature(a), namesSignature(names(['E-1', ''], ['B', ''])));
  assert.notEqual(namesSignature(a), namesSignature(names(['', 'E-1'], ['', 'A'])));
  // Page 2 deleted, the rest moved up; then a page inserted before page 1.
  assert.deepEqual(remapPageList(['A', 'B', 'C'], { 1: 1, 2: null, 3: 2 }, 2), ['A', 'C']);
  assert.deepEqual(remapPageList(['A', 'B'], { 1: 2, 2: 3 }, 3), ['', 'A', 'B']);
  assert.deepEqual(remapPageList(null, { 1: 1 }, 2), ['', '']);
});
