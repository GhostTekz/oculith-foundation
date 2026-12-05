// The tablet Markups list (solid/components/tablet/TabletMarkupsPane.jsx):
// the decisions, without Solid or the DOM, so the node tests cover them.
//
// - Where it docks follows the window width, not the orientation: 840 dp and
//   wider a side pane that pushes the drawing aside; 600-839 dp a pane
//   docked under the drawing; narrower an overlay sheet.
// - Sizes snap: hidden, 30 % (a side pane at least 320 dp wide) and 50 %.
//   A tap on the handle or the header's size button steps through them; a
//   drag ends on the nearest. The size is remembered per dock.
// - Density: 72 / 56 (default) / 44 / 32 dp rows, chosen with - and +;
//   glove mode keeps the 72 dp rows.
// - Columns fit the pane's width by priority (label, value, author and date,
//   status, sheet), so nothing scrolls sideways; the sheet column goes while
//   the list is grouped by sheet, whose headers name it.
// - Rows are grouped by sheet (collapsible, with counts), filtered by chips
//   (type, sheet, has photo, status) and a search, and sorted.

import { COMPACT_MAX_DP, EXPANDED_MIN_DP, paneDock } from '../../core/window-class.js';
import { AMBIGUOUS_MARK, hasAmbiguousMark } from '../../annotations/ambiguous-mark.js';

// The docks follow the window size classes (core/window-class.js).
export const DOCK_SIDE_MIN_DP = EXPANDED_MIN_DP;
export const DOCK_BOTTOM_MIN_DP = COMPACT_MAX_DP;
export const SIDE_MIN_DP = 320;
export const BOTTOM_MIN_DP = 200;
export const SNAPS = Object.freeze([0, 0.3, 0.5]);

export const DENSITIES = Object.freeze([
  Object.freeze({ id: 'comfortable', row: 72, lines: 2, font: 16 }),
  Object.freeze({ id: 'default', row: 56, lines: 2, font: 16 }),
  Object.freeze({ id: 'compact', row: 44, lines: 1, font: 15 }),
  Object.freeze({ id: 'dense', row: 32, lines: 1, font: 14 }),
]);
export const DEFAULT_DENSITY = 1;

/** The dock for a window `width` in dp: 'side', 'bottom' or 'sheet'. */
export function dockMode(width) {
  return paneDock(width);
}

/** The pane's size in px for snap `snap` (a fraction) of the window side `total`. */
export function snapSize(snap, total, mode) {
  if (!(snap > 0)) return 0;
  const min = mode === 'side' ? SIDE_MIN_DP : BOTTOM_MIN_DP;
  return Math.round(Math.min(total * 0.5 > min ? Math.max(total * snap, min) : total * 0.5, total));
}

/** Rows the pane under the drawing shows at its smallest size. */
export const BOTTOM_MIN_ROWS = 3;

/**
 * The pane under the drawing at snap size `base` px, grown so that its
 * header, search, chips and group heading (`chrome` px) leave room for at
 * least BOTTOM_MIN_ROWS rows of `row` px; never more than 85 % of the window
 * side `total`, so the drawing stays in view (pure; tested).
 */
export function bottomSizeWithRows(base, total, chrome, row, rows = BOTTOM_MIN_ROWS) {
  if (!(base > 0)) return 0;
  const need = chrome > 0 && row > 0 ? Math.ceil(chrome + rows * row) : 0;
  return Math.round(Math.min(Math.max(base, need), total * 0.85));
}

/** The next snap a tap steps to: 30 % → 50 % → hidden → 30 %. */
export function nextSnap(snap) {
  const i = SNAPS.indexOf(snap);
  return i < 0 ? SNAPS[1] : SNAPS[(i + 1) % SNAPS.length];
}

/** The snap nearest to a dragged size of `px` out of `total`. */
export function snapForSize(px, total, mode) {
  let best = SNAPS[0];
  let bestD = Infinity;
  for (const s of SNAPS) {
    const d = Math.abs(snapSize(s, total, mode) - px);
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

/** The density index after a - (step -1, smaller rows... ) or + step, held in range; glove keeps 0. */
export function stepDensity(index, step, glove = false) {
  if (glove) return 0;
  const n = DENSITIES.length;
  return Math.max(0, Math.min(n - 1, (Number.isInteger(index) ? index : DEFAULT_DENSITY) + step));
}

export function densityOf(index, glove = false) {
  return DENSITIES[glove ? 0 : Math.max(0, Math.min(DENSITIES.length - 1, Number.isInteger(index) ? index : DEFAULT_DENSITY))];
}

// The columns after the label, by priority, with the width (dp) each needs.
export const COLUMN_PRIORITY = Object.freeze(['value', 'author', 'date', 'status', 'sheet']);
const COLUMN_WIDTH = Object.freeze({ value: 72, author: 96, date: 92, status: 88, sheet: 72 });
// Icon and swatch (32), the photo badge (32), the row's detail button (48), padding and gaps (20).
const FIXED_DP = 32 + 32 + 48 + 20;
export const LABEL_MIN_DP = 112;

/**
 * Which columns show in a pane `width` dp wide: { shown, hidden }. `chosen`
 * are the columns the user wants (column chooser), `groupedBySheet` drops
 * the sheet column, `dense` keeps only the value and the sheet. `textScale`
 * (the interface text size, 1 = 100 %) widens the text columns and the
 * label with the text (tablet.css scales their widths alike).
 */
export function fitColumns(width, { chosen = COLUMN_PRIORITY, groupedBySheet = true, dense = false, textScale = 1 } = {}) {
  const k = Number.isFinite(textScale) && textScale > 0 ? textScale : 1;
  let room = width - FIXED_DP - LABEL_MIN_DP * k;
  const wanted = COLUMN_PRIORITY.filter((c) => chosen.includes(c)
    && !(c === 'sheet' && groupedBySheet) && !(dense && !['value', 'sheet'].includes(c)));
  const shown = [];
  const hidden = [];
  for (const c of wanted) {
    const need = COLUMN_WIDTH[c] * k;
    if (need <= room) { shown.push(c); room -= need; } else hidden.push(c);
  }
  return { shown, hidden };
}

const MEASURE_TYPES = new Set(['measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle', 'measurePolylength',
  'measureVolume', 'measureRadius', 'measureDiameter', 'measureArcLength']);

/** A markup's measured value as shown ('' when it has none). */
export function markupValue(ann) {
  if (!ann) return '';
  if (typeof ann.measureText === 'string' && ann.measureText.trim()) return ann.measureText.trim();
  if (MEASURE_TYPES.has(ann.type) && Number.isFinite(ann.measureValue)) return `${ann.measureValue} ${ann.measureUnit || ''}`.trim();
  if (ann.type === 'count' && Array.isArray(ann.points)) return String(ann.points.length);
  return '';
}

/** Whether a stored label carries the ambiguity marker (annotations/ambiguous-mark.js). */
export function labelMarkedAmbiguous(ann) {
  return hasAmbiguousMark(ann);
}

/**
 * The list rows of `annotations` (pure): one per markup, with what the row
 * shows. `labelOf(ann)` gives the type's name, `sheetOf(page)` the sheet's
 * label, `statusOf(ann)` the status ('' when none), `ambiguousOf(ann)`
 * whether its value crosses scales with none chosen (the value then ends in
 * the marker, also for a label saved before the marker existed).
 */
export function markupRows(annotations, { labelOf = (a) => a.type, sheetOf = (p) => String(p), statusOf = (a) => a.status || '',
  ambiguousOf = labelMarkedAmbiguous } = {}) {
  return (annotations || []).filter((a) => a && a.id != null && !a.parentId).map((a) => {
    const typeLabel = labelOf(a);
    const ambiguous = MEASURE_TYPES.has(a.type) && !!ambiguousOf(a);
    const shown = markupValue(a);
    const value = ambiguous && shown && !shown.endsWith(` ${AMBIGUOUS_MARK}`) ? `${shown} ${AMBIGUOUS_MARK}` : shown;
    const text = typeof a.text === 'string' ? a.text.replace(/\s+/gu, ' ').trim() : '';
    return {
      id: a.id,
      type: a.issue?.look === 'photo' ? 'photoPin' : a.type,
      typeLabel,
      label: a.subject || (text ? text.slice(0, 80) : '') || typeLabel,
      text: text.slice(0, 500),
      page: a.page || 1,
      sheet: sheetOf(a.page || 1),
      value,
      ...(ambiguous ? { ambiguous: true } : {}),
      author: a.author || '',
      date: a.modifiedAt || a.createdAt || '',
      color: a.color || a.strokeColor || '#000000',
      photos: Array.isArray(a.capturePhotos) ? a.capturePhotos.length : 0,
      status: statusOf(a),
    };
  });
}

/** Rows that pass the chips and the search. */
export function filterRows(rows, { types = null, sheets = null, hasPhoto = false, statuses = null, query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return rows.filter((r) => (!types?.size || types.has(r.type))
    && (!sheets?.size || sheets.has(r.page))
    && (!hasPhoto || r.photos > 0)
    && (!statuses?.size || statuses.has(r.status || 'none'))
    && (!q || [r.label, r.typeLabel, r.sheet, r.value, r.author].some((t) => String(t || '').toLowerCase().includes(q))));
}

const SORTS = {
  order: () => 0,
  label: (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }),
  type: (a, b) => a.typeLabel.localeCompare(b.typeLabel),
  value: (a, b) => (parseFloat(a.value) || 0) - (parseFloat(b.value) || 0),
  author: (a, b) => a.author.localeCompare(b.author),
  date: (a, b) => String(a.date).localeCompare(String(b.date)),
};
export const SORT_KEYS = Object.freeze(Object.keys(SORTS));

/** Groups of rows by sheet, in sheet order: [{ page, sheet, count, rows }]; each group sorted. */
export function groupBySheet(rows, { sort = 'order', descending = false } = {}) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.page)) by.set(r.page, []);
    by.get(r.page).push(r);
  }
  const cmp = SORTS[sort] || SORTS.order;
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([page, list]) => {
    const sorted = sort === 'order' ? list : [...list].sort((x, y) => (descending ? -1 : 1) * cmp(x, y));
    return { page, sheet: list[0].sheet, count: list.length, rows: sorted };
  });
}

/** A middle ellipsis: keeps the end (a sheet suffix) of a long label visible. */
export function middleEllipsis(text, max = 40) {
  const s = String(text || '');
  if (s.length <= max) return s;
  const head = Math.ceil((max - 1) * 0.6);
  return `${s.slice(0, head)}…${s.slice(s.length - (max - 1 - head))}`;
}

/** The chip options present in `rows`: types, sheets, statuses, and whether any has a photo. */
export function chipOptions(rows) {
  const types = new Map();
  const sheets = new Map();
  const statuses = new Set();
  let photos = 0;
  for (const r of rows) {
    if (!types.has(r.type)) types.set(r.type, r.typeLabel);
    if (!sheets.has(r.page)) sheets.set(r.page, r.sheet);
    if (r.status) statuses.add(r.status);
    if (r.photos) photos++;
  }
  return {
    types: [...types.entries()].map(([id, label]) => ({ id, label })),
    sheets: [...sheets.entries()].sort((a, b) => a[0] - b[0]).map(([id, label]) => ({ id, label })),
    statuses: [...statuses],
    photos,
  };
}

/** A row's spoken label (TalkBack): "Cloud, Relocate panel, 12 ft 6 in, sheet E-201, 2 photos". */
export function rowSpeech(r, photosWord = (n) => `${n} photo${n === 1 ? '' : 's'}`, sheetWord = 'sheet', ambiguousWord = 'scale unclear') {
  const value = r.ambiguous ? `${String(r.value).replace(/\s*\(\?\)$/u, '')}, ${ambiguousWord}` : r.value;
  return [r.typeLabel, r.label !== r.typeLabel ? r.label : '', value, `${sheetWord} ${r.sheet}`, r.photos ? photosWord(r.photos) : '']
    .filter(Boolean).join(', ');
}
