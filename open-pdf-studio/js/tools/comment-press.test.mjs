// A note or flag moves with a drag; its popup opens only on a press that
// did not move it (comment-press.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { startCommentPress, commentPopupOnRelease } from './comment-press.js';

test('a press without a move opens the note popup', () => {
  const state = {};
  const note = { type: 'comment', x: 10, y: 20 };
  const opened = [];
  startCommentPress(state, note);
  assert.equal(commentPopupOnRelease(state, (a) => opened.push(a)), true);
  assert.deepEqual(opened, [note]);
  assert.equal(state._commentPopupPending, null);
});

test('a drag moves the note and opens no popup', () => {
  const state = {};
  const note = { type: 'comment', x: 10, y: 20 };
  const opened = [];
  startCommentPress(state, note);
  note.x += 40; note.y += 25;
  assert.equal(commentPopupOnRelease(state, (a) => opened.push(a)), false);
  assert.deepEqual(opened, []);
});

test('a release with no note pressed does nothing', () => {
  assert.equal(commentPopupOnRelease({}, () => assert.fail('opened')), false);
});
