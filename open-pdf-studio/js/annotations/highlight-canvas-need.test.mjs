// The multiply canvas is kept only for a page that draws on it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageNeedsHighlightCanvas } from './highlight-canvas-need.js';

test('a page with a text highlight or a multiply markup needs the canvas', () => {
  assert.equal(pageNeedsHighlightCanvas([{ page: 2, type: 'textHighlight' }], 2), true);
  assert.equal(pageNeedsHighlightCanvas([{ page: 1, type: 'box', blendMode: 'multiply' }], 1), true);
});

test('other pages and other markups do not', () => {
  assert.equal(pageNeedsHighlightCanvas([{ page: 2, type: 'textHighlight' }], 1), false);
  assert.equal(pageNeedsHighlightCanvas([{ page: 1, type: 'highlight' }, { page: 1, type: 'box' }], 1), false);
  assert.equal(pageNeedsHighlightCanvas(null, 1), false);
});
