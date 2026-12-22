import test from 'node:test';
import assert from 'node:assert/strict';
import { anyPageHeld, holdPage, pageHeld } from './page-holds.js';

test('the last reader of one sheet releases it once, independently of other sheets and documents', () => {
  const a = {}, b = {};
  const first = holdPage(a, 1);
  const second = holdPage(a, '1');
  const other = holdPage(a, 2);
  const sibling = holdPage(b, 1);
  assert.equal(first(), false);
  assert.equal(first(), false);
  assert.equal(pageHeld(a, 1), true);
  assert.equal(second(), true);
  assert.equal(second(), false);
  assert.equal(pageHeld(a, 1), false);
  assert.equal(pageHeld(a, 2), true);
  assert.equal(anyPageHeld(a), true);
  assert.equal(other(), true);
  assert.equal(anyPageHeld(a), false);
  assert.equal(pageHeld(b, 1), true);
  assert.equal(sibling(), true);
  assert.equal(holdPage(a, 1)(), true);
  assert.equal(holdPage(a, 0)(), false);
  assert.equal(holdPage(null, 1)(), false);
});
