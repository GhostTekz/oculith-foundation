// The selection bar on a tablet: what a finger can do with the selected
// markup(s) in one tap, where the bar sits, and what goes behind More.
//
// Decisions (pure; no Solid, no DOM, so the node tests cover them):
//
// - A tap selects a markup and the bar appears beside it. Android's floating
//   context menu needs a touch and hold and acts on one item; the contextual
//   action bar "displays ... action items that affect the selected item(s)"
//   and lets users "perform an action on multiple items at once" (Android
//   developers, Menus). The bar here is that action bar, floating by the
//   selection (Material's floating toolbar: "actions related to the current
//   page", with overflow "when there's not enough screen space").
// - Order: most used on site first. Delete stands apart from the routine
//   actions by 24 dp (unrecoverable-looking actions away from routine ones);
//   it asks nothing and can be undone.
// - The bar never covers the selection or its handles: above it when there
//   is room, else below, else on the far edge of the page area; it stays
//   inside the page area with a margin.
// - Every button is one touch target (48 dp; 80 dp in glove mode), 8 dp
//   apart (20 dp in glove mode). What does not fit goes behind More, from
//   the end; nothing shrinks.
// - Several markups: "Select more" makes each tap add or remove a markup
//   (no keyboard, no drag: WCAG 2.5.7), with All on page and Done.

import { paneDock } from './window-class.js';

/** dp between the bar's buttons, and between Delete and the rest. */
export const BAR_GAP_DP = 8;
export const BAR_GLOVE_GAP_DP = 20;
export const BAR_DELETE_GAP_DP = 24;
/** Padding inside the bar and its distance to the page area's edge. */
export const BAR_PAD_DP = 4;
export const BAR_MARGIN_DP = 8;
/** Clear of the selection: its handles reach 24 dp out; the rotate grip more. */
export const BAR_CLEAR_DP = 32;
export const BAR_CLEAR_ROTATE_DP = 64;

/** The swatches of the bar's colour menu (48 dp each): the site colours. */
export const QUICK_COLORS = Object.freeze(['#ff0000', '#ff9900', '#ffff00', '#00b050', '#00b0f0', '#0000ff', '#ff00ff', '#000000']);

/** Markup types whose text a tap on Edit text opens. */
export const TEXT_TYPES = Object.freeze(['textbox', 'callout', 'comment']);

/**
 * The actions for a selection, most used first; 'more' and 'delete' are
 * added by the layout. `sel`: { count, types, locked, grouped, oneGroup,
 * colorProp, camera }.
 */
export function barActions(sel = {}) {
  const count = sel.count || 0;
  if (count <= 0) return [];
  const out = [];
  if (count === 1) {
    if (sel.colorProp) out.push('color');
    if ((sel.types || []).some((t) => TEXT_TYPES.includes(t))) out.push('editText');
    out.push('duplicate', 'photo', 'properties', 'selectMore', 'copy', 'paste', 'bringToFront', 'sendToBack', 'lock');
  } else {
    out.push('align');
    out.push(sel.oneGroup ? 'ungroup' : 'group');
    if (sel.colorProp) out.push('color');
    out.push('duplicate', 'properties', 'selectMore', 'copy', 'paste', 'bringToFront', 'sendToBack', 'lock');
    if (sel.grouped && !sel.oneGroup) out.push('ungroup');
  }
  return out;
}

/** Actions a locked selection cannot take (Delete too; Lock unlocks). */
export const NEEDS_UNLOCKED = Object.freeze(['color', 'editText', 'align', 'group', 'ungroup', 'photo', 'bringToFront', 'sendToBack', 'delete']);
export function actionDisabled(id, sel = {}) {
  if (sel.locked && NEEDS_UNLOCKED.includes(id)) return true;
  if (id === 'paste') return !sel.canPaste;
  return false;
}

/** Button size and gap for the glove setting. */
export function barMetrics(glove) {
  return glove ? { target: 80, gap: BAR_GLOVE_GAP_DP } : { target: 48, gap: BAR_GAP_DP };
}

/** The bar's width for `n` action buttons plus More and Delete. */
export function barWidth(n, { target = 48, gap = BAR_GAP_DP } = {}) {
  // n actions + More, then the wider gap, then Delete.
  return 2 * BAR_PAD_DP + (n + 1) * target + n * gap + Math.max(BAR_DELETE_GAP_DP, gap) + target;
}

/**
 * Which actions show in `available` px: { visible, overflow }. At most
 * `max` buttons show beside More and Delete; the rest go behind More, in
 * order. More and Delete always show.
 */
export function fitBar(actions, available, { target = 48, gap = BAR_GAP_DP, max = 5 } = {}) {
  let n = Math.min(actions.length, max);
  while (n > 0 && barWidth(n, { target, gap }) > available) n--;
  return { visible: actions.slice(0, n), overflow: actions.slice(n) };
}

/**
 * Where the bar goes. `sel` and `area` are { left, top, right, bottom } in
 * px (the selection's box on screen and the page area); `bar` is
 * { width, height }. Above the selection when it fits (clear of the rotate
 * grip), else below, else at the top of the area when the selection fills
 * it. Returns { x, y, place } with place 'above' | 'below' | 'edge', or null
 * when the selection is not in the area at all.
 */
export function placeBar(sel, bar, area, { margin = BAR_MARGIN_DP, clear = BAR_CLEAR_DP, clearAbove = BAR_CLEAR_ROTATE_DP } = {}) {
  if (!sel || !bar || !area) return null;
  if (sel.right < area.left || sel.left > area.right || sel.bottom < area.top || sel.top > area.bottom) return null;
  const minX = area.left + margin;
  const maxX = Math.max(minX, area.right - margin - bar.width);
  const centre = (Math.max(sel.left, area.left) + Math.min(sel.right, area.right)) / 2;
  const x = Math.round(Math.min(maxX, Math.max(minX, centre - bar.width / 2)));
  const above = sel.top - clearAbove - bar.height;
  if (above >= area.top + margin) return { x, y: Math.round(above), place: 'above' };
  const below = sel.bottom + clear;
  if (below + bar.height <= area.bottom - margin) return { x, y: Math.round(below), place: 'below' };
  // The selection fills the height: the far edge from its centre, so the
  // middle of the markup stays in view.
  const top = area.top + margin;
  const bottom = area.bottom - margin - bar.height;
  const mid = (sel.top + sel.bottom) / 2;
  const areaMid = (area.top + area.bottom) / 2;
  return { x, y: Math.round(mid > areaMid ? top : bottom), place: 'edge' };
}

/**
 * Where a menu of the bar (colours, align, More) opens: on the side of the
 * bar away from the selection (`prefer`), so the markup stays in view while
 * a colour is picked; on the other side when it does not fit there; inside
 * the area sideways. Returns { x, y, place, maxHeight? }.
 */
export function placeMenu(anchor, menu, area, { margin = BAR_MARGIN_DP, gap = 8, prefer = 'below' } = {}) {
  const minX = area.left + margin;
  const maxX = Math.max(minX, area.right - margin - menu.width);
  const x = Math.round(Math.min(maxX, Math.max(minX, anchor.left + (anchor.right - anchor.left) / 2 - menu.width / 2)));
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - menu.height;
  const fitsBelow = below + menu.height <= area.bottom - margin;
  const fitsAbove = above >= area.top + margin;
  if (prefer === 'above' && fitsAbove) return { x, y: Math.round(above), place: 'above' };
  if (fitsBelow) return { x, y: Math.round(below), place: 'below' };
  if (fitsAbove) return { x, y: Math.round(above), place: 'above' };
  // Too tall for either side: the side with more room, and the menu scrolls
  // there (maxHeight), so it never lies on the bar.
  const roomBelow = area.bottom - margin - below;
  const roomAbove = anchor.top - gap - (area.top + margin);
  if (roomBelow >= roomAbove) return { x, y: Math.round(below), place: 'below', maxHeight: Math.max(0, Math.floor(roomBelow)) };
  return { x, y: Math.round(area.top + margin), place: 'above', maxHeight: Math.max(0, Math.floor(roomAbove)) };
}

/**
 * How far down (px, 0 or more) the notices over the page move so that none
 * lies on the selection bar or its menu. The notices are above the bar in
 * the stack: at their own place a tap on a button of a bar near the top of
 * the page landed on the notice. `home`: { top, bottom } of the notices at
 * their own place; `bands`: { top, bottom } of what must stay free, the bar
 * first; `floor`: the lowest a notice may reach (the bottom of what shows,
 * above the keyboard). The notices stay where they are when that is clear,
 * else go just under the nearest band that leaves them clear of all; never
 * up, where the toolbars are. Without room for every band the last ones are
 * given up (the menu before the bar); with no room at all, 0.
 */
export function noticeShift(home, bands, { floor = Infinity, gap = BAR_GAP_DP } = {}) {
  if (!home || !(home.bottom > home.top)) return 0;
  const list = (bands || []).filter((b) => b && b.bottom > b.top);
  const clear = (dy, some) => some.every((b) => home.bottom + dy + gap <= b.top || home.top + dy >= b.bottom + gap);
  for (let n = list.length; n > 0; n--) {
    const some = list.slice(0, n);
    if (clear(0, some)) return 0;
    const tries = some.map((b) => Math.ceil(b.bottom + gap - home.top)).filter((dy) => dy > 0).sort((a, b) => a - b);
    const dy = tries.find((d) => home.bottom + d <= floor && clear(d, some));
    if (dy !== undefined) return dy;
  }
  return 0;
}

/** The union of screen boxes ({ left, top, width, height }), or null. */
export function unionRect(rects) {
  let out = null;
  for (const r of rects || []) {
    if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.top)) continue;
    const b = { left: r.left, top: r.top, right: r.left + (r.width || 0), bottom: r.top + (r.height || 0) };
    out = out ? { left: Math.min(out.left, b.left), top: Math.min(out.top, b.top), right: Math.max(out.right, b.right), bottom: Math.max(out.bottom, b.bottom) } : b;
  }
  return out;
}

/** The property a colour swatch writes for these types, or null when they differ. */
export function sharedColorProp(types, propOfType) {
  let prop;
  for (const t of types || []) {
    const p = propOfType(t) || null;
    if (prop === undefined) prop = p;
    else if (prop !== p) return null;
  }
  return prop || null;
}

// ── Number fields in the Properties pane: - and + beside the field ──────────

// The decimals a number is written with, also one written as 1.5e-7 (8).
const decimals = (n) => {
  const [mantissa, exponent] = String(n).toLowerCase().split('e');
  const i = mantissa.indexOf('.');
  return Math.max(0, (i < 0 ? 0 : mantissa.length - i - 1) - Number(exponent || 0));
};

/**
 * A number field's value after a tap on - (dir -1) or +. `step` 'any' or
 * missing counts as 1; the result stays within min and max and keeps the
 * step's decimals (no 0.30000000000000004).
 */
export function stepValue(value, dir, { step, min, max } = {}) {
  const s = Number(step) > 0 ? Number(step) : 1;
  const lo = min === '' || min == null || !Number.isFinite(Number(min)) ? -Infinity : Number(min);
  const hi = max === '' || max == null || !Number.isFinite(Number(max)) ? Infinity : Number(max);
  const cur = Number.parseFloat(String(value ?? '').replace(',', '.'));
  const base = Number.isFinite(cur) ? cur : (Number.isFinite(lo) ? lo : 0);
  const next = Number.isFinite(cur) ? base + (dir < 0 ? -s : s) : base;
  const places = Math.max(decimals(s), Number.isFinite(cur) ? decimals(cur) : 0);
  // As many decimals as the value and the step have (float dust removed),
  // never fewer: a stored 12.3456789 steps to 13.3456789, not 13.345679.
  return Number(Math.min(hi, Math.max(lo, next)).toFixed(Math.min(places, 15)));
}

/**
 * `base` moved `n` steps (n < 0 down): one sum from the base, never a chain
 * of single steps, so float dust cannot add up, with the decimals of the
 * base and the step and within min and max.
 */
export function stepFrom(base, n, { step, min, max } = {}) {
  const s = Number(step) > 0 ? Number(step) : 1;
  const lo = min === '' || min == null || !Number.isFinite(Number(min)) ? -Infinity : Number(min);
  const hi = max === '' || max == null || !Number.isFinite(Number(max)) ? Infinity : Number(max);
  const b = typeof base === 'number' ? base : Number.parseFloat(String(base ?? '').replace(',', '.'));
  if (!Number.isFinite(b)) return null;
  // toFixed takes up to 100 places: a base of 1e-7 keeps its seventh decimal.
  const places = Math.min(Math.max(decimals(s), decimals(b)), 100);
  return Number(Math.min(hi, Math.max(lo, b + n * s)).toFixed(places));
}

/**
 * One tap on - or + beside a number field. The steps count from where the
 * stepping began: `run` holds that field text (`base`), the exact stored
 * value behind it when the field shows a rounded one (`exact`), and the
 * count `n`. A tap gives { run, next }: what to write into the field. Back
 * at zero steps `next` is the text the field began with, which the store
 * answers by putting back what was stored then (propertiesStore.js), so
 * ten + and ten - leave the stored value as it was, bit for bit. From an
 * empty ("automatic") field + counts from the minimum and - does nothing.
 * `null`: the tap changes nothing (a limit, or below automatic).
 *
 * @param {object|null} run the run so far, or null
 * @param {{shown:string, exact?:number|null, dir:number, step?, min?, max?}} tap
 *   `shown`: the field's text now; `exact`: the stored value in the field's
 *   unit when the store knows it, else null
 */
export function stepField(run, { shown, exact = null, dir, step, min, max }) {
  const opts = { step, min, max };
  const now = exact != null ? exact : shown;
  if (!run || run.last !== now) run = { base: shown, exact, n: 0, last: now };
  const n = run.n + dir;
  const at = (k) => {
    if (k === 0) return run.base;
    if (String(run.base).trim() === '') {
      if (k < 0) return null;
      const lo = Number.isFinite(Number.parseFloat(min)) ? Number.parseFloat(min) : 0;
      return String(stepFrom(lo, k, opts));
    }
    const v = stepFrom(run.exact != null ? run.exact : run.base, k, opts);
    return v == null ? null : String(v);
  };
  const next = at(n);
  if (next == null) return null;
  // At a limit the count stays, so the way back is as many taps as the way there.
  if (n !== 0 && run.n !== 0 && next === at(run.n)) return null;
  return { run: { ...run, n }, next };
}

/** The Properties pane's dock for a window width in dp (window size classes). */
export function propertiesDock(width) {
  return paneDock(width);
}

/** The pane's size in px: a side pane 30 % (320 dp at least), under the page 40 %, a sheet 50 %. */
export function propertiesPaneSize(dock, width, height) {
  if (dock === 'side') return Math.round(Math.min(Math.max(width * 0.3, 320), width * 0.5));
  if (dock === 'bottom') return Math.round(Math.max(height * 0.4, 240));
  return Math.round(height * 0.5);
}
