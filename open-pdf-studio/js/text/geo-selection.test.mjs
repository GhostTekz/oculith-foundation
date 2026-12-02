// Geometric text selection (js/text/geo-selection.js): selection by position
// on the sheet, independent of the order of the runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assembleText, blockOf, boxFragments, buildLines, flowFragments, focusIn,
  locate, offsetAt, toFrame, uniformEdges, wordAt,
} from './geo-selection.js';

// A run of `text` at (x, y), 6 px per character, 10 px high.
let seq = 0;
const texts = new Map();
function run(text, x, y, { h = 10, w = 6, dir = 'R' } = {}) {
  const id = seq++;
  texts.set(id, text);
  const len = text.length * w;
  if (dir === 'U') return { id, l: x, t: y - len, r: x + h, b: y, dir, n: text.length };
  return { id, l: x, t: y, r: x + len, b: y + h, dir, n: text.length };
}
const textOf = id => texts.get(id);
const text = fragments => assembleText(fragments, textOf);
const lineWith = (lines, box) => lines.find(l => l.items.some(b => b.id === box.id));
const pos = (lines, box, offset) => ({ line: lineWith(lines, box), box: lineWith(lines, box).items.find(b => b.id === box.id), offset });

test('a table row is two lines; a column is one block', () => {
  // Stored in content-stream order: left cell, right cell, row by row.
  const cells = [];
  for (let row = 0; row < 4; row++) {
    cells.push(run(`L${row} left`, 10, 20 + row * 14), run(`R${row} right`, 300, 20 + row * 14));
  }
  const lines = buildLines(cells);
  assert.equal(lines.length, 8, 'each cell is its own line');
  const right2 = cells[5];
  const block = blockOf(lines, lineWith(lines, right2));
  assert.deepEqual(block.map(l => textOf(l.items[0].id)), ['R0 right', 'R1 right', 'R2 right', 'R3 right'],
    'the right column, without the left cells that sit between them in the file');
});

test('a drag up the right column never takes the left column', () => {
  const cells = [];
  for (let row = 0; row < 4; row++) {
    cells.push(run(`L${row} left`, 10, 20 + row * 14), run(`R${row} right`, 300, 20 + row * 14));
  }
  const lines = buildLines(cells);
  const start = cells[7]; // R3
  const anchor = pos(lines, start, 4);
  const block = blockOf(lines, anchor.line);
  // Drag up to the middle of R1 ("R1 r|ight").
  const focus = focusIn(block, anchor, 300 + 4 * 6, 20 + 14 + 5, uniformEdges);
  assert.equal(text(flowFragments(block, anchor, focus)), 'ight\nR2 right\nR3 r');
});

test('a paragraph selects from character to character across lines', () => {
  const p = [run('The quick brown fox', 10, 100), run('jumps over the lazy', 10, 113), run('dog.', 10, 126)];
  const far = run('TITLE BLOCK', 10, 400, { h: 24, w: 14 });
  const lines = buildLines([far, ...p]);
  const anchor = pos(lines, p[0], 4);
  const block = blockOf(lines, anchor.line);
  assert.equal(block.length, 3, 'the title block far below is not part of the paragraph');
  const focus = focusIn(block, anchor, 10 + 5 * 6, 113 + 5, uniformEdges);
  assert.equal(text(flowFragments(block, anchor, focus)), 'quick brown fox\njumps');
  // Dragging far below the paragraph ends at its last character, not beyond.
  const below = focusIn(block, anchor, 500, 900, uniformEdges);
  assert.equal(text(flowFragments(block, anchor, below)), 'quick brown fox\njumps over the lazy\ndog.');
  // Backwards: from the anchor up and left to the start.
  const above = focusIn(block, anchor, -50, 0, uniformEdges);
  assert.equal(text(flowFragments(block, anchor, above)), 'The', 'a line never ends in a space');
});

test('lines of a clearly different size are separate blocks', () => {
  const heading = run('GENERAL NOTES', 10, 50, { h: 20, w: 12 });
  const body = [run('1. All conduit is EMT.', 10, 74), run('2. See sheet E-001.', 10, 87)];
  const lines = buildLines([heading, ...body]);
  assert.equal(blockOf(lines, lineWith(lines, body[0])).length, 2);
  assert.equal(blockOf(lines, lineWith(lines, heading)).length, 1);
});

test('a box takes what is inside it, as rows and cells', () => {
  const grid = [
    run('PANEL', 10, 10), run('VOLTS', 200, 10), run('AMPS', 400, 10),
    run('LP-1', 10, 24), run('208', 200, 24), run('225', 400, 24),
    run('LP-2', 10, 38), run('480', 200, 38), run('400', 400, 38),
  ];
  const outside = run('NOT THIS', 10, 200);
  const all = [outside, ...grid];
  // The first two columns of the last two rows.
  const got = boxFragments(all, { l: 0, t: 20, r: 260, b: 52 }, uniformEdges);
  assert.equal(text(got), 'LP-1\t208\nLP-2\t480');
  // The whole grid.
  assert.equal(text(boxFragments(all, { l: 0, t: 0, r: 500, b: 60 }, uniformEdges)),
    'PANEL\tVOLTS\tAMPS\nLP-1\t208\t225\nLP-2\t480\t400');
});

test('a box cuts a run at the characters inside it', () => {
  const r = run('ABCDEFGHIJ', 100, 10); // 6 px per character
  // Covers characters C..F (centres at 115, 121, 127, 133).
  const got = boxFragments([r], { l: 112, t: 0, r: 136, b: 30 }, uniformEdges);
  assert.equal(text(got), 'CDEF');
  // A box that only grazes the run's top edge takes nothing.
  assert.equal(boxFragments([r], { l: 0, t: 0, r: 400, b: 12 }, uniformEdges).length, 0);
});

test('labels on one line get a space only where the drawing has one', () => {
  const a = run('Feeder', 10, 10); // ends at 46
  const tight = { ...run('s', 46, 10) }; // touches: same word
  const b = run('to', 55, 10); // 3 px gap at 10 px height: a space
  const got = boxFragments([a, tight, b], { l: 0, t: 0, r: 200, b: 30 }, uniformEdges);
  assert.equal(text(got), 'Feeders to');
});

test('text turned a quarter reads bottom to top and stacks left to right', () => {
  // Two standing lines side by side, each read from the bottom up.
  const first = run('NORTH WALL', 100, 300, { dir: 'U' });
  const second = run('SEE DETAIL', 114, 300, { dir: 'U' });
  const flat = run('flat text', 300, 100);
  const lines = buildLines([flat, second, first]);
  const standing = lines.filter(l => l.dir === 'U');
  assert.deepEqual(standing.map(l => textOf(l.items[0].id)), ['NORTH WALL', 'SEE DETAIL']);
  const anchor = pos(lines, first, 6);
  const block = blockOf(lines, anchor.line);
  assert.equal(block.length, 2, 'the flat text is not part of the standing block');
  // The second line, 4 characters up from its bottom (y = 300 - 4 * 6).
  const focus = focusIn(block, anchor, 119, 300 - 4 * 6, uniformEdges);
  assert.equal(text(flowFragments(block, anchor, focus)), 'WALL\nSEE');
  // The reading frame of standing text: up the screen is along the text.
  assert.deepEqual(toFrame('U', 0, -10), { u: 10, v: 0 });
});

test('locate, offsetAt and wordAt', () => {
  const a = run('alpha beta', 10, 10);
  const lines = buildLines([a]);
  assert.equal(locate(lines, 15, 15).box.id, a.id);
  assert.equal(locate(lines, 15, 40), null);
  assert.equal(locate(lines, 9, 15, 2).box.id, a.id, 'slack widens the box');
  assert.equal(offsetAt(uniformEdges(a), 10 + 6 * 3 + 1), 3);
  assert.equal(offsetAt(uniformEdges(a), 10 + 6 * 3 + 5), 4);
  assert.deepEqual(wordAt('alpha beta', 2), [0, 5]);
  assert.deepEqual(wordAt('alpha beta', 5), [0, 5], 'the space after a word belongs to that word');
  assert.deepEqual(wordAt('alpha beta', 7), [6, 10]);
  assert.deepEqual(wordAt('E-001/A', 3), [0, 7], 'a sheet number is one word');
});
