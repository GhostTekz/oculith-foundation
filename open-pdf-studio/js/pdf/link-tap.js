// A finger tap on a link that is already in the PDF, on a tablet.
//
// Which tap follows a link (wired in input/pen-touch-input.js):
//   - A finger that navigates (fingers pan and zoom because a pen draws, or
//     the tool is Select or Hand): a still, short tap on a link follows it,
//     whatever tool is active. A drag pans as always.
//   - A finger that draws (Draw with finger): the tool comes first. Only
//     with a tool for which a tap makes nothing or a mere dot (the pen, and
//     the shapes that need a drag: box, circle, ellipse, highlight, cloud,
//     polygon, redaction) does a still, short tap on a link follow the link;
//     the dot is not drawn. A drag draws. With every other tool a tap is how
//     the tool places something (a count, a text, a stamp, a point of a
//     measurement), and with a Tool Chest preset a tap places the preset: the
//     tool gets the tap.
//   - The pen works the active tool. With Select or Hand a still, short pen
//     tap on a link follows it (the same tap as a finger's); with a drawing
//     or measuring tool the pen draws or measures and never follows a link.
//     The page itself never sees the pen's click there (pen-touch-input.js
//     takes the touch events a stylus also sends), so the follow is done
//     here, once per tap (createPenLinkTap); a native click on a link just
//     after it is not followed again (blocksNativeLinkClick).
//   - The mouse is as before.
// "Still and short" is the tap of the touch rules (pointer-policy.js): less
// than TAP_SLOP_PX of movement, lifted within TAP_MAX_MS.
//
// Where a tap counts as on a link: inside the link's rectangle, or, for a
// link smaller than a touch target, within the 48 dp target centred on it.
// A tap inside a link's rectangle always gets that link (the topmost, as a
// click does); the wider target only catches taps that are in no link, and
// between two of them the nearer centre wins.
//
// Following a link changes nothing in the document. It runs the link's own
// click handler (link-layer.js), which also notes the jump for Back
// (link-trail.js noteLinkFollowed / noteLinkJump).

import { TAP_SLOP_PX, TAP_MAX_MS } from '../input/pointer-policy.js';

/** The smallest touch target (dp = CSS px in the WebView). */
export const LINK_HIT_DP = 48;

/** Tools for which a finger's tap makes nothing, or a dot (see above). */
export const TAP_MAKES_NOTHING_TOOLS = Object.freeze(['draw', 'box', 'circle', 'ellipse', 'highlight', 'cloud', 'polygon', 'redaction']);

/**
 * Whether a still, short tap of this pointer follows a link under it.
 * @param {{ role: 'mouse'|'pen'|'touch-draw'|'touch-navigate', tool?: string, preset?: boolean }} o
 *   role: pointer-policy.js pointerRole; preset: a Tool Chest drawing preset is active for the tool
 */
export function tapFollowsLink({ role, tool = '', preset = false } = {}) {
  if (role === 'touch-navigate') return true;
  if (role === 'touch-draw') return !preset && TAP_MAKES_NOTHING_TOOLS.includes(tool);
  if (role === 'pen') return PEN_FOLLOW_TOOLS.includes(tool);
  return false;
}

/** The tools with which a pen's tap follows a link. */
export const PEN_FOLLOW_TOOLS = Object.freeze(['select', 'hand']);

/** How long after a followed tap a native click on a link is not followed again (ms). */
export const NATIVE_CLICK_GUARD_MS = 700;

/**
 * A pen's tap on a link (tablet): `down` notes where a pen went down with
 * the tool then active, `move` how far it went, `up` returns the point the
 * tap went down at when it was a still, short tap with Select or Hand
 * (under `slop` px, within `maxMs`), else null. A tap is answered once:
 * after `up` (or `cancel`) the next `up` is null until the next `down`.
 */
export function createPenLinkTap({ slop = TAP_SLOP_PX, maxMs = TAP_MAX_MS } = {}) {
  let tap = null;
  return {
    down(id, x, y, t, tool) {
      tap = tapFollowsLink({ role: 'pen', tool }) ? { id, x0: x, y0: y, t0: t, far: 0 } : null;
    },
    move(id, x, y) {
      if (tap && tap.id === id) tap.far = Math.max(tap.far, Math.hypot(x - tap.x0, y - tap.y0));
    },
    up(id, x, y, t) {
      const d = tap;
      if (!d || d.id !== id) return null;
      tap = null;
      const far = Math.max(d.far, Math.hypot(x - d.x0, y - d.y0));
      if (far >= slop || t - d.t0 > maxMs) return null;
      return { x: d.x0, y: d.y0 };
    },
    cancel() { tap = null; },
  };
}

/**
 * Whether a click on a link is the browser's own click right after the app
 * followed that tap (it is then not followed a second time).
 * @param {{ isTrusted: boolean, onLink: boolean, at: number, followedAt: number }} c
 */
export function blocksNativeLinkClick({ isTrusted, onLink, at, followedAt }) {
  return !!isTrusted && !!onLink && at >= followedAt && at - followedAt < NATIVE_CLICK_GUARD_MS;
}

/**
 * The link a tap at `point` ({ x, y }) is on, among `rects` (client
 * rectangles, in the order the links lie, the last on top):
 * `{ index, direct }`, or null. `direct`: the tap is inside the rectangle.
 */
export function pickLink(point, rects, min = LINK_HIT_DP) {
  let direct = -1;
  let near = -1;
  let nearDistance = Infinity;
  (rects || []).forEach((r, index) => {
    if (!r || !(r.width > 0) || !(r.height > 0)) return;
    if (point.x >= r.left && point.x <= r.left + r.width && point.y >= r.top && point.y <= r.top + r.height) {
      direct = index;
      return;
    }
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (Math.abs(point.x - cx) > Math.max(r.width, min) / 2 || Math.abs(point.y - cy) > Math.max(r.height, min) / 2) return;
    const distance = Math.hypot(point.x - cx, point.y - cy);
    if (distance < nearDistance) { near = index; nearDistance = distance; }
  });
  if (direct >= 0) return { index: direct, direct: true };
  return near >= 0 ? { index: near, direct: false } : null;
}

const linkElements = () => (typeof document === 'undefined' ? [] : [...document.querySelectorAll('.linkLayer .pdf-link')]);

/** The link element a tap at client (x, y) is on: `{ el, direct }`, or null. */
export function linkAtPoint(x, y) {
  const els = linkElements();
  if (!els.length) return null;
  const hit = pickLink({ x, y }, els.map((el) => el.getBoundingClientRect()));
  return hit ? { el: els[hit.index], direct: hit.direct } : null;
}

/** Follow a link element as a click on it does. */
export function followLink(el) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0 }));
}

// ── Show links ──────────────────────────────────────────────────────────────

/** The root class that outlines the links (styles/text-layer.css). */
export const SHOW_LINKS_CLASS = 'show-links';

/** Outline the links of the sheets on screen, or stop. Display only. */
export function applyShowLinks(on) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle(SHOW_LINKS_CLASS, !!on);
}

/** How many links the sheets on screen have. */
export function shownLinkCount() {
  return linkElements().length;
}
