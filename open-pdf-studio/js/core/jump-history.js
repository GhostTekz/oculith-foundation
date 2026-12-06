// Back and Forward on a tablet: one history of jumps, across the open
// drawings. A jump is any move to another sheet that is not a single
// Previous / Next page turn: a pick in the sheet index, Go to Sheet, a link
// followed, a markup row or sheet header tapped, a bookmark, a thumbnail, a
// search hit. Page turns, pans and zoom steps are not recorded, so Back
// returns to the view before the last jump (sheet, zoom and position) and
// does not replay every step in between.
//
// The desktop keeps Previous / Next View as it was (core/view-history.js
// records every page and zoom change per drawing, pdf/link-trail.js the
// jumps between drawings). The tablet reuses the same stack
// (createViewHistory) for one list over all drawings: a view here also names
// its drawing (`doc`, the document's id).
//
// pdf/renderer.js goToPage() calls beginJump() / endJump() round a page
// change that is not a step; pdf/link-trail.js noteLinkJump() reports a jump
// between drawings through noteCrossJump(). createJumpHistory() is pure and
// covered by jump-history.test.mjs.

import { createSignal } from 'solid-js';
import { state } from './state.js';
import { isTabletLayout } from './tablet-layout.js';
import { createViewHistory, captureView, restoreView, isRestoringView, setViewRecording, VIEW_HISTORY_LIMIT } from './view-history.js';

/** A jump reported after the page turn it caused replaces that turn within this time. */
export const AMEND_WINDOW_MS = 5000;

/** The same sheet of the same drawing. */
export function samePlace(a, b) {
  return !!a && !!b && a.doc === b.doc && a.page === b.page;
}

/**
 * Does a page change count as a jump? Not a single Previous / Next turn
 * (`step`), not a change kept out of the history (`skipHistory`: restoring a
 * session), not a move back or forward through the history itself
 * (`restoring`), and not a "change" to the page already shown.
 */
export function countsAsJump({ from, to, step = false, skipHistory = false, restoring = false } = {}) {
  if (step || skipHistory || restoring) return false;
  return Number.isFinite(from) && Number.isFinite(to) && from !== to;
}

/**
 * The jump history. A place is { doc, page, zoom?, x?, y?, mode? }.
 * jump(from, to, { amend, now })  record a jump: the entry Back returns to
 *     becomes `from` (the live view when the jump started), `to` is pushed
 *     and any forward entries are dropped. `amend`: the jump was reported
 *     after its page turn inside the new drawing was recorded on its own;
 *     that record is taken back first.
 * back(live) / forward(live)      move; `live` refreshes the entry being left
 *     when it is of the same drawing. Returns the place to show, or null.
 * keep(alive)                     forget the places of closed drawings.
 */
export function createJumpHistory({ limit = VIEW_HISTORY_LIMIT } = {}) {
  const h = createViewHistory({ limit });
  let last = null;

  const api = {
    get entries() { return h.entries; },
    get index() { return h.index; },
    current: () => h.current(),
    canBack: () => h.canBack(),
    canForward: () => h.canForward(),
    jump(from, to, { amend = false, now = Date.now() } = {}) {
      if (!from || !to || from.doc == null || to.doc == null) return false;
      if (amend && last && samePlace(last.to, to) && last.from.doc === to.doc && from.doc !== to.doc
        && now - last.at < AMEND_WINDOW_MS) {
        h.restore(last.before);
        last = null;
      }
      if (samePlace(from, to)) return false;
      const before = h.snapshot();
      const cur = h.current();
      if (cur && cur.doc === from.doc) {
        // A place without a zoom (reported by file and page only) does not
        // wipe the zoom and position already kept for that same sheet.
        if (!(from.zoom == null && cur.page === from.page)) h.replace(from);
      } else {
        h.visit(from);
      }
      h.visit(to);
      last = { before, from, to, at: now };
      return true;
    },
    back(live) {
      const cur = h.current();
      return h.back(live && cur && live.doc === cur.doc ? live : undefined);
    },
    forward(live) {
      const cur = h.current();
      return h.forward(live && cur && live.doc === cur.doc ? live : undefined);
    },
    keep(alive) {
      const saved = h.snapshot();
      if (saved.entries.every((e) => alive(e.doc))) return false;
      const kept = [];
      let index = -1;
      saved.entries.forEach((e, i) => {
        if (!alive(e.doc)) return;
        // Two neighbours left on the same sheet are one place.
        if (!samePlace(kept[kept.length - 1], e)) kept.push(e);
        if (i <= saved.index) index = kept.length - 1;
      });
      h.restore({ entries: kept, index: kept.length ? Math.max(0, index) : -1 });
      last = null;
      return true;
    },
    clear() { h.clear(); last = null; },
  };
  return api;
}

// ── App integration ─────────────────────────────────────────────────────────

const jumps = createJumpHistory();
const [version, setVersion] = createSignal(0);
const bump = () => setVersion((v) => v + 1);
const listeners = new Set();
let mode = null;
// Jumps that overlap (a second pick while the first sheet still renders) are
// one jump: from where the first started to where the last ended.
let open = null;

/** True on a tablet: Back and Forward follow jumps, not every page and zoom change. */
export function jumpOnlyHistory() {
  if (mode === null) setJumpOnlyHistory(isTabletLayout());
  return mode;
}

/** Switch the tablet history on or off (decided once from the device; tests set it). */
export function setJumpOnlyHistory(on) {
  mode = !!on;
  // The per-drawing record of every page and zoom change is the desktop's.
  setViewRecording(!mode);
  jumps.clear();
  open = null;
}

const activeDoc = () => state.documents?.[state.activeDocumentIndex] || null;
const docById = (id) => (state.documents || []).find((d) => d && d.id === id) || null;

/** Where `doc` is now: its live view when it is on screen, else its page. */
function placeOf(doc) {
  if (!doc?.pdfDoc || doc.id == null) return null;
  if (doc === activeDoc()) {
    const view = captureView(doc);
    if (view) return { doc: doc.id, ...view };
  }
  return { doc: doc.id, page: doc.currentPage || 1 };
}

function prune() {
  const alive = new Set((state.documents || []).map((d) => d?.id));
  return jumps.keep((id) => alive.has(id));
}

function record(from, to, options) {
  if (!jumps.jump(from, to, options)) return false;
  bump();
  for (const fn of listeners) { try { fn(from, to); } catch { /* a listener's own trouble */ } }
  return true;
}

/** Called with (from, to) for every recorded jump (the sheet index keeps its recents by it). */
export function onJump(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Before a page change that counts as a jump: remember the live view. Returns a token for endJump(), or null. */
export function beginJump(doc = activeDoc()) {
  if (!jumpOnlyHistory() || isRestoringView() || doc !== activeDoc()) return null;
  if (open) { open.count++; return open; }
  const from = placeOf(doc);
  if (!from) return null;
  open = { from, count: 1 };
  return open;
}

/** After the page change: record the jump from the token's view to the live one. */
export function endJump(token) {
  if (!token) return false;
  token.count--;
  if (token.count > 0) return false;
  if (open === token) open = null;
  const to = placeOf(activeDoc());
  if (!to || to.doc !== token.from.doc) return false;
  return record(token.from, to);
}

/**
 * A jump from one drawing to another ({ filePath, page } each), reported
 * once the other drawing is shown (pdf/link-trail.js noteLinkJump).
 */
export function noteCrossJump(from, to) {
  if (!jumpOnlyHistory() || !from?.filePath || !to?.filePath) return false;
  const same = (a, b) => String(a).replaceAll('\\', '/').toLowerCase() === String(b).replaceAll('\\', '/').toLowerCase();
  const find = (path) => (state.documents || []).find((d) => d?.filePath && same(d.filePath, path)) || null;
  const fromDoc = find(from.filePath);
  const toDoc = find(to.filePath);
  if (!fromDoc || !toDoc || fromDoc === toDoc || fromDoc.id == null) return false;
  const target = placeOf(toDoc);
  if (!target) return false;
  return record({ doc: fromDoc.id, page: Number(from.page) || fromDoc.currentPage || 1 }, target, { amend: true });
}

export function canJumpBack() {
  version();
  // Read the list of drawings, so a closed one updates the buttons.
  void state.documents?.length;
  if (prune()) queueMicrotask(bump);
  return jumps.canBack();
}

export function canJumpForward() {
  version();
  void state.documents?.length;
  if (prune()) queueMicrotask(bump);
  return jumps.canForward();
}

let moving = false;

async function show(place) {
  const doc = docById(place.doc);
  if (!doc?.pdfDoc) return false;
  if (doc !== activeDoc()) {
    // Like a tab click: leave a comparison (it stays on its own tab).
    try { (await import('../compare/compare-store.js')).blurCompareTab(); } catch { /* no comparison */ }
    const { switchToTab } = await import('../ui/chrome/tabs.js');
    switchToTab(state.documents.indexOf(doc));
    // Let the switched drawing render before moving its page.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (activeDoc() !== doc) return false;
  }
  await restoreView(doc, place);
  return true;
}

async function move(step) {
  prune();
  if (moving || isRestoringView()) return false;
  const place = step(placeOf(activeDoc()));
  bump();
  if (!place) return false;
  moving = true;
  try { return await show(place); } finally { moving = false; bump(); }
}

/** Back: the view before the last jump. */
export function jumpBack() {
  return move((live) => jumps.back(live));
}

/** Forward: the jump Back just undid. */
export function jumpForward() {
  return move((live) => jumps.forward(live));
}

// Decided when the app starts, before the first page change.
jumpOnlyHistory();

/** The history as it stands (the acceptance hook and tests read it). */
export function jumpHistoryState() {
  return { entries: jumps.entries, index: jumps.index };
}

export { version as jumpHistoryVersion };
