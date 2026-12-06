// Pen, touch and mouse on the drawing surface: the rules, without the DOM.
//
// - The pen draws with the active tool. Fingers pan (one finger) and zoom
//   (two fingers), or draw with a drawing tool, as the finger-draw
//   preference says (Auto: on a tablet until a pen is seen). The mouse
//   keeps its desktop behaviour: nothing here applies to pointerType 'mouse'.
// - Palm rejection: while a pen is down or hovering, and for a short grace
//   period after it lifts or leaves, touch pointers are ignored.
// - Pen buttons: the barrel (side) button held and the eraser end erase.
// - Gestures: a two-finger tap undoes, a three-finger tap redoes, a still
//   long press opens the context menu, a short still tap is a tap.
//
// pen-touch-input.js wires this to the window's pointer events.

/** After the pen lifts or leaves, touch stays ignored this long (ms). */
export const PALM_GRACE_MS = 300;
/** A pen "down" with no event at all for this long lost its up event (ms). */
export const PEN_STALE_MS = 8000;
/** A hovering pen that sends no events still counts as present this long (ms). */
export const PEN_HOVER_HOLD_MS = 1500;
/** A still finger held this long opens the context menu (ms). */
export const LONG_PRESS_MS = 500;
/** A two- or three-finger tap is over within this time (ms). */
export const MULTI_TAP_MAX_MS = 400;
/**
 * A multi-finger tap this soon after the pen was down or near (ms) is the
 * writing hand settling, not an undo or redo: a palm and a finger landing
 * together undid the last markup or scale without the user meaning it.
 */
export const MULTI_TAP_AFTER_PEN_MS = 1500;
/** A contact wider or taller than this (CSS px) is a palm, not a fingertip. */
export const PALM_CONTACT_PX = 48;
/**
 * A single-finger tap is over within this time (ms): up to the long press,
 * so a slow, careful tap (a glove, a cold hand) is not lost in between.
 */
export const TAP_MAX_MS = 480;
/**
 * A finger that moves less than this (CSS px) is still a tap or a press. A
 * real fingertip rolls 10-20 px while it taps (more with a glove).
 */
export const TAP_SLOP_PX = 20;
/** One finger starts panning after this much movement (CSS px). */
export const PAN_SLOP_PX = 6;

/** The finger-draw preference: 'auto' (default), 'always' or 'never'. */
export const FINGER_DRAW_MODES = Object.freeze(['auto', 'always', 'never']);

/**
 * The finger-draw mode of the preferences. The old boolean drawWithFinger
 * reads as 'always' (true) or 'auto' (false or unset).
 * @param {{fingerDraw?: string, drawWithFinger?: boolean}} [prefs]
 */
export function fingerDrawMode(prefs = {}) {
  if (FINGER_DRAW_MODES.includes(prefs.fingerDraw)) return prefs.fingerDraw;
  return prefs.drawWithFinger === true ? 'always' : 'auto';
}

/**
 * Does a finger draw with a drawing tool? 'always' and 'never' say so;
 * 'auto' draws with a finger on a tablet until a pen has been seen on this
 * install (prefs.penSeen), and never on the desktop (as before).
 * @param {{fingerDraw?: string, drawWithFinger?: boolean, penSeen?: boolean}} [prefs]
 * @param {{tablet?: boolean}} [ctx]
 */
export function fingerDraws(prefs = {}, { tablet = false } = {}) {
  const mode = fingerDrawMode(prefs);
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  return tablet && !prefs.penSeen;
}

/** Tools a finger never draws with: a tap selects and a drag pans. */
export const NAVIGATION_TOOLS = Object.freeze(['select', 'hand']);
/** Tools a finger always works, whatever the finger mode: moving a photo. */
export const FINGER_TOOLS = Object.freeze(['photoMove']);

/**
 * What a pointer does on the drawing surface.
 * @param {{pointerType?: string}} e
 * @param {{fingerDraw?: string, drawWithFinger?: boolean, penSeen?: boolean}} [prefs]
 * @param {{tool?: string, tablet?: boolean}} [ctx]
 * @returns {'mouse'|'pen'|'touch-draw'|'touch-navigate'}
 */
export function pointerRole(e, prefs = {}, { tool = null, tablet = false } = {}) {
  if (e.pointerType === 'pen') return 'pen';
  if (e.pointerType === 'touch') {
    if (NAVIGATION_TOOLS.includes(tool)) return 'touch-navigate';
    if (FINGER_TOOLS.includes(tool)) return 'touch-draw';
    return fingerDraws(prefs, { tablet }) ? 'touch-draw' : 'touch-navigate';
  }
  return 'mouse';
}

/**
 * A note is being typed on a tablet (its popup has the focus): what a
 * pointer that lands on the drawing does.
 * - A finger navigates, whatever the tool: a drag pans and two fingers zoom
 *   the drawing under the note, which stays open (noteTypingGesture).
 * - A pen or a mouse does not pan: its press ends the note and is used up.
 * Nothing draws on the sheet and nothing is selected while the note is typed.
 * @param {{pointerType?: string}} e
 * @returns {'navigate'|'close'}
 */
export function noteTypingRole(e) {
  return e.pointerType === 'touch' ? 'navigate' : 'close';
}

/**
 * What a finger gesture does while a note is typed: pan and pinch move the
 * drawing ('do'); a tap ends the note, keeping its text, and does nothing
 * else ('close'), as a tap away ends a text box; a long press and the two-
 * and three-finger taps do nothing ('ignore'): no menu opens over the note
 * and no gesture undoes the note that is being typed.
 * @param {string} type a gesture action of createTouchGestures
 * @returns {'do'|'close'|'ignore'}
 */
export function noteTypingGesture(type) {
  if (type === 'tap') return 'close';
  if (type === 'long-press' || type === 'undo' || type === 'redo') return 'ignore';
  return 'do';
}

/**
 * The erasing mode a pen event asks for: the eraser end ('eraser'), the
 * barrel button held ('barrel'), or none. Pointer Events: the eraser is
 * button 5 / buttons bit 32, the barrel button is button 2 / buttons bit 2.
 * @param {{pointerType?: string, button?: number, buttons?: number}} e
 * @returns {'eraser'|'barrel'|null}
 */
export function penEraseMode(e) {
  if (e.pointerType !== 'pen') return null;
  const buttons = e.buttons | 0;
  if ((buttons & 32) || e.button === 5) return 'eraser';
  if ((buttons & 2) || e.button === 2) return 'barrel';
  return null;
}

/**
 * Pen presence for palm rejection.
 * pen(phase, now) with phase 'down' | 'move' | 'hover' | 'up' | 'cancel' | 'leave'.
 */
export function createPalmGuard({ graceMs = PALM_GRACE_MS, hoverHoldMs = PEN_HOVER_HOLD_MS, staleMs = PEN_STALE_MS } = {}) {
  let down = false;
  let hovering = false;
  let last = -Infinity;
  return {
    pen(phase, now) {
      last = now;
      if (phase === 'down') { down = true; hovering = false; }
      else if (phase === 'up' || phase === 'cancel') { down = false; hovering = true; }
      else if (phase === 'hover') hovering = true;
      else if (phase === 'leave') { down = false; hovering = false; }
    },
    /** Whether a touch pointer at `now` is (probably) a palm and must be ignored. */
    blocksTouch(now) {
      // A lost pointerup must not leave every finger ignored for good.
      if (down && now - last > staleMs) down = false;
      if (down) return true;
      if (now - last < graceMs) return true;
      return hovering && now - last < hoverHoldMs;
    },
    penDown: () => down,
    /** ms since the pen was last down, near or lifted (Infinity: never). */
    sincePen: (now) => now - last,
    reset() { down = false; hovering = false; last = -Infinity; },
  };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The touch gesture recognizer. Feed it the touch pointers of the drawing
 * surface; it calls onAction with:
 *   { type: 'pan-start', x, y }, { type: 'pan', dx, dy, x, y }, { type: 'pan-end' }
 *   { type: 'pinch-start', cx, cy }, { type: 'pinch', scale, cx, cy, dx, dy }, { type: 'pinch-end' }
 *   { type: 'tap', x, y, id }, { type: 'long-press', x, y, id }
 *   { type: 'undo' } (two-finger tap), { type: 'redo' } (three-finger tap)
 *   { type: 'abort' } (a gesture ended by cancel)
 * `scale` is relative to the distance at pinch start; dx/dy are the move of
 * the fingers' centre since the previous event.
 */
export function createTouchGestures({
  onAction,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  multiTap = () => true,
} = {}) {
  const pts = new Map(); // id -> { x0, y0, x, y }
  let phase = 'idle';    // idle | pending | pan | multi | pinch | done
  let startedAt = 0;
  let maxFingers = 0;
  let moved = false;
  let palm = false;      // a contact of this gesture was palm-sized
  let pressTimer = null;
  let pinchBase = 0;
  let centre = null;
  let panLast = null;

  const emit = (a) => { try { onAction?.(a); } catch (err) { console.error('[touch gestures]', err); } };
  const clearPress = () => { if (pressTimer != null) { clearTimer(pressTimer); pressTimer = null; } };
  const two = () => [...pts.values()].slice(0, 2);
  const centreOf = (list) => ({
    x: list.reduce((s, p) => s + p.x, 0) / list.length,
    y: list.reduce((s, p) => s + p.y, 0) / list.length,
  });

  // Where the two fingers were when the second one landed: the pinch's
  // reference distance and centre (the move that starts the pinch counts).
  let landed = null;

  function startPinch() {
    const [a, b] = landed || two();
    landed = null;
    pinchBase = Math.max(1, dist(a, b));
    centre = centreOf([a, b]);
    phase = 'pinch';
    emit({ type: 'pinch-start', cx: centre.x, cy: centre.y });
  }

  function finishAll() {
    clearPress();
    pts.clear();
    palm = false;
    phase = 'idle';
    maxFingers = 0;
    moved = false;
    centre = null;
    panLast = null;
    landed = null;
  }

  return {
    get phase() { return phase; },
    get count() { return pts.size; },
    has: (id) => pts.has(id),

    down(id, x, y, now, size = 0) {
      pts.set(id, { x0: x, y0: y, x, y });
      if (size > PALM_CONTACT_PX) palm = true;
      maxFingers = Math.max(maxFingers, pts.size);
      if (phase === 'idle') {
        phase = 'pending';
        startedAt = now;
        moved = false;
        clearPress();
        pressTimer = setTimer(() => {
          pressTimer = null;
          if (phase !== 'pending' || pts.size !== 1 || !pts.has(id)) return;
          const p = pts.get(id);
          phase = 'done';
          emit({ type: 'long-press', x: p.x, y: p.y, id });
        }, LONG_PRESS_MS);
        return;
      }
      clearPress();
      if (phase === 'pending') {
        phase = 'multi';
        landed = two().map((p) => ({ x: p.x, y: p.y }));
        return;
      }
      if (phase === 'pan') { emit({ type: 'pan-end' }); panLast = null; moved = true; startPinch(); return; }
      // multi, pinch, done: the extra finger only counts towards the tap.
    },

    move(id, x, y) {
      const p = pts.get(id);
      if (!p) return;
      p.x = x; p.y = y;
      const far = Math.hypot(x - p.x0, y - p.y0);
      if (far >= TAP_SLOP_PX) moved = true;
      if (phase === 'pending') {
        if (far < PAN_SLOP_PX) return;
        clearPress();
        phase = 'pan';
        panLast = { x: p.x0, y: p.y0 };
        emit({ type: 'pan-start', x: p.x0, y: p.y0 });
      }
      if (phase === 'pan') {
        emit({ type: 'pan', dx: x - panLast.x, dy: y - panLast.y, x, y });
        panLast = { x, y };
        return;
      }
      if (phase === 'multi') {
        if (!moved || pts.size < 2) return;
        startPinch();
      }
      if (phase === 'pinch' && pts.size >= 2) {
        const [a, b] = two();
        const c = centreOf([a, b]);
        const scale = Math.max(1, dist(a, b)) / pinchBase;
        emit({ type: 'pinch', scale, cx: c.x, cy: c.y, dx: c.x - centre.x, dy: c.y - centre.y });
        centre = c;
      }
    },

    up(id, x, y, now) {
      const p = pts.get(id);
      if (!p) return;
      if (x != null) { p.x = x; p.y = y; if (Math.hypot(x - p.x0, y - p.y0) >= TAP_SLOP_PX) moved = true; }
      pts.delete(id);
      clearPress();
      if (phase === 'pan') {
        if (pts.size === 0) {
          emit({ type: 'pan-end' });
          // A quick touch that only rolled a little is a tap, though the
          // page followed it by those few pixels.
          if (!moved && maxFingers === 1 && now - startedAt <= TAP_MAX_MS) emit({ type: 'tap', x: p.x, y: p.y, id });
          finishAll();
        }
        return;
      }
      if (phase === 'pinch') {
        if (pts.size < 2) { emit({ type: 'pinch-end' }); phase = 'done'; }
        if (pts.size === 0) finishAll();
        return;
      }
      if (pts.size > 0) return; // wait for the other fingers
      const quick = now - startedAt;
      if (phase === 'pending' && !moved) {
        // A long press whose timer could not run in time (a busy main
        // thread): the event times still tell it apart from a tap.
        if (quick >= LONG_PRESS_MS) emit({ type: 'long-press', x: p.x, y: p.y, id });
        else if (quick <= TAP_MAX_MS) emit({ type: 'tap', x: p.x, y: p.y, id });
      }
      else if (phase === 'multi' && !moved && !palm && quick <= MULTI_TAP_MAX_MS && multiTap(now)) {
        if (maxFingers === 2) emit({ type: 'undo' });
        else if (maxFingers === 3) emit({ type: 'redo' });
      }
      finishAll();
    },

    cancel(id) {
      if (!pts.has(id)) return;
      pts.delete(id);
      clearPress();
      if (phase === 'pan') emit({ type: 'pan-end' });
      else if (phase === 'pinch') emit({ type: 'pinch-end' });
      if (phase !== 'idle' && phase !== 'done') emit({ type: 'abort' });
      phase = pts.size ? 'done' : 'idle';
      if (!pts.size) finishAll();
    },

    /** Drop everything (a pen came down): end a running pan or pinch. */
    reset() {
      if (phase === 'pan') emit({ type: 'pan-end' });
      else if (phase === 'pinch') emit({ type: 'pinch-end' });
      finishAll();
    },
  };
}
