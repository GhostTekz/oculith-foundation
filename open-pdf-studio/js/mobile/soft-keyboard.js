// The on-screen keyboard for a field the app itself put the focus in.
//
// Android raises the keyboard when the user taps a text field. A field
// focused by the page (a note opened again by a tap on its pin) gets the
// caret, but the keyboard does not always come with it: the note then looks
// ready for typing and takes none. An Android text field that takes the focus
// brings the keyboard up; so does this, by asking the native side to show it
// for the focused field (DocumentPlugin.showKeyboard).
//
// Asked once the field has the focus and once more a moment later (the tap
// that opened the field may still be on its way through the page and can
// lower the keyboard again). Never when the field lost the focus or is gone:
// the user moved on, and the keyboard is not theirs to get back.

const defaults = {
  show: async () => (await import('../core/platform.js')).mobileShowKeyboard(),
  hide: async () => (await import('../core/platform.js')).mobileHideKeyboard(),
  // The focus settled: after a frame and the tasks it queued.
  settle: () => new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
    else setTimeout(resolve, 16);
  }),
  active: () => (typeof document !== 'undefined' ? document.activeElement : null),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** When the keyboard is asked for after the focus (ms). */
export const KEYBOARD_ASK_MS = [0, 350];

/**
 * Brings the keyboard up for `field`, which already has the focus. Resolves
 * to the number of times it was asked for (0: the field was not focused).
 * @param {{isConnected?: boolean}} field
 * @param {object} [io] show, active, wait (tests)
 */
export async function raiseKeyboardFor(field, io = {}) {
  const { show, active, wait } = { ...defaults, ...io };
  let asked = 0;
  for (const ms of KEYBOARD_ASK_MS) {
    if (ms > 0) await wait(ms);
    if (!field || field.isConnected === false || active() !== field) break;
    try {
      await show();
      asked += 1;
    } catch (e) {
      console.warn('[keyboard] could not be shown:', e?.message ?? e);
      break;
    }
  }
  return asked;
}

// The keyboard after a field gives it up.
//
// A typed note that closes takes its field away. When the field is removed
// while it still has the focus, the focus falls to the page and the Android
// keyboard stays up with nothing to type into (half the screen, and the next
// Back only lowers it). A field that loses the focus first takes the
// keyboard down with it. So the field gives up the focus as it closes -
// unless what was pressed takes typing itself (another note, any text
// field): then the keyboard stays, with no lowering and raising in between.

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** Whether `el` takes typing (the keyboard belongs to it). */
export function takesKeyboard(el) {
  if (!el || el.nodeType !== undefined && el.nodeType !== 1) return false;
  if (el.disabled || el.readOnly) return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has(String(el.type ?? '').toLowerCase());
  return false;
}

/** 'keep' when `next` (what has the focus now, or was pressed) takes typing; else 'hide'. */
export function keyboardAfter(next) {
  return takesKeyboard(next) ? 'keep' : 'hide';
}

/**
 * `field` gives up the keyboard: blurred while it still has the focus,
 * unless `next` takes typing. Returns true when it was blurred.
 * @param {{blur?: Function}|null} field
 * @param {object|null} next what has the focus now, or what was pressed
 * @param {{active?: Function}} [io] (tests)
 */
export function releaseKeyboard(field, next, io = {}) {
  const active = io.active || defaults.active;
  if (!field || active() !== field) return false;
  if (keyboardAfter(next) === 'keep') return false;
  field.blur?.();
  return true;
}

// The press in progress: what a press does (a tap that opens another note,
// a field) is only done when it ends, so the keyboard waits for that.
const pressed = new Set();
let pressWaiters = [];
function trackPresses() {
  if (typeof window === 'undefined' || trackPresses.on) return;
  trackPresses.on = true;
  const up = (e) => {
    pressed.delete(e.pointerId);
    if (pressed.size) return;
    const waiting = pressWaiters;
    pressWaiters = [];
    for (const resolve of waiting) resolve();
  };
  window.addEventListener('pointerdown', (e) => pressed.add(e.pointerId), true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
}
trackPresses();

/** How long the keyboard waits at most for a press to end (ms). */
export const PRESS_WAIT_MS = 1500;

function pressEnded() {
  if (!pressed.size) return Promise.resolve();
  return new Promise((resolve) => {
    pressWaiters.push(resolve);
    setTimeout(resolve, PRESS_WAIT_MS);
  });
}
defaults.pressEnded = pressEnded;

/**
 * Once the press in progress has ended and the focus has settled, lowers the
 * keyboard when nothing that takes typing has the focus (a note closed with
 * its field gone or passed over, a dialog over a field). A keyboard for a
 * field that has the focus then (another note, a text field) stays, with no
 * lowering and raising in between. Resolves to true when it asked for the
 * keyboard to go down.
 * @param {{hide?: Function, active?: Function, settle?: Function, pressEnded?: Function}} [io] (tests)
 */
export async function lowerKeyboardIfIdle(io = {}) {
  const { hide, active, settle, pressEnded: ended } = { ...defaults, ...io };
  await ended();
  await settle();
  if (keyboardAfter(active()) === 'keep') return false;
  try {
    await hide();
    return true;
  } catch (e) {
    console.warn('[keyboard] could not be lowered:', e?.message ?? e);
    return false;
  }
}
