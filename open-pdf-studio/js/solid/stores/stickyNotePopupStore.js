import { createMutable } from 'solid-js/store';
import { recordModify } from '../../core/undo-manager.js';
import { cloneAnnotation } from '../../annotations/factory.js';

// Store: array of open popup entries
// Each entry: { annotationId, annotation, textSnapshot }
// Mutable, like the document state: the first store that reads a markup
// wraps it for every store. A read-only store would wrap a new note's markup
// before the document state does (the panels read the markups raw), and
// every write to it after that, the note's text included, was dropped.
const popups = createMutable([]);

export function openStickyPopup(annotation) {
  if (!annotation) return;

  // Don't open duplicate
  const existing = popups.find(p => p.annotationId === annotation.id);
  if (existing) return;

  annotation.popupOpen = true;

  popups.push({
    annotationId: annotation.id,
    annotation,
    textSnapshot: annotation.text || ''
  });
}

export function closeStickyPopup(annotationId) {
  const entry = popups.find(p => p.annotationId === annotationId);
  if (!entry) return;

  const ann = entry.annotation;
  ann.popupOpen = false;

  // Record undo if text changed
  if (ann.text !== entry.textSnapshot) {
    const oldClone = cloneAnnotation(ann);
    oldClone.text = entry.textSnapshot;
    recordModify(ann.id, oldClone, ann);
  }

  const idx = popups.findIndex(p => p.annotationId === annotationId);
  if (idx !== -1) popups.splice(idx, 1);
}

export function updatePopupText(annotationId, text) {
  const entry = popups.find(p => p.annotationId === annotationId);
  if (!entry) return;
  entry.annotation.text = text;
  entry.annotation.modifiedAt = new Date().toISOString();
}

export function updatePopupPosition(annotationId, x, y) {
  const entry = popups.find(p => p.annotationId === annotationId);
  if (!entry) return;
  entry.annotation.popupX = x;
  entry.annotation.popupY = y;
}

export function closeAllPopups() {
  // Close each popup, recording undo for changed text
  for (const entry of [...popups]) {
    closeStickyPopup(entry.annotationId);
  }
}

export function getOpenPopups() {
  return popups;
}

// The note being typed on a tablet (its popup has the focus). The drawing
// stays live under it: js/input/pen-touch-input.js lets a finger pan and
// zoom, and ends the note on a tap or a pen or mouse press on the drawing.
let typing = null; // { id, close }

/** The popup of note `id` took the focus; `close` ends it, keeping its text. */
export function setTypingNote(id, close) {
  typing = { id, close };
}

/** The popup of note `id` lost the focus or is gone. */
export function clearTypingNote(id) {
  if (typing && typing.id === id) typing = null;
}

/** The id of the note being typed, or null. */
export function typingNote() {
  return typing ? typing.id : null;
}

/** End the note being typed (its text is kept). False when none is. */
export function closeTypingNote() {
  const t = typing;
  if (!t) return false;
  typing = null;
  t.close();
  return true;
}
