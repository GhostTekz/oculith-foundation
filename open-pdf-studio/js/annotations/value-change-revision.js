// Bumped whenever a recalculated-value record (value-change.js) is added,
// acknowledged, or brought back by undo, and when markups arrive: the
// document's bar, the schedule and the Markups List recount on it instead
// of following every markup. On its own so the history can bump it without
// taking in what the notices need.

import { createSignal } from 'solid-js';

const [revision, setRevision] = createSignal(0);

export const valueChangeRevision = revision;

export function noteValueChanges() {
  setRevision((n) => n + 1);
}
