// The names of the sheets of one drawing: a sheet number and a title per
// page ("E-201", "Lighting Plan Level 2"). Pure rules, no app state.
//
// Where a name comes from, first source that answers:
//   1. the PDF's page labels (/PageLabels), when a label is more than the
//      page's own number;
//   2. the PDF's bookmarks, when one group of them holds about one bookmark
//      per page ("E-201 - LIGHTING PLAN"): sheetBookmarkGroup;
//   3. the file name of a one-sheet file ("E-101 Lighting Plan.pdf");
//   4. the title block, read from a box the operator marks once
//      (title-block-read.js), checked row by row before it is applied;
//   5. typing.
// Sources 4 and 5 are the operator's: once applied they are kept in the PDF
// as source 1 (the number) and source 2 (number and title), or on this
// device (sheet-names-store.js).
//
// A name needs a number. A title without a number is shown where a bookmark
// gives one, but is not written: the bookmark that would carry it could not
// be told apart from any other bookmark when the file is read again.

const MAX_NUMBER = 128; // as cleanPageLabel (page-labels.js)
const MAX_TITLE = 200;

const tidy = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim();

// A sheet number at the start of a file name: a 1-2 letter discipline
// designator, an optional hyphen or dot, digits ("E-101", "EP201",
// "A1.01", "M-001A"), then the title ("E-101 Lighting Plan.pdf").
const SHEET_FILE = /^([A-Z]{1,2}[-.]?\d{1,4}(?:\.\d{1,3})?[A-Z]?)(?:[\s_\-–]+(.*?))?\.pdf$/iu;

/**
 * The sheet a file name gives: `{ number, title }` ("E-101 Lighting
 * Plan.pdf" → E-101, Lighting Plan), or null when it starts with no sheet
 * number. Go to Sheet names the files of a set folder with it.
 */
export function sheetFromFileName(name) {
  const m = SHEET_FILE.exec(String(name || ''));
  return m ? { number: m[1].toUpperCase(), title: String(m[2] || '').trim().replace(/[_]+/gu, ' ') } : null;
}

/** A sheet number as it is kept: one line, trimmed, at most 128 characters. */
export const cleanSheetNumber = (value) => tidy(value).slice(0, MAX_NUMBER);
/** A sheet title as it is kept: one line, trimmed, at most 200 characters. */
export const cleanSheetTitle = (value) => tidy(value).slice(0, MAX_TITLE).trim();

/** Letters and digits of a number, lower case: "E-201" and "e 201" are the same sheet. */
export const sheetNumberKey = (value) => tidy(value).toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A page label that names the page: not blank and not just the page's number. */
export function usableLabel(label, page) {
  const text = cleanSheetNumber(label);
  return text && text !== String(page) ? text : '';
}

// A sheet number at the start of a bookmark: at most 16 characters, letters,
// digits and . - _ / only, ending in a digit with at most two letters after
// it ("E-201", "A1.01", "M-001A", "12"). "E-201-LIGHTING" is not one: where
// the number stops cannot be known, so the whole text is the title.
const NUMBER_TOKEN = /^(?=.{1,16}$)(?:[\p{L}\p{N}][\p{L}\p{N}.\-_/]*)?\p{N}\p{L}{0,2}$/u;
const SEPARATOR = /^[-–—:|]\s*/u;

/**
 * A bookmark's text as a sheet number and title. The first word is the
 * number when it looks like one (NUMBER_TOKEN; a closing ":" or "." is
 * dropped), the rest is the title, without a leading "-", "–", "—", ":" or
 * "|". Otherwise the whole text is the title and the number is empty.
 */
export function parseSheetBookmark(text) {
  const value = tidy(text);
  if (!value) return { number: '', title: '' };
  const space = value.search(/\s/u);
  const first = (space < 0 ? value : value.slice(0, space)).replace(/[:.,;]+$/u, '');
  if (!NUMBER_TOKEN.test(first)) return { number: '', title: cleanSheetTitle(value) };
  const rest = space < 0 ? '' : value.slice(space).trim().replace(SEPARATOR, '');
  return { number: first, title: cleanSheetTitle(rest) };
}

/**
 * A bookmark's text on a page whose number is already known (`label`, the
 * page label): the title is what follows the label; a bookmark that names
 * the same number differently ("E201 - PLAN" under label "E-201") gives its
 * own title; any other text is the title as a whole. `anchored` says
 * whether the text starts with the label.
 */
export function splitBookmarkName(text, label) {
  const value = tidy(text);
  const number = cleanSheetNumber(label);
  if (!number) return { ...parseSheetBookmark(value), anchored: false };
  if (value === number) return { number, title: '', anchored: true };
  if (value.startsWith(number) && /^[\s\-–—:|]/u.test(value.slice(number.length))) {
    return { number, title: cleanSheetTitle(value.slice(number.length).trim().replace(SEPARATOR, '')), anchored: true };
  }
  const own = parseSheetBookmark(value);
  if (own.number && sheetNumberKey(own.number) === sheetNumberKey(number)) return { number, title: own.title, anchored: false };
  return { number, title: cleanSheetTitle(value), anchored: false };
}

/** Of `pageCount` pages, how many a bookmark group must cover to be "about one per page". */
export function bookmarkCoverageNeeded(pageCount) {
  return pageCount <= 1 ? 1 : Math.max(2, Math.ceil(0.8 * pageCount));
}

/**
 * The bookmarks that name the sheets, or null. Bookmarks that share a parent
 * (the top level, or the children of one bookmark) are a group. A group
 * names the sheets when every bookmark in it points at a page of its own,
 * the pages rise in the group's order, and either
 *   (a) it covers at least 80 % of the pages (at least two), or
 *   (b) every bookmark starts with its page's own page label.
 * Of several such groups: one of kind (b) first, then the larger, then the
 * later one in the outline.
 * @param {Array<{id:string,title:string,page:number,parentId:?string,sortOrder?:number}>} bookmarks
 * @param {string[]} labels  usable page labels ('' for none), one per page
 * @returns {{ parentId: ?string, items: object[], anchored: boolean }|null}
 */
export function sheetBookmarkGroup(bookmarks, labels, pageCount) {
  const groups = new Map();
  (bookmarks || []).forEach((bm, order) => {
    if (!bm) return;
    const key = bm.parentId ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ bm, order });
  });
  let best = null;
  let position = 0;
  for (const [parentId, list] of groups) {
    position++;
    const items = list.slice().sort((a, b) => (a.bm.sortOrder || 0) - (b.bm.sortOrder || 0) || a.order - b.order).map((x) => x.bm);
    let rising = true;
    let last = 0;
    for (const bm of items) {
      const page = Number(bm.page);
      if (!Number.isInteger(page) || page < 1 || page > pageCount || page <= last) { rising = false; break; }
      last = page;
    }
    if (!rising || !items.length) continue;
    const anchored = items.every((bm) => {
      const label = usableLabel(labels?.[bm.page - 1], bm.page);
      return !!label && splitBookmarkName(bm.title, label).anchored;
    });
    if (!anchored && items.length < bookmarkCoverageNeeded(pageCount)) continue;
    const candidate = { parentId, items, anchored, position };
    if (!best || Number(candidate.anchored) > Number(best.anchored)
      || (candidate.anchored === best.anchored && (items.length > best.items.length
        || (items.length === best.items.length && position > best.position)))) best = candidate;
  }
  return best ? { parentId: best.parentId, items: best.items, anchored: best.anchored } : null;
}

/**
 * The names a file gives its own pages: `{ numbers, titles }`, one string
 * per page ('' for none), from the page labels, the bookmark group and, for
 * a one-page file, the file name.
 */
export function namesFromDocument({ pageCount, labels = null, bookmarks = null, fileName = '' }) {
  const count = Math.max(0, Number(pageCount) || 0);
  const numbers = Array.from({ length: count }, (_, i) => usableLabel(labels?.[i], i + 1));
  const titles = new Array(count).fill('');
  const group = sheetBookmarkGroup(bookmarks, numbers, count);
  for (const bm of group?.items || []) {
    const i = bm.page - 1;
    const name = splitBookmarkName(bm.title, numbers[i]);
    if (!numbers[i]) numbers[i] = usableLabel(name.number, bm.page);
    // "12 Site plan" on page 12: the number is the page's own, the title stands.
    titles[i] = name.title;
  }
  if (count === 1 && !numbers[0] && !titles[0]) {
    const sheet = sheetFromFileName(fileName);
    if (sheet) { numbers[0] = cleanSheetNumber(sheet.number); titles[0] = cleanSheetTitle(sheet.title); }
  }
  return { numbers, titles };
}

/** How many pages have neither a number nor a title. */
export function unnamedCount(names, pageCount) {
  let n = 0;
  for (let i = 0; i < pageCount; i++) if (!names?.numbers?.[i] && !names?.titles?.[i]) n++;
  return n;
}

/** A set of more than this many pages is offered naming when it has no names. */
export const NAMING_PROMPT_MIN_PAGES = 5;

/**
 * Whether to offer naming when a drawing opens: more than five pages, more
 * than half of them without a name, and not answered "Not now" before.
 * `{ offer, unnamed }`.
 */
export function namingPrompt({ pageCount, names, dismissed = false }) {
  const unnamed = unnamedCount(names, pageCount);
  return { offer: !dismissed && pageCount > NAMING_PROMPT_MIN_PAGES && unnamed * 2 > pageCount, unnamed };
}

// ── The review list ─────────────────────────────────────────────────────────

/** Why a row needs the operator, in the order they are shown. */
export const ROW_FLAGS = Object.freeze(['noText', 'layout', 'unread', 'empty', 'duplicate', 'edge', 'mixed']);

/**
 * The flags of every row of the review list, as it stands now. A row is
 * `{ page, number, title, reason?, doubt?, edited? }`:
 *   reason  why the read gave nothing: 'noText' (a page without text, a
 *           scan), 'layout' (no marked title block fits the page), 'unread'
 *           (the page could not be read);
 *   doubt   a read that may be wrong: 'edge' (text crosses the box edge),
 *           'mixed' (text in several directions in the box).
 * A row the operator typed in (`edited`) drops `reason` and `doubt`: the
 * name is the operator's now. 'empty' (no number) and 'duplicate' (the
 * number is on another row too, by sheetNumberKey) always follow the text.
 * @returns {string[][]} flags per row
 */
export function reviewFlags(rows) {
  const seen = new Map();
  for (const row of rows || []) {
    const key = sheetNumberKey(row?.number);
    if (key) seen.set(key, (seen.get(key) || 0) + 1);
  }
  return (rows || []).map((row) => {
    const flags = [];
    const number = cleanSheetNumber(row?.number);
    if (!number) {
      if (!row?.edited && row?.reason) flags.push(row.reason);
      flags.push('empty');
      return flags;
    }
    if (seen.get(sheetNumberKey(number)) > 1) flags.push('duplicate');
    if (!row.edited && row.doubt) flags.push(row.doubt);
    return flags;
  });
}

/** `{ total, named, need }`: rows with a number and no flag, and the rest. */
export function reviewCounts(rows) {
  const flags = reviewFlags(rows);
  const need = flags.filter((f) => f.length > 0).length;
  return { total: flags.length, named: flags.length - need, need };
}

/**
 * What Apply keeps of the review list: `{ numbers, titles }`, one per page.
 * A title is kept only with a number.
 */
export function namesFromRows(rows, pageCount) {
  const numbers = new Array(pageCount).fill('');
  const titles = new Array(pageCount).fill('');
  for (const row of rows || []) {
    const i = Number(row?.page) - 1;
    if (!(i >= 0 && i < pageCount)) continue;
    numbers[i] = cleanSheetNumber(row.number);
    titles[i] = numbers[i] ? cleanSheetTitle(row.title) : '';
  }
  return { numbers, titles };
}

// ── Kept in the PDF: one bookmark per named sheet ──────────────────────────

/** The bookmark that holds the sheets when the PDF has an outline of its own. */
export const SHEETS_FOLDER_TITLE = 'Sheets';

const sheetBookmark = (page, title, parentId, sortOrder, stamp) => ({
  id: `bm_sheet_${page}_${stamp}`, title, page, top: null, left: null, zoom: null, parentId, expanded: true,
  bold: false, italic: false, color: null, sortOrder, fromPdf: false,
});

/**
 * The document's bookmarks with the sheets' names in them: one bookmark per
 * named page, "number title", in page order.
 * - No bookmarks, or only a flat one-per-page group (sheetBookmarkGroup, no
 *   children anywhere): they are replaced by the sheets' bookmarks.
 * - An outline of its own: it stays as it is, and the sheets go under one
 *   bookmark "Sheets" at its end. When the group that names the sheets today
 *   already sits under a bookmark and has no children, that bookmark is
 *   reused and its children replaced.
 * @param {object[]} existing  the document's bookmarks (flat list)
 * @param {{ numbers: string[], titles: string[] }} names  what Apply keeps
 * @param {string[]} labelsBefore  the usable page labels before Apply
 * @param {string} stamp  makes the new ids unique
 */
export function bookmarksForNames(existing, names, labelsBefore, pageCount, stamp = Date.now().toString(36)) {
  const old = (existing || []).map((bm) => ({ ...bm }));
  const named = [];
  for (let p = 1; p <= pageCount; p++) {
    const number = cleanSheetNumber(names?.numbers?.[p - 1]);
    if (!number) continue;
    named.push({ page: p, title: [number, cleanSheetTitle(names?.titles?.[p - 1])].filter(Boolean).join(' ') });
  }
  const make = (parentId) => named.map((n, i) => sheetBookmark(n.page, n.title, parentId, i, stamp));
  if (!old.length) return make(null);
  const group = sheetBookmarkGroup(old, labelsBefore, pageCount);
  const hasChildren = (ids) => old.some((bm) => bm.parentId != null && ids.has(bm.parentId));
  if (group) {
    const ids = new Set(group.items.map((bm) => bm.id));
    if (group.parentId == null && ids.size === old.length) return make(null);
    if (group.parentId != null && !hasChildren(ids) && old.some((bm) => bm.id === group.parentId)) {
      const kept = old.filter((bm) => !ids.has(bm.id));
      // Nothing named: the folder that held the sheets goes with them.
      if (!named.length) return kept.filter((bm) => bm.id !== group.parentId || kept.some((x) => x.parentId === bm.id));
      return [...kept, ...make(group.parentId)];
    }
  }
  if (!named.length) return old;
  const top = old.filter((bm) => bm.parentId == null);
  const folder = { ...sheetBookmark(0, SHEETS_FOLDER_TITLE, null, Math.max(-1, ...top.map((bm) => bm.sortOrder || 0)) + 1, stamp),
    id: `bm_sheets_${stamp}`, page: named[0].page };
  return [...old, folder, ...make(folder.id)];
}

/** A short signature of names, to tell whether a file's own names changed. */
export function namesSignature(names) {
  const text = JSON.stringify([names?.numbers || [], names?.titles || []]);
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = (Math.imul(b, 31) + c) >>> 0;
  }
  return `${text.length.toString(36)}.${a.toString(36)}.${b.toString(36)}`;
}

/** `list` (one entry per old page) on the pages of `mapping` (old page → new page, null: gone). */
export function remapPageList(list, mapping, newCount) {
  const out = new Array(Math.max(0, newCount)).fill('');
  (list || []).forEach((value, i) => {
    const to = mapping?.[i + 1];
    if (Number.isInteger(to) && to >= 1 && to <= newCount) out[to - 1] = value;
  });
  return out;
}
