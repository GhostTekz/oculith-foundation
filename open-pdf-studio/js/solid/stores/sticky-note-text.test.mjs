// A new note's text reaches the markup through the popup store
// (stickyNotePopupStore.js), as the note popup writes it. The panels read the
// markups raw, so the popup store can be the first store to read a new note.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { $RAW } = await import('solid-js/store');
const { state } = await import('../../core/state.ts');
const { recordAdd, undo } = await import('../../core/undo-manager.js');
const {
  openStickyPopup, getOpenPopups, updatePopupText, updatePopupPosition, closeStickyPopup,
} = await import('./stickyNotePopupStore.js');

function openDocument(count) {
  const annotations = [];
  for (let i = 0; i < count; i++) {
    annotations.push({ id: `box-${i}`, type: 'box', page: 1, x: 10 * i, y: 10, width: 5, height: 5 });
  }
  state.documents = [{
    id: 'note-text-test', filePath: null, pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations,
    selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, measureScale: null,
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

// What addComment (tools/text-editing.js) does with a new note: the plain
// object goes into the document's list and into the popup store, and nothing
// reads it through the document state first.
function addNote(doc, id) {
  const note = { id, type: 'comment', page: 1, x: 100, y: 100, width: 24, height: 24, text: '', popupOpen: true };
  doc.annotations.push(note);
  recordAdd(note);
  openStickyPopup(note);
  return note;
}

const stored = (doc, id) => doc.annotations[$RAW].find((a) => a.id === id);

test('the text typed in a new note is the markup\'s text when the note closes', () => {
  const doc = openDocument(11);
  const note = addNote(doc, 'note-1');
  // The popup reads its markup from the store entry (StickyNotePopup.jsx).
  const entry = getOpenPopups().find((p) => p.annotationId === note.id);
  assert.equal(entry.annotation.text, '');
  updatePopupText(note.id, 'Check');
  updatePopupText(note.id, 'Check clearance X');
  assert.equal(entry.annotation.text, 'Check clearance X', 'the popup shows what was typed');
  updatePopupPosition(note.id, 140, 90);
  closeStickyPopup(note.id);
  assert.equal(getOpenPopups().length, 0);
  const saved = stored(doc, note.id);
  assert.equal(saved.text, 'Check clearance X');
  assert.equal(saved.popupX, 140);
  assert.equal(saved.popupOpen, false);
  assert.equal(doc.annotations.length, 12, 'one markup was added');
  assert.equal(doc.annotations[11].text, 'Check clearance X', 'read through the document state');
});

test('after its note was open, the markup still takes edits through the document state', () => {
  const doc = openDocument(3);
  const note = addNote(doc, 'note-2');
  updatePopupText(note.id, 'first');
  closeStickyPopup(note.id);
  doc.annotations[3].text = 'edited in the panel';
  doc.annotations[3].x = 250;
  assert.equal(stored(doc, note.id).text, 'edited in the panel');
  assert.equal(stored(doc, note.id).x, 250);
});

test('closing a note with changed text can be undone to the text it opened with', async () => {
  const doc = openDocument(1);
  const note = { id: 'note-3', type: 'comment', page: 1, x: 5, y: 5, width: 24, height: 24, text: 'old' };
  doc.annotations.push(note);
  openStickyPopup(note);
  updatePopupText(note.id, 'new');
  closeStickyPopup(note.id);
  assert.equal(stored(doc, note.id).text, 'new');
  await undo();
  assert.equal(doc.annotations.find((a) => a.id === 'note-3').text, 'old');
});
