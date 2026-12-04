// A drawing pick on a tablet uses the document picker (pick-route.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { isDrawingPick } from './pick-route.js';

test('Open a drawing (PDF, with or without CAD) is a drawing pick', () => {
  assert.equal(isDrawingPick(['pdf', 'dwg', 'dxf']), true);
  assert.equal(isDrawingPick(['pdf']), true);
  assert.equal(isDrawingPick(undefined), true);
});

test('other files use the general picker; CAD alone is not a PDF pick', () => {
  assert.equal(isDrawingPick(['xfdf', 'xml']), false);
  assert.equal(isDrawingPick(['png', 'jpg']), false);
  assert.equal(isDrawingPick(['dwg', 'dxf']), false);
});
