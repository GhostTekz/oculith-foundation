// The link trail (link-trail.js): back and forward across drawings.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinkTrail } from './link-trail.js';

test('back returns to the drawing a link came from; forward goes again', () => {
  const t = createLinkTrail();
  t.jump({ filePath: 'a', page: 3 }, { filePath: 'b', page: 1 });
  t.jump({ filePath: 'b', page: 1 }, { filePath: 'c', page: 5 });
  assert.equal(t.canBack('c'), true);
  assert.equal(t.canBack('b'), false, 'only from where the last jump landed');
  assert.equal(t.canBack('c', 5), true);
  assert.equal(t.canBack('c', 6), false, 'the user moved on within the drawing');
  assert.deepEqual(t.back('c'), { filePath: 'b', page: 1 });
  assert.deepEqual(t.back('b'), { filePath: 'a', page: 3 });
  assert.equal(t.canBack('a'), false);
  assert.deepEqual(t.forward('a'), { filePath: 'b', page: 1 });
  assert.deepEqual(t.forward('b'), { filePath: 'c', page: 5 });
});

test('a new jump clears forward; same-drawing jumps and closed drawings leave the trail', () => {
  const t = createLinkTrail(3);
  t.jump({ filePath: 'a', page: 1 }, { filePath: 'b', page: 1 });
  t.back('b');
  t.jump({ filePath: 'a', page: 2 }, { filePath: 'c', page: 1 });
  assert.equal(t.canForward('a'), false);
  t.jump({ filePath: 'c', page: 1 }, { filePath: 'c', page: 2 });
  assert.equal(t.size().back, 1);
  t.drop('c');
  assert.deepEqual(t.size(), { back: 0, forward: 0 });
  for (let i = 0; i < 6; i++) t.jump({ filePath: `x${i}` }, { filePath: `x${i + 1}` });
  assert.equal(t.size().back, 3, 'bounded');
});
