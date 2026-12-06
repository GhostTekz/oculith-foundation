// "Select more" on a tablet with the pen: a pen tap adds the markup under it
// to the selection, or takes a selected one out, as a finger tap does in that
// mode (pen-touch-input.js tapAt). Before, the pen's press reached the Select
// tool as a plain click and replaced the selection.
//
// The pen's own press and lift are held back and given to the Select tool
// again with Shift (as a Shift+click adds); when the lift left the count as it
// was, the tap was on a selected markup and takes it out.

export function wantsPenSelectMore({ tablet, selectMore, tool, hasDoc }) {
  return !!(tablet && selectMore && hasDoc && (tool === 'select' || tool === 'hand'));
}

const count = (doc) => doc?.selectedAnnotations?.length || 0;

export function penSelectMoreDown(doc, e, redispatch) {
  const pending = { id: e.pointerId, countBefore: count(doc) };
  redispatch(e, 'pointerdown', { shiftKey: true, button: 0, buttons: 1 });
  return pending;
}

export function penSelectMoreUp(pending, doc, e, { redispatch, deselectAt }) {
  redispatch(e, 'pointerup', { shiftKey: true, button: 0, buttons: 0, pressure: 0 });
  if (count(doc) === pending.countBefore) deselectAt(doc, e);
}
