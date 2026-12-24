import test from 'node:test';
import assert from 'node:assert/strict';
import { findPageMove } from './auto-align.js';
import { detectChanges } from './change-detector.js';
import { runConfirmedPairBatch, summarizeBatchPairs } from './batch-compare.js';
import { buildBatchCompareChangeReport } from './change-report.js';

const W = 600;
const H = 400;

// Lines and boxes drawn with coverage, so a move of part of a pixel shows as
// it does in a rendered PDF.
function sheet(shapes, dx = 0, dy = 0, color = [0, 0, 0]) {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  for (const [x, y, w, h, own = color] of shapes) {
    const x1 = x + dx; const y1 = y + dy; const x2 = x1 + w; const y2 = y1 + h;
    for (let v = Math.max(0, Math.floor(y1)); v < Math.min(H, Math.ceil(y2)); v++) {
      for (let u = Math.max(0, Math.floor(x1)); u < Math.min(W, Math.ceil(x2)); u++) {
        const cover = (Math.min(x2, u + 1) - Math.max(x1, u)) * (Math.min(y2, v + 1) - Math.max(y1, v));
        for (let c = 0; c < 3; c++) {
          const i = (v * W + u) * 4 + c;
          data[i] = Math.min(data[i], 255 - (255 - own[c]) * cover);
        }
      }
    }
  }
  return { width: W, height: H, data };
}

const box = (x, y, w, h) => [[x, y, w, 1.5], [x, y + h, w, 1.5], [x, y, 1.5, h], [x + w, y, 1.5, h]];
const border = box(10, 10, 575, 375);
const rooms = [[60, 50, 90, 70], [170, 60, 60, 110], [250, 45, 140, 55], [260, 130, 45, 80], [80, 190, 120, 60],
  [330, 180, 75, 90], [90, 280, 40, 50], [220, 270, 130, 45], [420, 70, 35, 160], [400, 290, 88, 37]].flatMap(r => box(...r));

test('finds a drawing that moved on its sheet while the border stayed', () => {
  const move = findPageMove(sheet([...border, ...rooms]), sheet([...border, ...rooms.map(([x, y, ...s]) => [x + 23.4, y - 11.7, ...s])]));
  assert.equal(move.status, 'moved');
  assert.ok(Math.abs(move.dx - 23.4) < 0.3 && Math.abs(move.dy + 11.7) < 0.3, JSON.stringify(move));
});

test('a drawing with new work added is still lined up', () => {
  const added = [[430, 250, 60, 30], [150, 130, 15, 40], [340, 110, 40, 20]].flatMap(r => box(...r));
  const move = findPageMove(sheet(rooms), sheet([...rooms, ...added], -8, 14));
  assert.equal(move.status, 'moved');
  assert.ok(Math.abs(move.dx + 8) < 0.3 && Math.abs(move.dy - 14) < 0.3, JSON.stringify(move));
  assert.ok(move.agreement > 0.8 && move.agreement < 1);
});

test('pages that already line up are left alone, however much was added', () => {
  assert.deepEqual(findPageMove(sheet(rooms), sheet(rooms)), { status: 'in-place', dx: 0, dy: 0, agreement: 1 });
  assert.equal(findPageMove(sheet([]), sheet([])).status, 'in-place', 'two blank sheets');
  const more = [...rooms, ...rooms.map(([x, y, ...s]) => [x + 7, y + 5, ...s])];
  assert.equal(findPageMove(sheet(rooms), sheet(more)).status, 'in-place');
});

test('never guesses: blank, unrelated and repeating pages stay unshifted', () => {
  const grid = Array.from({ length: 12 }, (_, i) => [20 + i * 40, 20, 1.5, 340]);
  const other = [[33, 150, 61, 17], [120, 21, 23, 141], [300, 333, 171, 31], [444, 111, 19, 91], [210, 200, 77, 23]].flatMap(r => box(...r));
  for (const [name, a, b] of [
    ['blank', sheet(rooms), sheet([])],
    ['unrelated', sheet(rooms), sheet(other)],
    ['repeating', sheet(grid), sheet(grid, 20, 0)],
  ]) {
    const move = findPageMove(a, b);
    assert.deepEqual([move.status, move.dx, move.dy], ['unsure', 0, 0], name);
  }
  assert.equal(findPageMove(null, sheet([])).status, 'unsure');
});

test('a page moved by part of a pixel shows only the real change', () => {
  const oldPage = sheet(rooms, 0.4, 0.3);
  const newPage = sheet([...rooms, [500, 330, 30, 12]]);
  assert.ok(detectChanges(oldPage, newPage).length > 1, 'pixel for pixel, every line reads as changed');
  const changes = detectChanges(oldPage, newPage, undefined, { moved: true });
  assert.deepEqual(changes.map(c => c.type), ['added']);
  assert.ok(Math.abs(changes[0].x - 500) <= 1 && Math.abs(changes[0].width - 30) <= 2);
});

test('a moved page still shows a color change on lines and on solid areas', () => {
  const line = [40, 40, 200, 1.5];
  const area = [40, 100, 60, 40];
  const recolored = detectChanges(sheet([line, area], 0.4, 0.3), sheet([[...line, [220, 38, 38]], [...area, [150, 150, 150]]]), undefined, { moved: true });
  assert.deepEqual(recolored.map(c => c.type), ['modified', 'modified']);
});

test('a batch lines up each pair on its own and says so in the report', async () => {
  const pair = (oldPage, newPage) => ({ oldPage, newPage, source: 'manual', confirmedAt: '2026-10-13T19:00:00.000Z' });
  const moves = {
    1: { status: 'moved', agreement: 0.914, offset: { dx: 12.5, dy: -3, rotation: 0 } },
    2: { status: 'unsure', agreement: 0.2, offset: { dx: 0, dy: 0, rotation: 0 } },
  };
  const used = [];
  const batch = await runConfirmedPairBatch({
    oldPath: 'old.pdf', newPath: 'new.pdf', pairs: [pair(1, 4), pair(2, 5), pair(3, 6)],
    offset: { dx: 0, dy: 0, rotation: 0, auto: true },
    alignPair: async ({ oldPage }) => { if (!moves[oldPage]) throw new Error('Cannot render page 3'); return moves[oldPage]; },
    detectPair: async ({ oldPage, offset }) => { used.push([oldPage, offset.dx, offset.dy]); return []; },
  });
  assert.deepEqual(used, [[1, 12.5, -3], [2, 0, 0]]);
  assert.deepEqual(summarizeBatchPairs(batch).map(row => [row.status, row.move?.status]),
    [['completed', 'moved'], ['completed', 'unsure'], ['failed', undefined]]);
  const rows = buildBatchCompareChangeReport(batch).trim().split('\r\n').map(line => line.match(/("([^"]|"")*"|[^,]*)(,|$)/gu).map(cell => cell.replace(/,$/u, '').replaceAll('"', '')));
  const at = rows[0].indexOf('Alignment method');
  assert.deepEqual(rows.slice(1).map(row => [row[7], row[8], row[at]]), [
    ['12.5', '-3', 'automatic, 91% of linework agrees'],
    ['0', '0', 'automatic, no fit found: pages compared unshifted'],
    ['', '', ''],
  ]);
});

test('a shift set by hand is used for every pair, without looking for one', async () => {
  const batch = await runConfirmedPairBatch({
    oldPath: 'old.pdf', newPath: 'new.pdf', pairs: [{ oldPage: 1, newPage: 1, source: 'manual', confirmedAt: '2026-10-13T19:00:00.000Z' }],
    offset: { dx: 5, dy: 6, rotation: 0 }, alignPair: async () => assert.fail('not asked for'),
    detectPair: async ({ offset }) => { assert.deepEqual(offset, { dx: 5, dy: 6, rotation: 0 }); return []; },
  });
  assert.match(buildBatchCompareChangeReport(batch), /,set by hand,completed,/u);
});
