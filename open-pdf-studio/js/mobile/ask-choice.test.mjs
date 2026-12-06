// Two questions asked at once (two exports of the same drawing): the second
// waits for the first answer and is then shown; neither is dropped.

import assert from 'node:assert/strict';
import test from 'node:test';

const { askChoice } = await import('./ask-choice.js');
const { getDialogs, closeDialog } = await import('../solid/stores/dialogStore.js');

const tick = () => new Promise((r) => setTimeout(r, 0));
const choiceDialogs = () => getDialogs().filter((d) => d.name === 'choice');
// As ChoiceDialog.jsx answers: the dialog closes, then the promise resolves.
function answer(id) {
  const [open] = choiceDialogs();
  closeDialog('choice');
  open.data.resolve(id);
}

test('a second question asked while one is open is shown after the first answer, and both are answered', async () => {
  const choices = [{ id: 'save', label: 'Save' }, { id: 'share', label: 'Share' }];
  const first = askChoice({ title: 'Export', message: 'one', choices });
  const second = askChoice({ title: 'Export', message: 'two', choices });
  await tick();
  assert.equal(choiceDialogs().length, 1, 'one choice on screen at a time');
  assert.equal(choiceDialogs()[0].data.message, 'one');
  answer('save');
  assert.equal(await first, 'save');
  await tick();
  assert.equal(choiceDialogs().length, 1, 'the second question is shown now');
  assert.equal(choiceDialogs()[0].data.message, 'two');
  answer('share');
  assert.equal(await second, 'share');
  await tick();
  assert.equal(choiceDialogs().length, 0);
});

test('a question closed without an answer (null) lets the next one through', async () => {
  const first = askChoice({ message: 'a', choices: [{ id: 'x', label: 'X' }] });
  const second = askChoice({ message: 'b', choices: [{ id: 'y', label: 'Y' }] });
  await tick();
  answer(null);
  assert.equal(await first, null);
  await tick();
  assert.equal(choiceDialogs()[0]?.data.message, 'b');
  answer('y');
  assert.equal(await second, 'y');
});
