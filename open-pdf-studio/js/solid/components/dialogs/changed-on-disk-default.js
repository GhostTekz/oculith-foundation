// The default choice of the changed-on-disk dialog (ChangedOnDiskDialog.jsx):
// Cancel. It has the focus when the dialog opens, so Enter (and Space) answer
// as Esc and the close button do: nothing is written, nothing is reloaded.
// Pure: the dialog passes its own nodes, node tests pass stand-ins.

/** `data-choice` of the button that has the focus when the dialog opens. */
export const DEFAULT_CHOICE = 'cancel';

/**
 * Give the default button the focus, unless the focus already is on a button
 * of the same footer (the user moved it there with Tab before the dialog had
 * settled). Returns the button that was focused, or null when nothing moved.
 */
export function focusDefaultChoice(footer, active) {
  const button = footer?.querySelector?.(`[data-choice="${DEFAULT_CHOICE}"]`);
  if (!button || button.isConnected === false) return null;
  if (active && footer.contains(active)) return null;
  button.focus();
  return button;
}
