// The tablet layout (Android, iOS; a screen of 600 dp or more on its short
// side: the device decision, see platform.js isPhoneScreen). Inside it, what
// depends on room follows the app window's size class (window-class.js:
// compact, medium, expanded), so split screen and free-form windows get the
// layout of the window they have. The editor is the desktop editor, laid
// out for a hand and a pen:
//
// - one top row: the menu button, the workflow tabs and Quick Access; a tab
//   drops its tools down over the page and they fold away after use;
// - a docked tool strip on one side (Preferences ▸ Behavior ▸ Pen and touch:
//   right-handed puts it on the right, left-handed on the left);
// - the panel hosts (left, right, bottom) are drawers: closed at start, over
//   the page when open, closed by a tap outside them or a swipe to their edge;
// - every control is at least 48 dp (Android's touch target); the tool
//   strip's buttons, the primary targets, are 56 dp, or 64 dp when every
//   tool fits; in glove mode primary targets are 96 dp (15 mm) with 20 dp
//   between them and the rest 80 dp (the gloved guidance asks for 15-20 mm);
//   what does not fit goes behind More, nothing shrinks;
// - the page is fitted again after a rotation, and after a layout change
//   while the user has not zoomed.
//
// This file holds the decisions (no Solid, no DOM beyond the root element),
// so the node tests can cover them. Desktop never reaches any of it:
// isTabletLayout() is false there and nothing below runs.

import { isMobile, isPhoneScreen } from './platform.js';

/** Touch target in dp (= CSS px in the WebView): Android's minimum. */
export const TOUCH_TARGET_DP = 48;
/** Secondary touch targets in glove mode: 80 dp = 12.7 mm. */
export const GLOVE_TARGET_DP = 80;
/** Primary targets in glove mode (the tool strip, undo, redo): 96 dp = 15.2 mm. */
export const GLOVE_PRIMARY_DP = 96;
/** Space between glove-mode primary targets: 20 dp = 3.2 mm. */
export const GLOVE_GAP_DP = 20;
/** The tool strip's buttons: 56 dp, 64 dp when every tool fits. */
export const STRIP_TARGET_DP = 56;
export const STRIP_TARGET_ROOMY_DP = 64;
/** The hands the tool strip follows. */
export const HANDS = Object.freeze(['right', 'left']);
/** Root classes and attributes the tablet stylesheet keys on. */
export const ROOT_CLASS = 'tablet-ui';
export const GLOVE_CLASS = 'tablet-glove';

/** Whether this screen gets the tablet layout (never on the desktop). */
export function isTabletLayout() {
  try { return isMobile() && !isPhoneScreen(); } catch { return false; }
}

/** dp per touch target for the glove setting (secondary controls). */
export function touchTargetDp(glove) {
  return glove ? GLOVE_TARGET_DP : TOUCH_TARGET_DP;
}

/**
 * The tool strip's button size and spacing: { target, spacing } in dp.
 * Glove mode: 96 dp with 20 dp between. Otherwise 64 dp when all
 * `entries` (and the fixed part, `fixedCount` buttons) fit in `height`, else
 * 56 dp (pure; tested).
 */
export function stripMetrics(glove, entries = [], height = Infinity, { fixedCount = 3, pad = 16, gap = 9 } = {}) {
  if (glove) return { target: GLOVE_PRIMARY_DP, spacing: GLOVE_GAP_DP };
  const need = (t) => entries.reduce((n, e) => n + (e === '|' ? gap : t), 0) + (fixedCount + 1) * t + 2 * gap + 2 * pad;
  return { target: need(STRIP_TARGET_ROOMY_DP) <= height ? STRIP_TARGET_ROOMY_DP : STRIP_TARGET_DP, spacing: 0 };
}

/** mm on the screen for a size in dp (160 dp per inch). */
export function dpToMm(dp) {
  return (dp / 160) * 25.4;
}

/** The side of the tool strip: the writing hand's side ('right' by default). */
export function stripSide(hand) {
  return hand === 'left' ? 'left' : 'right';
}

/**
 * The tool strip, top to bottom ('|' between groups), most used first:
 * Select and Hand, the markup tools, the measure tools, then the rest. What
 * does not fit goes into the strip's More menu, from the end.
 */
export const STRIP_TOOLS = Object.freeze([
  'edit.select', 'edit.pan', '|',
  'tools.markup.pen', 'tools.markup.rectangle', 'tools.markup.textBox', 'tools.markup.cloud', '|',
  'tools.measure.length', 'tools.measure.area', '|',
  'tools.markup.arrow', 'tools.markup.highlight', 'tools.markup.callout', 'tools.markup.ellipse',
  'tools.markup.line', 'tools.markup.polyline', 'tools.markup.polygon', 'tools.markup.eraser',
  'tools.measure.count',
]);
/** Always on the strip, below the tools: undo and redo. */
export const STRIP_FIXED = Object.freeze(['edit.undo', 'edit.redo']);

/** The drawer buttons (navigation bar on a tablet): the panels they open. */
export const DRAWER_PANELS = Object.freeze(['toolChest', 'thumbnails', 'markupsList']);

/**
 * Which tools of the strip fit in `available` px: { visible, overflow }, in
 * order. Each tool is `target` px (+ `spacing`), a separator `gap` px; `target` px are kept
 * for the More button when anything overflows. Separators never start or end
 * either list, and never come twice in a row.
 */
export function fitStrip(entries, available, { target = TOUCH_TARGET_DP, gap = 9, spacing = 0 } = {}) {
  // `spacing`: room after every button (glove mode keeps 20 dp between them).
  const size = (e) => (e === '|' ? gap : target + spacing);
  const total = entries.reduce((n, e) => n + size(e), 0);
  const tidy = (list) => list.filter((e, i) => !(e === '|' && (i === 0 || i === list.length - 1 || list[i - 1] === '|')));
  if (total <= available) return { visible: tidy([...entries]), overflow: [] };
  let room = available - target;
  const visible = [];
  let i = 0;
  for (; i < entries.length; i++) {
    if (size(entries[i]) > room) break;
    visible.push(entries[i]);
    room -= size(entries[i]);
  }
  return { visible: tidy(tidy(visible)), overflow: tidy(tidy(entries.slice(i))) };
}

/** The tools glove mode keeps out of More: Select, Hand, Pen (and the current tool). */
export const GLOVE_MUST = Object.freeze(['edit.select', 'edit.pan', 'tools.markup.pen']);

/**
 * The glove-mode strip (96 dp targets, 20 dp between): one column when it
 * shows Select, Hand, Pen, the current tool and the fixed part (finger
 * draw, undo, redo); otherwise two columns. The outer column (at the screen
 * edge on the writing hand's side) takes the most used tools first and the
 * fixed part at its foot; the inner column the next ones and More last.
 * With one column a target stays free at its foot (out of the corner); two
 * columns use the whole height.
 * Returns { columns, outer, inner, overflow } (pure; tested).
 */
export function gloveStripLayout(entries, height, { current = null, fixedCount = 3, target = GLOVE_PRIMARY_DP, spacing = GLOVE_GAP_DP, pad = 16 } = {}) {
  const tools = entries.filter((e) => e !== '|');
  // Two separators round the fixed part, each with the gap on both sides.
  const seps = 2 * (9 + spacing);
  const per = Math.max(0, Math.floor((height - 2 * pad - seps + spacing) / (target + spacing)));
  const must = [...GLOVE_MUST.filter((id) => tools.includes(id))];
  if (current && tools.includes(current) && !must.includes(current)) must.push(current);
  // Most used first, with the must-haves guaranteed a place.
  const ordered = [...must, ...tools.filter((id) => !must.includes(id))];
  // One column: the fixed part and (when there is room) a free corner slot,
  // then the tools, with More when some do not fit.
  for (const corner of [1, 0]) {
    const room = per - fixedCount - corner;
    if (ordered.length <= room) return { columns: 1, corner: !!corner, outer: ordered, inner: [], overflow: [] };
    if (must.length <= room - 1) return { columns: 1, corner: !!corner, outer: ordered.slice(0, room - 1), inner: [], overflow: ordered.slice(room - 1) };
  }
  // Two columns (no free corner slot: the room goes to the tools).
  const outerRoom = Math.max(0, per - fixedCount);
  const outer = ordered.slice(0, outerRoom);
  const rest = ordered.slice(outerRoom);
  const innerRoom = Math.max(0, per);
  if (rest.length <= innerRoom) return { columns: 2, corner: false, outer, inner: rest, overflow: [] };
  const inner = rest.slice(0, Math.max(0, innerRoom - 1));
  return { columns: 2, corner: false, outer, inner, overflow: rest.slice(inner.length) };
}

/**
 * Does a swipe close a drawer? `host` is where the drawer sits (left, right,
 * bottom); dx/dy the travel in px. It closes on a move toward its own edge of
 * at least `min` px that is mostly along that axis.
 */
export function swipeClosesDrawer(host, dx, dy, min = 56) {
  if (host === 'bottom') return dy >= min && Math.abs(dy) > Math.abs(dx) * 1.5;
  const toward = host === 'left' ? -dx : dx;
  return toward >= min && Math.abs(dx) > Math.abs(dy) * 1.5;
}

/**
 * After the page area changed size: fit the page again? Always after a
 * rotation (the long side moved); otherwise only while the page is still at
 * the zoom the last fit gave it (the user has not zoomed since).
 */
export function shouldRefit({ rotated, scale, fittedScale }) {
  if (rotated) return true;
  if (!(fittedScale > 0) || !(scale > 0)) return false;
  return Math.abs(scale - fittedScale) <= fittedScale * 1e-3;
}

/** Space between a notice over the page and the top of the page area (dp). */
export const NOTICE_GAP_DP = 12;

/**
 * Where a notice over the page starts: NOTICE_GAP_DP under the top of the
 * page area. The page area begins below any bar of the sheet (not editable,
 * markups not read, form fields, signatures), so the notice never covers
 * one. `pageAreaTop`: the page area's top on screen in px; without one
 * (null) the stylesheet's own place stays, under the two rows.
 */
export function noticeTop(pageAreaTop) {
  if (typeof pageAreaTop !== 'number' || !Number.isFinite(pageAreaTop) || pageAreaTop < 0) return null;
  return Math.round(pageAreaTop + NOTICE_GAP_DP);
}

/** Portrait or landscape for a width and height. */
export function orientationOf(width, height) {
  return height > width ? 'portrait' : 'landscape';
}

/** Put the tablet classes on the root element (and the target size). */
export function applyTabletRoot({ hand = 'right', glove = false } = {}, root = typeof document !== 'undefined' ? document.documentElement : null) {
  if (!root) return;
  root.classList.add(ROOT_CLASS);
  root.classList.toggle(GLOVE_CLASS, !!glove);
  root.dataset.stripSide = stripSide(hand);
  root.style.setProperty('--touch-target', `${touchTargetDp(glove)}px`);
}

// Two icons of the tablet chrome in the Lucide style (24 px, currentColor):
// the menu button and the strip's More button.
const SVG = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const TABLET_ICONS = Object.freeze({
  menu: SVG('<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>'),
  more: SVG('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  // A finger with a stroke: a finger draws.
  fingerDraw: SVG('<path d="M10 13V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M13 10.5a1.5 1.5 0 0 1 3 0V12"/><path d="M16 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.2a5 5 0 0 1-3.9-1.9L5.4 16a1.5 1.5 0 0 1 2.3-1.9L10 16"/><path d="M3 6c1.5-1.5 3-1.5 4 0"/>'),
  // The same finger, the stroke crossed out: a finger pans (pen only).
  fingerPan: SVG('<path d="M10 13V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M13 10.5a1.5 1.5 0 0 1 3 0V12"/><path d="M16 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.2a5 5 0 0 1-3.9-1.9L5.4 16a1.5 1.5 0 0 1 2.3-1.9L10 16"/><path d="M3 3l5 5"/>'),
});
