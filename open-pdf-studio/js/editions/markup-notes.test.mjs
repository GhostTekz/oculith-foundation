// The edition's notes on the editor's own quantities: a status per markup
// and a refusal to place a table, both '' without a hook.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  markupNoteFrom, tableRefusalFrom, markupNotesOf, markupNote, tablePlacementRefusal, hasMarkupNotes,
  MARKUP_NOTE_MAX, NOTE_TABLES,
} from './markup-notes.js';
import { assertEditionContract } from './contract.js';
import { edition as foundation } from './community.js';

const run = { id: 'a1', type: 'measurePerimeter', measureKind: 'raceway' };
const plain = { id: 'a2', type: 'measureDistance' };
const hooks = {
  note: (markup, { profile }) => (profile === 'lists' && markup.measureKind === 'raceway' ? 'Not in this profile\'s list' : ''),
  refuseTable: (table, { profile }) => (profile === 'lists' && table === 'runSchedule' ? 'This profile has its own list.' : ''),
};

test('without a hook there is no note and no table is refused', () => {
  assert.equal(markupNoteFrom(null, run, { profile: 'lists' }), '');
  assert.equal(tableRefusalFrom(undefined, 'runSchedule', { profile: 'lists' }), '');
  assert.deepEqual(markupNotesOf({}, [run, plain]), []);
  // The editor's own composition has none.
  assert.equal(hasMarkupNotes(), false);
  assert.equal(markupNote(run, { profile: 'quantityTakeoff' }), '');
  assert.equal(tablePlacementRefusal('runSchedule', { profile: 'quantityTakeoff' }), '');
});

test('the hook answers per markup and per profile', () => {
  assert.equal(markupNoteFrom(hooks, run, { profile: 'lists' }), 'Not in this profile\'s list');
  assert.equal(markupNoteFrom(hooks, plain, { profile: 'lists' }), '');
  assert.equal(markupNoteFrom(hooks, run, { profile: 'basic' }), '');
  assert.equal(markupNoteFrom(hooks, null, { profile: 'lists' }), '');
  assert.deepEqual(markupNotesOf(hooks, [run, plain, { ...run, id: 'a3' }], { profile: 'lists' }), ['Not in this profile\'s list']);
});

test('placing a table is refused only for a known table, with the hook\'s sentence', () => {
  assert.deepEqual([...NOTE_TABLES], ['runSchedule']);
  assert.equal(tableRefusalFrom(hooks, 'runSchedule', { profile: 'lists' }), 'This profile has its own list.');
  assert.equal(tableRefusalFrom(hooks, 'runSchedule', { profile: 'basic' }), '');
  assert.equal(tableRefusalFrom({ refuseTable: () => 'no' }, 'legend', { profile: 'lists' }), '');
});

test('a note is one short line; a hook that throws or answers no text gives none', () => {
  const quiet = console.warn;
  console.warn = () => {};
  try {
    assert.equal(markupNoteFrom({ note: () => { throw new Error('x'); } }, run), '');
    assert.equal(tableRefusalFrom({ refuseTable: () => { throw new Error('x'); } }, 'runSchedule'), '', 'a failing hook does not block the table');
  } finally { console.warn = quiet; }
  assert.equal(markupNoteFrom({ note: () => 42 }, run), '');
  assert.equal(markupNoteFrom({ note: () => ' two\nlines ' }, run), 'two lines');
  const long = markupNoteFrom({ note: () => 'x'.repeat(500) }, run);
  assert.equal(long.length, MARKUP_NOTE_MAX);
  assert.ok(long.endsWith('…'));
});

test('the contract takes the hook as functions only', () => {
  const base = { ...foundation };
  assert.ok(assertEditionContract({ ...base, markupNotes: hooks }));
  assert.ok(assertEditionContract({ ...base, markupNotes: { note: hooks.note } }));
  assert.throws(() => assertEditionContract({ ...base, markupNotes: { note: 'text' } }), /markupNotes/);
  assert.throws(() => assertEditionContract({ ...base, markupNotes: { refuseTable: 1 } }), /markupNotes/);
  assert.throws(() => assertEditionContract({ ...base, markupNotes: [] }), /markupNotes/);
});
