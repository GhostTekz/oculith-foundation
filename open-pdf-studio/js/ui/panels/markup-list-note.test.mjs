// Markups List: the note an edition puts on a markup for the workspace
// profile in use (editions/markup-notes.js) is on the markup's row, follows
// the profile, and is absent for every other markup and profile.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();

// An edition with one profile of its own, in which hand-drawn runs are not
// part of that profile's own list. Installed before the editor reads it.
const { edition: foundation } = await import('../../editions/community.js');
const NOTE = 'Not in this profile\'s list';
globalThis.__ocudrawEdition = {
  ...foundation,
  id: 'test-lists',
  profiles: [{ id: 'lists', label: 'Lists', base: 'quantityTakeoff' }],
  markupNotes: {
    note: (markup, { profile }) => (profile === 'lists' && markup.measureKind === 'raceway' ? NOTE : ''),
  },
};

const { state } = await import('../../core/state.js');
const { list, store, showList } = await import('./annotations-list.testhulp.mjs');
const { applyProfile, activeProfile } = await import('../../solid/stores/workspaceLayout.js');

function openDoc() {
  const doc = { id: `notes-${Math.random()}`, currentPage: 1, viewMode: 'single', annotations: [], selectedAnnotations: [] };
  doc.annotations.push(
    { id: 'run', type: 'measurePerimeter', measureKind: 'raceway', page: 1, points: [{ x: 0, y: 0 }, { x: 72, y: 0 }], author: 'A', createdAt: '2026-10-01T00:00:00Z' },
    { id: 'len', type: 'measureDistance', page: 1, startX: 0, startY: 0, endX: 72, endY: 0, author: 'A', createdAt: '2026-10-01T00:00:00Z' },
    { id: 'box', type: 'box', page: 1, x: 0, y: 0, width: 5, height: 5, author: 'A', createdAt: '2026-10-01T00:00:00Z' },
  );
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  store.setSearchQuery('');
  return doc;
}
// A profile lays the panels out again: show the list after choosing it.
function useProfile(id) {
  applyProfile(id, { persist: false });
  showList();
  list.updateAnnotationsList();
}
const notes = () => Object.fromEntries(store.items().filter((item) => !item.isHeader).map((r) => [r.id, r.note]));

test('in the profile the edition names, the run\'s row carries the note; other rows do not', () => {
  showList();
  openDoc();
  useProfile('lists');
  assert.equal(activeProfile(), 'lists');
  assert.deepEqual(notes(), { run: NOTE, len: '', box: '' });
});

test('the note follows the profile: gone in a built-in profile, back in the edition\'s', () => {
  showList();
  openDoc();
  useProfile('quantityTakeoff');
  assert.deepEqual(notes(), { run: '', len: '', box: '' });
  useProfile('lists');
  assert.equal(notes().run, NOTE);
});

test('a markup that stops being a run loses its note on the next build', () => {
  showList();
  const doc = openDoc();
  useProfile('lists');
  assert.equal(notes().run, NOTE);
  delete doc.annotations[0].measureKind;
  list.updateAnnotationsList();
  assert.equal(notes().run, '');
});
