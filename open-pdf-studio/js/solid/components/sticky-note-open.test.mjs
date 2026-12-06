// An open note on a tablet leaves the drawing live (StickyNotePopup.jsx,
// stores/stickyNotePopupStore.js, js/input/pen-touch-input.js): no layer
// over the sheet, the note being typed is known to the input layer, and the
// note follows its place when the sheet pans or zooms.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const popup = read('./StickyNotePopup.jsx');

// The store's bookkeeping of the note being typed, without Solid.
function registry() {
  const src = read('../stores/stickyNotePopupStore.js');
  const part = src.slice(src.indexOf('let typing = null;'))
    .replace(/export function/g, 'function');
  return new Function(`${part}; return { setTypingNote, clearTypingNote, typingNote, closeTypingNote };`)();
}

test('the note being typed: set on focus, cleared on blur, closed once', () => {
  const r = registry();
  assert.equal(r.typingNote(), null);
  assert.equal(r.closeTypingNote(), false, 'nothing to end');
  let closed = 0;
  r.setTypingNote('n1', () => { closed += 1; });
  assert.equal(r.typingNote(), 'n1');
  r.clearTypingNote('other');
  assert.equal(r.typingNote(), 'n1', 'another note losing the focus changes nothing');
  assert.equal(r.closeTypingNote(), true);
  assert.equal(closed, 1);
  assert.equal(r.typingNote(), null);
  assert.equal(r.closeTypingNote(), false, 'a second tap finds no note to end');
  r.setTypingNote('n2', () => {});
  r.clearTypingNote('n2');
  assert.equal(r.typingNote(), null);
});

test('no layer lies over the drawing while a note is open', () => {
  assert.doesNotMatch(popup, /sticky-popup-scrim/);
  assert.doesNotMatch(read('../../../styles/text-entry.css'), /\.sticky-popup-scrim\s*\{/);
  assert.doesNotMatch(read('../../../styles/dialogs.css'), /\.sticky-popup-scrim/);
});

test('a tablet note tells the input layer while it has the focus, and never on the desktop', () => {
  const part = popup.slice(popup.indexOf('const noteId = props.entry.annotationId;') - 40, popup.indexOf('const accentColor'));
  assert.match(part, /if \(tablet\) \{\s*const noteId = props\.entry\.annotationId;/);
  assert.match(part, /if \(focused\(\)\) setTypingNote\(noteId, handleClose\);\s*else clearTypingNote\(noteId\);/);
  assert.match(part, /onCleanup\(\(\) => \{[\s\S]*clearTypingNote\(noteId\);/);
  // A press on a bar or a pane ends the note being typed; its own menu does not.
  assert.match(part, /if \(!focused\(\) \|\| !popupRef \|\| popupRef\.contains\(e\.target\)\) return;/);
  // What was pressed goes along: a field that takes typing keeps the keyboard (mobile/soft-keyboard.js).
  assert.match(part, /closest\?\.\('\.context-menu'\)\) return;\s*handleClose\(e\.target\);/);
  assert.match(part, /document\.addEventListener\('pointerdown', onOutsidePress, true\);/);
});

test('a tablet note follows its place on the sheet by as much as the place moved', () => {
  const part = popup.slice(popup.indexOf('let frame = requestAnimationFrame(function follow() {') - 60, popup.indexOf('// Sync active state'));
  assert.match(part, /if \(tablet\) \{\s*let last = null;/);
  assert.match(part, /if \(!at \|\| dragging\(\) \|\| rebase\) \{ last = at; rebase = false; return; \}/);
  assert.match(part, /setLocalPos\(\(p\) => \(\{ x: p\.x \+ dx, y: p\.y \+ dy \}\)\);/);
  assert.doesNotMatch(part, /updatePopupPosition|popupX =|popupY =/, 'the place stored with the note is not written');
  assert.match(part, /onCleanup\(\(\) => cancelAnimationFrame\(frame\)\);/);
});
