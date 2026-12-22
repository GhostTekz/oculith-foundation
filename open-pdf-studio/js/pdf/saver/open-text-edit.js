// A save while a text box, callout or typewriter text is being typed in.
// The text typed so far lives in the editor until the edit is committed;
// a save that started then wrote the box with its text from before the
// edit (empty for a box just drawn), although the app went on showing the
// typed text. The Save button, the save before an in-app update, closing a
// tab and the AI link's save can all start one with the editor open.
// So the save commits the edit first, as clicking away does.

/**
 * Commits the text edit open on `doc`, if any, before it is saved.
 * `finish` is text-editing.js finishTextEditing. Returns whether an edit
 * was committed.
 */
export function commitOpenTextEdit(state, doc, finish) {
  const ann = state?.isEditingText ? state.editingAnnotation : null;
  if (!ann || !doc || !Array.isArray(doc.annotations)) return false;
  const raw = (a) => a?.[Symbol.for('solid-proxy')] ?? a;
  if (!doc.annotations.some((a) => a === ann || raw(a) === raw(ann) || (a?.id != null && a.id === ann.id))) return false;
  finish();
  return true;
}
