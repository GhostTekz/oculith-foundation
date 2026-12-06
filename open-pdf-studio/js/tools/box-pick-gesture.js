// Dragging a box on the sheet with one pointer (a finger, a pen or the
// mouse) while two fingers still zoom and move the sheet. Used to mark the
// title block (sheet-box-pick.js). Pure: pointer positions in, calls out.
//
// - The first pointer down starts a box; it is done when that pointer lifts,
//   if it is at least MIN_BOX_PX wide and high (a tap draws nothing).
// - A second finger landing while a finger drags turns the touch into
//   navigation: the box is dropped and both fingers pinch and pan
//   (pointer-policy.js createTouchGestures), until every finger is up.
// - A pen or mouse box is not interrupted by a touch (a resting palm).

import { createTouchGestures } from '../input/pointer-policy.js';

/** A box smaller than this (CSS px) on a side is a slip, not a box. */
export const MIN_BOX_PX = 8;

const rectOf = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

/**
 * @param {object} o
 * @param {(rect: {left:number,top:number,width:number,height:number}|null) => void} o.onDraw  the box while it is dragged (null: none)
 * @param {(rect: object) => void} o.onBox  the finished box (client coordinates)
 * @param {(action: object) => void} o.onNavigate  pan and pinch actions of two fingers (createTouchGestures)
 */
export function createBoxPick({ onDraw = () => {}, onBox = () => {}, onNavigate = () => {}, setTimer, clearTimer } = {}) {
  const NAVIGATION = new Set(['pan-start', 'pan', 'pan-end', 'pinch-start', 'pinch', 'pinch-end']);
  const gestures = createTouchGestures({
    onAction: (a) => { if (NAVIGATION.has(a.type)) onNavigate(a); },
    multiTap: () => false,
    ...(setTimer ? { setTimer, clearTimer } : {}),
  });
  let mode = 'idle'; // idle | box | navigate
  let start = null;  // { id, type, x, y, at: {x, y} }
  const fingers = new Map(); // touch pointers down: id -> {x, y}

  return {
    get mode() { return mode; },
    down(id, type, x, y, now = 0) {
      if (type === 'touch') fingers.set(id, { x, y });
      if (mode === 'idle') {
        mode = 'box';
        start = { id, type, x, y, at: { x, y } };
        return;
      }
      if (mode === 'box' && type === 'touch' && start.type === 'touch') {
        onDraw(null);
        mode = 'navigate';
        gestures.down(start.id, start.at.x, start.at.y, now);
        gestures.down(id, x, y, now);
        start = null;
        return;
      }
      if (mode === 'navigate' && type === 'touch') gestures.down(id, x, y, now);
    },
    move(id, x, y) {
      if (fingers.has(id)) fingers.set(id, { x, y });
      if (mode === 'box' && start.id === id) {
        start.at = { x, y };
        onDraw(rectOf(start, start.at));
      } else if (mode === 'navigate') gestures.move(id, x, y);
    },
    up(id, x, y, now = 0) {
      fingers.delete(id);
      if (mode === 'box' && start.id === id) {
        const rect = rectOf(start, { x, y });
        mode = 'idle';
        start = null;
        if (rect.width >= MIN_BOX_PX && rect.height >= MIN_BOX_PX) onBox(rect);
        else onDraw(null);
      } else if (mode === 'navigate') {
        gestures.up(id, x, y, now);
        if (!fingers.size) mode = 'idle';
      }
    },
    cancel(id) {
      fingers.delete(id);
      if (mode === 'box' && start.id === id) {
        mode = 'idle';
        start = null;
        onDraw(null);
      } else if (mode === 'navigate') {
        gestures.cancel(id);
        if (!fingers.size) { gestures.reset(); mode = 'idle'; }
      }
    },
    /** Drop everything (the pick ended). */
    reset() {
      gestures.reset();
      fingers.clear();
      mode = 'idle';
      start = null;
      onDraw(null);
    },
  };
}
