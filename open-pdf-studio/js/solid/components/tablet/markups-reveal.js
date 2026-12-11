// The tablet Markups list (TabletMarkupsPane.jsx) shows the row of a markup
// selected on the drawing: the row is highlighted and brought into view.
//
// - With several markups selected, the row is the one the tap picked (the
//   document's selectedAnnotation), else the first selected one the list
//   shows.
// - A sheet group folded by the user opens for it, as the desktop list
//   opens a folded section.
// - When the list is opened with a selection, or docks anew, the row is
//   shown then.
// - A markup the chips or the search filter out has no row: nothing moves.
// - It never opens the list, takes the focus or moves the list again while
//   the same markups stay selected.

import { createEffect, on, untrack } from 'solid-js';

/**
 * The row to show for a selection, in the list's groups (folded ones too).
 * @param {Array<{page: number, rows: Array<{id: *}>}>} groups
 * @param {Iterable<*>} selectedIds
 * @param {*} [pickedId] the markup the tap picked
 * @returns {{id: string, page: number}|null}
 */
export function revealRow(groups, selectedIds, pickedId = null) {
  const ids = new Set();
  for (const id of selectedIds || []) if (id != null) ids.add(String(id));
  if (!ids.size || !Array.isArray(groups)) return null;
  const want = pickedId != null && ids.has(String(pickedId)) ? String(pickedId) : null;
  let first = null;
  for (const g of groups) {
    for (const r of g?.rows || []) {
      const id = String(r.id);
      if (!ids.has(id)) continue;
      if (want == null || id === want) return { id, page: g.page };
      first ??= { id, page: g.page };
    }
  }
  return first;
}

/**
 * The key of a selection: changes only when other markups are selected or
 * another one is picked, not when the list is rebuilt.
 * @param {Iterable<*>} selectedIds
 * @param {*} [pickedId]
 * @returns {string}
 */
export function selectionKey(selectedIds, pickedId = null) {
  const ids = [];
  for (const id of selectedIds || []) if (id != null) ids.push(String(id));
  if (!ids.length) return '';
  ids.sort();
  return `${ids.join('\u0000')}\u0001${pickedId ?? ''}`;
}

/**
 * Show the selection's row whenever the selection changes or the list is
 * shown. Call inside the list component (a reactive owner).
 * @param {{
 *   key: () => string,                 selectionKey of the drawing's selection
 *   shown: () => boolean,              whether the list is on screen
 *   target: () => ({id: string, page: number}|null),  read untracked
 *   folded: () => Set<number>,         the folded sheet groups, read untracked
 *   unfold: (page: number) => void,
 *   scrollTo: (id: string) => void,   brings the row into view (no focus)
 * }} hooks
 */
export function revealSelectionRow({ key, shown, target, folded, unfold, scrollTo }) {
  // The drawing sets the selected markups and the picked one in two writes:
  // the row is chosen once both are in (a microtask later).
  let queued = false;
  const reveal = () => {
    queued = false;
    if (!untrack(key) || !untrack(shown)) return;
    const row = untrack(target);
    if (!row) return;
    if (untrack(folded).has(row.page)) unfold(row.page);
    scrollTo(row.id);
  };
  createEffect(on([key, shown], ([k, isShown]) => {
    if (!k || !isShown || queued) return;
    queued = true;
    queueMicrotask(reveal);
  }));
}
