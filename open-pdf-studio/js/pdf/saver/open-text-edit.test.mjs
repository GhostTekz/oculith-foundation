import test from 'node:test';
import assert from 'node:assert/strict';
import { commitOpenTextEdit } from './open-text-edit.js';

// The commit path as text-editing.js finishTextEditing takes it: the
// editor's text goes into the box and the edit ends.
function editing(text, typed) {
  const box = { id: 'b1', type: 'textbox', text };
  const state = { isEditingText: true, editingAnnotation: box };
  const finish = () => { box.text = typed; state.isEditingText = false; state.editingAnnotation = null; };
  return { box, state, finish };
}

test('a save with the editor open commits what was typed first', () => {
  const { box, state, finish } = editing('', 'Panel LP-2A');
  const doc = { annotations: [box] };
  assert.equal(commitOpenTextEdit(state, doc, finish), true);
  assert.equal(box.text, 'Panel LP-2A');
  assert.equal(state.isEditingText, false);
});

test('an edit in another document is left open', () => {
  const { box, state, finish } = editing('old', 'new');
  assert.equal(commitOpenTextEdit(state, { annotations: [{ id: 'other' }] }, finish), false);
  assert.equal(box.text, 'old');
  assert.equal(state.isEditingText, true);
});

test('nothing being typed: nothing to commit', () => {
  let called = false;
  assert.equal(commitOpenTextEdit({ isEditingText: false }, { annotations: [] }, () => { called = true; }), false);
  assert.equal(called, false);
});

test('the same box reached through another reference is still committed', () => {
  const { state, finish } = editing('', 'typed');
  const doc = { annotations: [{ id: 'b1', type: 'textbox', text: '' }] };
  assert.equal(commitOpenTextEdit(state, doc, finish), true);
});
