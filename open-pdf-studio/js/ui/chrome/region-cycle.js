// F6 / Shift+F6: move the keyboard focus to the next or previous major
// region of the window (the Windows convention), in the order they are on
// screen: workflow tabs and tool row, properties row, document
// tabs, left panel, drawing, navigation bar, right toolbar and panel, bottom
// panel, status bar. Inside a region, Tab and the arrow keys work as before.
// A modal dialog keeps the focus: F6 does nothing while one is open.

import { shouldHandleGlobalKey } from './global-key-guard.js';

export const REGIONS = [
  { id: 'workflow', selector: '#workflow-bar' },
  { id: 'properties', selector: '.properties-toolbar' },
  { id: 'doctabs', selector: '#document-tabs' },
  { id: 'left', selector: '.ws-host-left', prefer: '.ws-panel-slot.active' },
  { id: 'canvas', selector: '#pdf-container' },
  { id: 'navbar', selector: '#navigation-bar' },
  { id: 'right', selector: '.ws-vtoolbar, .ws-host-right' },
  { id: 'bottom', selector: '.ws-host-bottom', prefer: '.ws-panel-slot.active' },
  { id: 'status', selector: '.status-bar' },
];

const TABBABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const shown = (el) => !!el && el.getClientRects().length > 0
  && (typeof getComputedStyle !== 'function' || getComputedStyle(el).visibility !== 'hidden');

/** The elements that make up a region, in document order (a region may be split, as the right one is). */
function regionElements(region, doc) {
  return [...doc.querySelectorAll(region.selector)].filter(shown);
}

/** Index in REGIONS of the region holding `el`, or -1. */
export function regionOf(el, doc = document) {
  if (!el || el === doc.body) return -1;
  for (let i = 0; i < REGIONS.length; i++) {
    if (regionElements(REGIONS[i], doc).some((r) => r.contains(el))) return i;
  }
  return -1;
}

/** Where focus lands in a region: its selected tab if it has one (roving
 *  tabindex), else the first control Tab would reach, in the open panel when
 *  the region holds panels. The drawing area itself takes focus. */
export function entryOf(region, doc = document) {
  for (const root of regionElements(region, doc)) {
    if (region.id === 'canvas') return root;
    const scope = (region.prefer && [...root.querySelectorAll(region.prefer)].find(shown)) || root;
    let controls = [...scope.querySelectorAll(TABBABLE)].filter(shown);
    if (!controls.length && scope !== root) controls = [...root.querySelectorAll(TABBABLE)].filter(shown);
    const current = controls.find((c) => c.matches('[aria-selected="true"], [aria-current="true"]'));
    if (current) return current;
    if (controls.length) return controls[0];
  }
  return null;
}

/** Focus the next (dir 1) or previous (dir -1) region that has somewhere to
 *  land. With nothing focused (after a click on the sheet) the drawing is the
 *  current region. */
export function cycleRegion(dir, doc = document) {
  const n = REGIONS.length;
  let i = regionOf(doc.activeElement, doc);
  if (i < 0) i = REGIONS.findIndex((r) => r.id === 'canvas');
  for (let step = 0; step < n; step++) {
    i = (i + dir + n) % n;
    const target = entryOf(REGIONS[i], doc);
    if (!target) continue;
    if (REGIONS[i].id === 'canvas' && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ focusVisible: true });
    if (doc.activeElement === target) return REGIONS[i].id;
  }
  return null;
}

export function installRegionCycle(doc = document) {
  const onKey = (e) => {
    if (e.key !== 'F6' || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
    if (!shouldHandleGlobalKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    cycleRegion(e.shiftKey ? -1 : 1, doc);
  };
  doc.addEventListener('keydown', onKey, true);
  return () => doc.removeEventListener('keydown', onKey, true);
}
