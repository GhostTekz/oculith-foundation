import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loupePlace } from './touch-loupe.js';

test('the loupe sits above the finger, clear of it', () => {
  const p = loupePlace(400, 500, { size: 132, gap: 36, width: 1280 });
  assert.equal(p.top, 500 - 36 - 132);
  assert.equal(p.left, 400 - 66);
});

test('near the top it goes below the finger; it stays on screen sideways', () => {
  assert.equal(loupePlace(400, 100, { size: 132, gap: 36, width: 1280 }).top, 136);
  assert.equal(loupePlace(10, 500, { size: 132, gap: 36, width: 1280 }).left, 4);
  assert.equal(loupePlace(1278, 500, { size: 132, gap: 36, width: 1280 }).left, 1280 - 132 - 4);
});
