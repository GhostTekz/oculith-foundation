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
