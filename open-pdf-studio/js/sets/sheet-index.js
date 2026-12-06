// The sheet index of a tablet (components/tablet/TabletSheetIndex.jsx): the
// decisions behind the list, free of Solid and the DOM so node tests them
// (sheet-index.test.mjs).
//
// - Rows: one per page, with the sheet number and title the shared sheet
//   namer gives (sets/sheet-name.js); a page without either shows "Page N".
// - Groups: by discipline, read from the letters a sheet number starts with,
//   when the numbers follow that convention (disciplineOf, groupSheets).
// - Search: digits go to that page first; any text is matched as Go to Sheet
//   matches it (solid/commands/go-to-sheet.js rankSheets), on every row.
// - The list is windowed: only the rows in view exist (layoutItems,
//   windowOf), so 500 sheets cost what 20 do.
// - Recents: the last sheets jumped to or from, newest first (addRecent).

import { rankSheets } from '../solid/commands/go-to-sheet.js';

/**
 * The discipline designators of the U.S. National CAD Standard's sheet
 * identification (the first letter of a sheet number such as "E-201"), in
 * the order the standard lists them. The names are translated in
 * common.json under sheetIndex.discipline.<letter>.
 */
export const DISCIPLINE_LETTERS = Object.freeze(['G', 'H', 'V', 'B', 'C', 'L', 'S', 'A', 'I', 'Q', 'F', 'P', 'D', 'M', 'E', 'W', 'T', 'R', 'X', 'Z', 'O']);

// One or two letters (the discipline, and an optional second letter that
// refines it: "EP", "FA"), an optional hyphen, dot or space, then a digit:
// "E-201", "EP201", "A1.01", "M 001". The same shape Go to Sheet reads from
// a file name.
const SHEET_NUMBER = /^\s*([A-Za-z]{1,2})\s*[-. ]?\s*\d/u;

/**
 * The discipline a sheet number belongs to: { letter, known } with the
 * first letter in upper case and whether the standard names it, or null
 * when the number does not start as a sheet number does ("101", "COVER").
 */
export function disciplineOf(number) {
  const m = SHEET_NUMBER.exec(String(number ?? ''));
  if (!m) return null;
  const letter = m[1][0].toUpperCase();
  return { letter, known: DISCIPLINE_LETTERS.includes(letter) };
}

/** The rows of the index: pages 1..numPages with their number and title ('' when not known). */
export function indexRows(numPages, partsOf = null) {
  const rows = [];
  const n = Math.max(0, Number(numPages) || 0);
  for (let page = 1; page <= n; page++) {
    const parts = partsOf ? partsOf(page) : null;
    rows.push({ page, number: String(parts?.number ?? '').trim(), title: String(parts?.title ?? '').trim() });
  }
  return rows;
}

/** Whether a row has a name of its own (else it shows "Page N"). */
export const isNamed = (row) => !!(row && (row.number || row.title));

/** Group key of the sheets whose number names no discipline. */
export const OTHER_GROUP = 'other';

/**
 * The rows by discipline: { grouped, groups: [{ key, letter, known, rows }] }.
 * Grouped only when the sheet numbers allow it: more than half of the pages
 * have a number that starts as a sheet number does, and that gives at least
 * two groups. Groups come in the order their first sheet has in the
 * document, each with its sheets in page order; the sheets without a
 * discipline form the last group (key OTHER_GROUP). Otherwise one flat
 * group in page order.
 */
export function groupSheets(rows) {
  const list = rows || [];
  const by = new Map();
  const other = [];
  let conforming = 0;
  for (const row of list) {
    const d = disciplineOf(row.number);
    if (!d) { other.push(row); continue; }
    conforming++;
    if (!by.has(d.letter)) by.set(d.letter, { key: d.letter, letter: d.letter, known: d.known, rows: [] });
    by.get(d.letter).rows.push(row);
  }
  const groups = [...by.values()];
  if (other.length) groups.push({ key: OTHER_GROUP, letter: '', known: false, rows: other });
  if (conforming * 2 <= list.length || groups.length < 2) {
    return { grouped: false, groups: list.length ? [{ key: '', letter: '', known: false, rows: list }] : [] };
  }
  return { grouped: true, groups };
}

/**
 * The rows that match `query`, best first; null for an empty query (no
 * filter). Digits alone are a page number first: that page leads the list
 * when it exists, then the sheets whose number or title match. Text matches
 * as in Go to Sheet: "e2", "E 2" and "E-2" all find E-201, "201" finds it by
 * its digits, title words find it by title.
 */
export function filterSheets(rows, query) {
  const q = String(query ?? '').trim();
  if (!q) return null;
  const ranked = rankSheets(rows || [], q, Infinity);
  if (/^\d+$/u.test(q)) {
    const page = Number(q);
    const hit = page >= 1 && page <= (rows || []).length ? rows[page - 1] : null;
    if (hit) return [hit, ...ranked.filter((r) => r !== hit)];
  }
  return ranked;
}

/** Row and group-header heights in dp: 56 and 48; glove mode 80 for both; scaled with the interface text. */
export function rowMetrics({ glove = false, textScale = 1 } = {}) {
  const scale = Math.max(1, Number(textScale) || 1);
  return {
    row: Math.round((glove ? 80 : 56) * scale),
    header: Math.round((glove ? 80 : 48) * scale),
  };
}

/**
 * The list as laid out: { items, height }. Each item is a header
 * ({ type: 'header', group, count, collapsed }) or a sheet ({ type: 'sheet',
 * row }), with its `top` and `height` in px. A flat list has no headers; a
 * collapsed group keeps its header only.
 */
export function layoutItems(groups, { grouped = true, collapsed = new Set(), row = 56, header = 48 } = {}) {
  const items = [];
  let top = 0;
  for (const g of groups || []) {
    const folded = grouped && collapsed.has(g.key);
    if (grouped) {
      items.push({ type: 'header', key: `h:${g.key}`, group: g, count: g.rows.length, collapsed: folded, top, height: header });
      top += header;
    }
    if (folded) continue;
    for (const r of g.rows) {
      items.push({ type: 'sheet', key: `p:${r.page}`, row: r, group: g, top, height: row });
      top += row;
    }
  }
  return { items, height: top };
}

/** The same for a flat list of rows (search results). */
export function layoutRows(rows, { row = 56 } = {}) {
  const items = (rows || []).map((r, i) => ({ type: 'sheet', key: `p:${r.page}`, row: r, group: null, top: i * row, height: row }));
  return { items, height: items.length * row };
}

/** Index of the last item whose top is at or above `y` (0 for an empty list). */
function itemAt(items, y) {
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (items[mid].top <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/**
 * The items to render for a scroll position: { start, end } (end exclusive),
 * with `overscan` px above and below the view.
 */
export function windowOf(items, scrollTop, viewHeight, overscan = 240) {
  if (!items?.length) return { start: 0, end: 0 };
  const start = itemAt(items, Math.max(0, scrollTop - overscan));
  const end = itemAt(items, Math.max(0, scrollTop + Math.max(0, viewHeight) + overscan)) + 1;
  return { start, end: Math.min(items.length, Math.max(end, start + 1)) };
}

/** The group header that leads the view at `scrollTop` (for the header kept at the top), or null. */
export function leadingHeader(items, scrollTop) {
  if (!items?.length) return null;
  for (let i = itemAt(items, Math.max(0, scrollTop)); i >= 0; i--) {
    if (items[i].type === 'header') return items[i];
  }
  return null;
}

/** The scroll position that puts page `page` in the middle of the view, or null when it is not in the list. */
export function scrollTopFor(items, page, viewHeight, totalHeight) {
  const item = (items || []).find((it) => it.type === 'sheet' && it.row.page === page);
  if (!item) return null;
  const max = Math.max(0, totalHeight - viewHeight);
  return Math.min(max, Math.max(0, Math.round(item.top - (viewHeight - item.height) / 2)));
}

// ── Recents ─────────────────────────────────────────────────────────────────

/** Recents kept per drawing. */
export const RECENTS_KEPT = 8;
/** Recents shown at the top of the index (the sheet on screen is left out). */
export const RECENTS_SHOWN = 6;

/**
 * `list` with `page` put first: [{ page, name }], newest first, no page
 * twice, at most `max`. `name` is the sheet's number and title when it was
 * visited ('' unnamed): a recent whose page has another name later is no
 * longer that sheet and is dropped (currentRecents).
 */
export function addRecent(list, page, name = '', max = RECENTS_KEPT) {
  const p = Number(page);
  if (!Number.isInteger(p) || p < 1) return list || [];
  return [{ page: p, name: String(name || '') }, ...(list || []).filter((r) => r.page !== p)].slice(0, max);
}

/** The name a row is remembered by. */
export const recentName = (row) => [row?.number, row?.title].filter(Boolean).join(' ');

/**
 * The recents to show: those whose page still exists and still carries the
 * name it had, without the sheet on screen, as rows of `rows`.
 */
export function currentRecents(list, rows, currentPage, max = RECENTS_SHOWN) {
  const out = [];
  for (const r of list || []) {
    const row = (rows || [])[r.page - 1];
    if (!row || r.page === currentPage || recentName(row) !== (r.name || '')) continue;
    out.push(row);
    if (out.length >= max) break;
  }
  return out;
}

/** Stored recents read back: only well-formed entries. */
export function parseRecents(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((r) => r && Number.isInteger(r.page) && r.page >= 1)
    .map((r) => ({ page: r.page, name: typeof r.name === 'string' ? r.name : '' })).slice(0, RECENTS_KEPT);
}
