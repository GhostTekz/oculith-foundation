// A note or flag (a 'comment' markup) is pressed with Select: the press
// selects it and starts a drag, so it moves like every other markup. Its
// popup opens on release only when the press did not move it.

/** Remember the pressed note and where it was (select-tool onPointerDown). */
export function startCommentPress(state, ann) {
  state._commentPopupPending = { ann, x: ann.x, y: ann.y };
}

/**
 * At release: opens the popup of a note pressed without moving it.
 * @returns {boolean} whether the popup opened
 */
export function commentPopupOnRelease(state, openPopup) {
  const pending = state._commentPopupPending;
  state._commentPopupPending = null;
  if (!pending?.ann) return false;
  const moved = Math.abs((pending.ann.x ?? 0) - (pending.x ?? 0)) > 1e-6
    || Math.abs((pending.ann.y ?? 0) - (pending.y ?? 0)) > 1e-6;
  if (moved) return false;
  openPopup(pending.ann);
  return true;
}
