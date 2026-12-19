import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelReader } from './panel-read.js';

test('a delayed panel read never publishes over a different file or a newer request', () => {
  const a = { fileName: 'plans.pdf', pdfDoc: {} };
  const b = { fileName: 'plans.pdf', pdfDoc: {} };
  let active = a;
  const start = createPanelReader(() => active);
  const first = start(a);
  assert.ok(first());
  active = b;
  assert.ok(!first());
  const second = start(b);
  assert.ok(second());
  active = a;
  const again = start(a);
  assert.ok(!first() && !second() && again());
  a.pdfDoc = {};
  assert.ok(!again());
  const current = start(a);
  start(null);
  assert.ok(!current());
});
