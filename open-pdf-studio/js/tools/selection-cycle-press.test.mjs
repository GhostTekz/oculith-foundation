import test from 'node:test';
import assert from 'node:assert/strict';
import { collectStack, cycleOnRelease, nextCycleId, startCyclePress } from './selection-cycle.js';

// A typewriter line over the edge of a text box: a tap selects the text,
// then a press at the same spot decides between a move and the next markup.
const text = { id: 'text' }, box = { id: 'box' };
const stack = [text, box];

test('a press and drag on the selected markup moves it, not the one below', () => {
  const state = {};
  const next = nextCycleId(stack, text);
  assert.equal(next, box);
  startCyclePress(state, next);
  // The drag moved the selected markup: nothing else is selected on release.
  assert.equal(cycleOnRelease(state, true), null);
  assert.equal(state._cycleOnRelease, null);
});

test('a press without a move (a click) selects the next markup of the stack', () => {
  const state = {};
  startCyclePress(state, nextCycleId(stack, text));
  assert.equal(cycleOnRelease(state, false), box);
  // Once: a later release has nothing pending.
  assert.equal(cycleOnRelease(state, false), null);
});

test('no pending step: a release selects nothing new', () => {
  const state = {};
  startCyclePress(state, null);
  assert.equal(cycleOnRelease(state, false), null);
  assert.equal(cycleOnRelease({}, false), null);
});

test('the stack still wraps round for repeated clicks', () => {
  const find = (x, y, page, { skip }) => stack.find((a) => !skip.has(a)) || null;
  const hits = collectStack(find, 0, 0, 1);
  assert.deepEqual(hits, stack);
  assert.equal(nextCycleId(hits, box), text);
});
