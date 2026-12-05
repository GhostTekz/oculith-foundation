// The marker after a measured value whose points lie under different
// scales with none chosen (scale-crossing.js): "1270 (?)". The label on the
// drawing and in the lists carries it; totals and exports keep their value
// columns numeric and say it in a column or note of their own. No imports,
// so every export module (also in a worker) can read it.

export const AMBIGUOUS_MARK = '(?)';
const SUFFIX = ` ${AMBIGUOUS_MARK}`;

/** Whether a label (or a markup's measureText) ends in the marker. */
export function hasAmbiguousMark(textOrMarkup) {
  const text = typeof textOrMarkup === 'string' ? textOrMarkup : textOrMarkup?.measureText;
  return typeof text === 'string' && text.trimEnd().endsWith(SUFFIX);
}

/** A label without the marker (the value as shown). */
export function stripAmbiguousMark(text) {
  const s = String(text ?? '');
  return hasAmbiguousMark(s) ? s.trimEnd().slice(0, -SUFFIX.length).trimEnd() : s;
}

/** A label with the marker (once). */
export function markAmbiguous(text) {
  const s = String(text ?? '');
  return hasAmbiguousMark(s) ? s : `${s}${SUFFIX}`;
}

/** How many of `markups` carry the marker. */
export function ambiguousCount(markups) {
  let n = 0;
  for (const m of markups || []) if (hasAmbiguousMark(m)) n += 1;
  return n;
}

/** The note beside a total that includes unresolved crossings, '' when none. */
export function ambiguousTotalNote(count) {
  if (!(count > 0)) return '';
  return `includes ${count} with unclear scale ${AMBIGUOUS_MARK}`;
}
