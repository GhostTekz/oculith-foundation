// What a key does in the inline text editor (TextEditOverlay.jsx).
//
// Escape ends the edit and keeps what was typed, as a click away, Done
// and the Android back button do. It used to cancel the edit, which threw
// the typed text away without a word: a site note typed into a box just
// drawn was gone at a reflex key. Keeping it is undoable (the edit is one
// undo step); the tablet's Cancel button still discards on purpose.

/** 'commit' | 'fontBold' | 'fontItalic' | 'fontUnderline' | null for a keydown. */
export function editorKeyAction(e) {
  if (!e) return null;
  if (e.key === 'Escape') return 'commit';
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    const k = String(e.key || '').toLowerCase();
    if (k === 'b') return 'fontBold';
    if (k === 'i') return 'fontItalic';
    if (k === 'u') return 'fontUnderline';
  }
  return null;
}
