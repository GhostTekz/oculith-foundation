// What a combo field (PrefComboBox.jsx) shows once a value is given (Enter or
// leaving the field). With `showStored` it is the value as stored, read back
// from the field's source: opacity keeps whole percent, so a typed 12.5 is
// stored as 12 % and the field reads 12, never the 12.5 that was not kept.
// Without it, or while the source has no single value, the typed value.
export function shownAfterCommit(typed, stored, showStored) {
  if (!showStored) return typed;
  return stored === undefined || stored === null || stored === 'mixed' || stored === '' ? typed : stored;
}
