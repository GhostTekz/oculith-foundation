// A highlight swiped along a line becomes a visible band (highlight-band.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightBox, HIGHLIGHT_BAND_PT } from './highlight-band.js';

test('a box drag stays the box it was dragged', () => {
  assert.deepEqual(highlightBox(10, 20, 110, 60), { x: 10, y: 20, width: 100, height: 40 });
});

test('a horizontal swipe becomes a band centred on it', () => {
  const b = highlightBox(10, 50, 160, 51);
  assert.equal(b.height, HIGHLIGHT_BAND_PT);
  assert.equal(b.width, 150);
  assert.equal(b.y + b.height / 2, 50.5);
});

test('a vertical swipe becomes a band too', () => {
  const b = highlightBox(30, 10, 30, 90);
  assert.equal(b.width, HIGHLIGHT_BAND_PT);
  assert.equal(b.x + b.width / 2, 30);
});

test('a click stays a click', () => {
  assert.deepEqual(highlightBox(5, 5, 6, 6), { x: 5, y: 5, width: 1, height: 1 });
});
