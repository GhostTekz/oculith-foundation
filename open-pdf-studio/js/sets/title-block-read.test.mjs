// Reading title blocks (title-block-read.js) on synthetic sets: every read
// is the exact text of the sheet or empty, and a doubtful read says so.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  orientedRuns, readRegionText, readSheetRows, stableAnchors, templateKeepArea, runsInAreas, JOIN_GAP,
} from './title-block-read.js';
import { createTitleBlockTemplate, matchTitleBlockTemplate } from './title-block-template.js';
import { reviewFlags, reviewCounts } from './sheet-names.js';
import { titleBlockSet, sidewaysSet, readPages, boldWidth, LAYOUT_A, LAYOUT_B, SHEET } from './title-block-read.testhulp.mjs';

const templateOn = (page, layout, name = 'Layout 1', id = name) => createTitleBlockTemplate({
  id, name, width: page.width, height: page.height, runs: page.runs,
  fields: { label: layout.number, ...(layout.title ? { title: layout.title } : {}) },
});
const names = (rows) => rows.map((r) => [r.number, r.title]);

test('horizontal title blocks: the exact number and title of every sheet', async () => {
  const sheets = [
    { number: 'E-201', title: 'LIGHTING PLAN LEVEL 2' },
    { number: 'E-202', title: 'POWER PLAN LEVEL 2' },
    { number: 'E-501A', title: 'ONE-LINE DIAGRAM (PART 1 OF 2)' },
    { number: 'FA-001', title: 'FIRE ALARM RISER' },
    { number: 'A1.01', title: 'FLOOR PLAN - AREA C' },
    { number: 'E-203', title: '' },
  ];
  const pages = await readPages(await titleBlockSet(sheets));
  const rows = readSheetRows(pages, [templateOn(pages[0], LAYOUT_A)]);
  assert.deepEqual(names(rows), sheets.map((s) => [s.number, s.title]));
  assert.ok(rows.every((r) => r.reason === null && r.doubt === null && r.templateId === 'Layout 1'));
  assert.deepEqual(reviewFlags(rows), [[], [], [], [], [], []]);
});

test('a number split in two runs is joined as it is printed', async () => {
  const pages = await readPages(await titleBlockSet([
    { number: 'E-201', title: 'A' },
    { split: ['E-', '202'], title: 'B' },      // the runs touch: no space
    { split: ['E', '203'], gap: 9, title: 'C' }, // a space apart (9 pt at 18 pt text)
    { split: ['E', '204'], gap: 1, title: 'D' }, // letter spacing only
  ]));
  const [first, touching, spaced, tight] = pages;
  assert.equal(touching.runs.filter((r) => r.str === 'E-' || r.str === '202').length, 2, 'the number really is two runs');
  assert.deepEqual(readRegionText(first.runs, LAYOUT_A.number), { text: 'E-201', doubt: null });
  assert.deepEqual(readRegionText(touching.runs, LAYOUT_A.number), { text: 'E-202', doubt: null });
  assert.deepEqual(readRegionText(spaced.runs, LAYOUT_A.number), { text: 'E 203', doubt: null });
  assert.deepEqual(readRegionText(tight.runs, LAYOUT_A.number), { text: 'E204', doubt: null });
  assert.ok(1 <= JOIN_GAP * 18 && 9 > JOIN_GAP * 18);
});

test('a caption caught in the box is left out, as the title block templates do', async () => {
  const pages = await readPages(await titleBlockSet([{ number: 'E-201', title: 'LIGHTING PLAN' }, { number: 'E-202', title: 'POWER PLAN' }]));
  const wide = { number: { x: 990, y: 700, width: 150, height: 52 }, title: { x: 990, y: 630, width: 225, height: 46 } };
  assert.equal(readRegionText(pages[0].runs, wide.number).text, 'SHEET NO. E-201');
  const rows = readSheetRows(pages, [templateOn(pages[0], wide)]);
  assert.deepEqual(names(rows), [['E-201', 'LIGHTING PLAN'], ['E-202', 'POWER PLAN']]);
});

test('sheets turned by /Rotate read where the shown sheet has them', async () => {
  const sheets = [{ number: 'M-101', title: 'CHILLED WATER PLAN', turned: true }, { split: ['M-', '102'], title: 'CONDENSER WATER PLAN', turned: true }];
  const pages = await readPages(await titleBlockSet(sheets));
  assert.deepEqual([pages[0].width, pages[0].height], SHEET, 'shown landscape');
  assert.ok(pages[0].runs.every((r) => r.dir === 0), 'the text runs left to right on the shown sheet');
  const rows = readSheetRows(pages, [templateOn(pages[0], LAYOUT_A)]);
  assert.deepEqual(names(rows), [['M-101', 'CHILLED WATER PLAN'], ['M-102', 'CONDENSER WATER PLAN']]);
  assert.ok(rows.every((r) => !r.doubt && !r.reason));
});

test('a sheet shown on its side does not fit the layout and stays empty', async () => {
  const pages = await readPages(await titleBlockSet([{ number: 'E-201', title: 'PLAN' }, { number: 'E-204', title: 'ON ITS SIDE', rotate: 90 }]));
  assert.deepEqual([pages[1].width, pages[1].height], [SHEET[1], SHEET[0]]);
  const rows = readSheetRows(pages, [templateOn(pages[0], LAYOUT_A)]);
  assert.deepEqual(rows[1], { page: 2, number: '', title: '', reason: 'layout', doubt: null, templateId: null });
  assert.deepEqual(reviewFlags(rows), [[], ['layout', 'empty']]);
});

test('text set on its side reads in its own order: along the text, then line by line', async () => {
  const [page] = await readPages(await sidewaysSet());
  const up = page.runs.filter((r) => r.dir === 270);
  assert.deepEqual(up.map((r) => r.str), ['E-', '301', 'RISER DIAGRAM']);
  // Both lines: the left line is the first when reading upwards.
  assert.deepEqual(readRegionText(page.runs, { x: 1070, y: 580, width: 80, height: 130 }), { text: 'E-301 RISER DIAGRAM', doubt: null });
  assert.deepEqual(readRegionText(page.runs, { x: 1078, y: 636, width: 28, height: 62 }), { text: 'E-301', doubt: null });
  // The top-to-bottom, left-to-right order of level text would give "301 E-".
});

test('text in two directions in one box is read and flagged', async () => {
  const [page] = await readPages(await sidewaysSet());
  const all = readRegionText(page.runs, { x: 40, y: 60, width: 1120, height: 660 });
  assert.equal(all.doubt, 'mixed');
  assert.ok(all.text.includes('E-301') && all.text.includes('GENERAL NOTES'));
});

test('text at the box edge: whole when it touches, doubtful when the box cuts it, never half a number', async () => {
  const w = await boldWidth('E-205', 18);
  const right = LAYOUT_A.number.x + LAYOUT_A.number.width; // 1140
  const pages = await readPages(await titleBlockSet([
    { number: 'E-201', title: 'A' },
    { number: 'E-205', title: 'B', numberX: right - w },          // ends exactly on the edge
    { number: 'E-205', title: 'C', numberX: right - 0.62 * w },   // 38 % past the edge, centre inside
    { number: 'E-205', title: 'D', numberX: right - 0.32 * w },   // 68 % past the edge, centre outside
    { number: 'E-205', title: 'E', numberX: right - 0.1 * w },    // nearly all outside
    { number: 'E-205', title: 'F', numberX: right - 0.9 * w },    // 10 % past the edge: inside
  ]));
  const read = pages.map((p) => readRegionText(p.runs, LAYOUT_A.number));
  assert.deepEqual(read, [
    { text: 'E-201', doubt: null },
    { text: 'E-205', doubt: null },
    { text: 'E-205', doubt: 'edge' },
    { text: '', doubt: 'edge' },
    { text: '', doubt: null },
    { text: 'E-205', doubt: null },
  ]);
  const rows = readSheetRows(pages, [templateOn(pages[0], LAYOUT_A)]);
  assert.deepEqual(reviewFlags(rows), [[], ['duplicate'], ['duplicate', 'edge'], ['empty'], ['empty'], ['duplicate']]);
  assert.equal(rows[3].doubt, 'edge', 'the cut read is kept as a doubt on the empty row');
  // A caption above the number that the box only grazes is not a doubt.
  const tall = { ...LAYOUT_A.number, y: LAYOUT_A.number.y - 8, height: LAYOUT_A.number.height + 8 };
  assert.deepEqual(readRegionText(pages[0].runs, tall), { text: 'E-201', doubt: null });
});

test('two title block layouts: the first box leaves the other layout empty, a second box reads it', async () => {
  const sheets = [
    { number: 'E-201', title: 'LIGHTING PLAN', layout: 'A' },
    { number: 'E-202', title: 'POWER PLAN', layout: 'A' },
    { number: 'FP-101', title: 'SPRINKLER PLAN', layout: 'B' },
    { number: 'E-203', title: 'GROUNDING PLAN', layout: 'A' },
    { number: 'FP-102', title: 'STANDPIPE RISER', layout: 'B' },
  ];
  const pages = await readPages(await titleBlockSet(sheets));
  const a = stableAnchors(templateOn(pages[0], LAYOUT_A, 'Layout 1'), pages);
  const first = readSheetRows(pages, [a]);
  assert.deepEqual(names(first), [['E-201', 'LIGHTING PLAN'], ['E-202', 'POWER PLAN'], ['', ''], ['E-203', 'GROUNDING PLAN'], ['', '']]);
  assert.deepEqual(first.map((r) => r.reason), [null, null, 'layout', null, 'layout']);
  assert.deepEqual(reviewCounts(first), { total: 5, named: 3, need: 2 });
  const b = stableAnchors(templateOn(pages[2], LAYOUT_B, 'Layout 2'), pages);
  const both = readSheetRows(pages, [a, b]);
  assert.deepEqual(names(both), sheets.map((s) => [s.number, s.title]));
  assert.deepEqual(both.map((r) => r.templateId), ['Layout 1', 'Layout 1', 'Layout 2', 'Layout 1', 'Layout 2']);
  assert.deepEqual(reviewCounts(both), { total: 5, named: 5, need: 0 });
});

test('pages without text (scans) stay empty and say why; nothing is guessed', async () => {
  const pages = await readPages(await titleBlockSet([{ number: 'E-201', title: 'PLAN' }, { noText: true }, { number: 'E-203', title: 'PLAN' }, { noText: true }]));
  const rows = readSheetRows(pages, [templateOn(pages[0], LAYOUT_A)]);
  assert.deepEqual(names(rows), [['E-201', 'PLAN'], ['', ''], ['E-203', 'PLAN'], ['', '']]);
  assert.deepEqual(reviewFlags(rows), [[], ['noText', 'empty'], [], ['noText', 'empty']]);
  assert.deepEqual(readSheetRows([{ page: 7, error: 'broken page' }], [templateOn(pages[0], LAYOUT_A)])[0].reason, 'unread');
});

test('duplicate numbers are read as printed and every row that shares one is flagged', async () => {
  const pages = await readPages(await titleBlockSet([
    { number: 'E-201', title: 'LIGHTING PLAN' }, { number: 'E-202', title: 'POWER PLAN' },
    { number: 'E-201', title: 'LIGHTING PLAN (REISSUED)' }, { number: 'e 201', title: 'SAME NUMBER, OTHER SPELLING' },
  ]));
  const rows = readSheetRows(pages, [templateOn(pages[0], LAYOUT_A)]);
  assert.deepEqual(rows.map((r) => r.number), ['E-201', 'E-202', 'E-201', 'e 201']);
  assert.deepEqual(reviewFlags(rows), [['duplicate'], [], ['duplicate'], ['duplicate']]);
  assert.deepEqual(reviewCounts(rows), { total: 4, named: 1, need: 3 });
});

test('a word that belongs to one sheet only is not a fixed word of the layout', () => {
  // Marked without a title box: the first sheet's title lands among the fixed words.
  const run = (str, x, y) => ({ str, box: { x, y, width: 60, height: 10 }, start: [x, y + 10], end: [x + 60, y + 10], dir: 0, h: 10 });
  const page = (n, number, title) => ({ page: n, width: 1000, height: 700, hasText: true,
    runs: [run('SHEET NO.', 800, 642), run(title, 800, 624), run(number, 800, 660)] });
  const pages = [page(1, 'E-1', 'LIGHTING'), page(2, 'E-2', 'POWER'), page(3, 'E-3', 'GROUNDING')];
  const marked = createTitleBlockTemplate({ id: 't', name: 'Layout 1', width: 1000, height: 700, runs: pages[0].runs,
    fields: { label: { x: 790, y: 655, width: 100, height: 20 } } });
  assert.deepEqual(marked.anchors.map((a) => a.text).sort(), ['LIGHTING', 'SHEET NO.']);
  assert.equal(matchTitleBlockTemplate(marked, pages[1]).matches, false, 'as marked, the other sheets do not fit');
  const fixed = stableAnchors(marked, pages);
  assert.deepEqual(fixed.anchors.map((a) => a.text), ['SHEET NO.']);
  assert.deepEqual(readSheetRows(pages, [fixed]).map((r) => r.number), ['E-1', 'E-2', 'E-3']);
  // A layout that is on one sheet only (a cover) keeps its words and fits no other sheet.
  const cover = { page: 4, width: 1000, height: 700, hasText: true, runs: [run('COVER', 800, 624), run('ISSUED FOR', 800, 642), run('C-0', 800, 660)] };
  const coverTemplate = stableAnchors(createTitleBlockTemplate({ id: 'c', name: 'Cover', width: 1000, height: 700, runs: cover.runs,
    fields: { label: { x: 790, y: 655, width: 100, height: 20 } } }), [...pages, cover]);
  assert.equal(coverTemplate.anchors.length, 2);
  assert.deepEqual(readSheetRows([...pages, cover], [coverTemplate]).map((r) => r.reason), ['layout', 'layout', 'layout', null]);
});

test('only the runs near the boxes of a layout are kept per page', async () => {
  const pages = await readPages(await titleBlockSet([{ number: 'E-201', title: 'PLAN' }]));
  const template = templateOn(pages[0], LAYOUT_A);
  const kept = runsInAreas(pages[0].runs, [templateKeepArea(template)], pages[0].width, pages[0].height);
  assert.ok(kept.length < pages[0].runs.length && !kept.some((r) => r.str === 'GENERAL NOTES'));
  const slim = [{ ...pages[0], runs: kept }];
  assert.deepEqual(readSheetRows(slim, [template]).map((r) => [r.number, r.title]), [['E-201', 'PLAN']]);
  assert.equal(matchTitleBlockTemplate(template, slim[0]).found, template.anchors.length, 'every fixed word is among the kept runs');
});

test('runs carry the direction the text has on the shown sheet', () => {
  const viewport = { convertToViewportPoint: (x, y) => [x, 100 - y] };
  const item = (str, t, width = 20) => ({ str, transform: t, width, height: 10 });
  const runs = orientedRuns([item('A', [10, 0, 0, 10, 5, 50]), item('B', [0, 10, -10, 0, 5, 50]), item('C', [-10, 0, 0, -10, 50, 50]),
    item('D', [0, -10, 10, 0, 5, 50]), item(' ', [10, 0, 0, 10, 0, 0]), item('E', [10, 0, 0, 10, 5, 50], 0)], viewport);
  assert.deepEqual(runs.map((r) => [r.str, r.dir]), [['A', 0], ['B', 270], ['C', 180], ['D', 90], ['E', 0]]);
});
