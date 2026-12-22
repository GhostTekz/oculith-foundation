import test from 'node:test';
import assert from 'node:assert/strict';
import { editorKeyAction } from './text-edit-keys.js';

test('Escape keeps what was typed (commits), it does not cancel', () => {
  assert.equal(editorKeyAction({ key: 'Escape' }), 'commit');
  assert.equal(editorKeyAction({ key: 'Escape', shiftKey: true }), 'commit');
});

test('Ctrl or Cmd with B, I, U formats the text', () => {
  assert.equal(editorKeyAction({ key: 'b', ctrlKey: true }), 'fontBold');
  assert.equal(editorKeyAction({ key: 'I', metaKey: true }), 'fontItalic');
  assert.equal(editorKeyAction({ key: 'u', ctrlKey: true }), 'fontUnderline');
  assert.equal(editorKeyAction({ key: 'b', ctrlKey: true, shiftKey: true }), null);
});

test('typing is left to the editor', () => {
  for (const key of ['a', 'Enter', 'Backspace', ' ', 'T']) assert.equal(editorKeyAction({ key }), null);
  assert.equal(editorKeyAction(null), null);
});
