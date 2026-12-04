// The tablet layout (Android, iOS; a screen of 600 dp or more on its short
// side). The editor is the desktop editor, laid out for a hand and a pen:
//
// - one top row: the menu button, the workflow tabs and Quick Access; a tab
//   drops its tools down over the page and they fold away after use;
// - a docked tool strip on one side (Preferences ▸ Behavior ▸ Pen and touch:
//   right-handed puts it on the right, left-handed on the left);
// - the panel hosts (left, right, bottom) are drawers: closed at start, over
//   the page when open, closed by a tap outside them or a swipe to their edge;
// - every control is at least 48 dp (Android's touch target), 64 dp in
//   glove mode (about 10 mm at 160 dp per inch);
// - the page is fitted again after a rotation, and after a layout change
//   while the user has not zoomed.
//
// This file holds the decisions (no Solid, no DOM beyond the root element),
// so the node tests can cover them. Desktop never reaches any of it:
// isTabletLayout() is false there and nothing below runs.

import { isMobile, isPhoneScreen } from './platform.js';

/** Touch target in dp (= CSS px in the WebView): Android's minimum. */
export const TOUCH_TARGET_DP = 48;
/** Touch target in glove mode: 64 dp = 64 / 160 in = 10.2 mm. */
export const GLOVE_TARGET_DP = 64;
/** The hands the tool strip follows. */
export const HANDS = Object.freeze(['right', 'left']);
/** Root classes and attributes the tablet stylesheet keys on. */
export const ROOT_CLASS = 'tablet-ui';
export const GLOVE_CLASS = 'tablet-glove';

/** Whether this screen gets the tablet layout (never on the desktop). */
export function isTabletLayout() {
  try { return isMobile() && !isPhoneScreen(); } catch { return false; }
}

/** dp per touch target for the glove setting. */
export function touchTargetDp(glove) {
  return glove ? GLOVE_TARGET_DP : TOUCH_TARGET_DP;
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
 * order. Each tool is `target` px, a separator `gap` px; `target` px are kept
 * for the More button when anything overflows. Separators never start or end
 * either list, and never come twice in a row.
 */
export function fitStrip(entries, available, { target = TOUCH_TARGET_DP, gap = 9 } = {}) {
  const size = (e) => (e === '|' ? gap : target);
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
