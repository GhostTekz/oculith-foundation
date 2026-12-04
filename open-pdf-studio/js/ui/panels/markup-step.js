// Stepping through the Markups List (docs/reference/editor/markups-list.md):
// the arrow keys on a row and the list's Previous/Next buttons go to the
// markup row before or after the current one, in list order. The current
// markup is the document's selection (one source of truth); the list rows
// only show it.

/** A row that stands for one markup (not a header, group, reply or reply box). */
export function isMarkupRow(row) {
  return !!row && !row.isHeader && !row.isMarkupGroup && !row.isReply && !row.isReplyInput;
}

/**
 * Index of the markup row `step` (1 or -1) from the row of `currentId`.
 * With no current row (nothing selected, or its row filtered out), Next
 * goes to the first markup row and Previous to the last. -1 at either end
 * or when the list has no markup rows.
 * @param {object[]} rows visible rows, top to bottom
 * @param {string|number|null} currentId
 * @param {1|-1} step
 * @returns {number}
 */
export function stepMarkupRowIndex(rows, currentId, step) {
  if (!Array.isArray(rows) || !rows.length) return -1;
  const dir = step < 0 ? -1 : 1;
  const current = currentId == null ? -1
    : rows.findIndex((row) => isMarkupRow(row) && String(row.id) === String(currentId));
  let i = current < 0 ? (dir > 0 ? 0 : rows.length - 1) : current + dir;
  while (i >= 0 && i < rows.length && !isMarkupRow(rows[i])) i += dir;
  return i >= 0 && i < rows.length ? i : -1;
}

/**
 * The nearest page after (`step` 1) or before (-1) `page` that has a markup
 * shown on the page, or null. With the list on the sheet on screen, Next
 * at the last row goes on there.
 * @param {{page?: number, hidden?: boolean}[]} annotations
 * @param {number} page
 * @param {1|-1} step
 * @returns {number|null}
 */
export function nextMarkupPage(annotations, page, step) {
  let best = null;
  for (const a of annotations || []) {
    if (!a || a.hidden || !(a.page > 0)) continue;
    if (step > 0 ? a.page > page && (best == null || a.page < best) : a.page < page && (best == null || a.page > best)) best = a.page;
  }
  return best;
}
