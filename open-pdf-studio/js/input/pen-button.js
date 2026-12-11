// A pen's side button as the Android shell reports it (MainActivity.kt):
// the S Pen's side button (BUTTON_STYLUS_PRIMARY), the OnePlus Stylo's
// (KEYCODE_F21) and the stylus button keys of Android 14. They do not reach
// the page as pointer buttons, so the shell sends 'ocudraw:pen-button'
// ({down}) and nothing is typed.
//
// The button does what the barrel button does on a pen whose button the
// page does see (pointer-policy.js penEraseMode): it erases.
// - Held (longer than a click, or with a stroke while held): the eraser
//   while it is held, the tool before it after.
// - Clicked: the eraser stays; the next click goes back to the tool before.
//
// Click or hold is decided at release, from how long the button was down.
// The shell sends each change with the event's own time ({at}, and a key's
// {downTime}), so a release that reaches the page late (the main thread busy
// rendering) is still timed as the hand did it. Without those times (desktop,
// browser) the page's clock times it. Nothing waits on a timer: the eraser
// comes on at press either way, and only the release decides whether it
// stays, so a late release never shows a hold first.
//
// Pure: the tool is read and set through the functions passed in.

export const PEN_BUTTON_CLICK_MS = 400;

const time = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function createPenButton({ getTool, setTool, now = () => performance.now() }) {
  let held = null;       // { at, keyAt, from, stroked }
  let toggledFrom = null; // the tool a click switched away from
  return {
    /**
     * The button went down or up. times: the shell's event times, if any
     * ({at} when it moved, {downTime} when a key went down; one clock).
     */
    button(down, times) {
      if (down) {
        if (held) return;
        held = { at: now(), keyAt: time(times?.at), from: getTool(), stroked: false };
        if (held.from !== 'eraser') setTool('eraser');
        return;
      }
      const b = held;
      held = null;
      if (!b) return;
      const upAt = time(times?.at);
      const downAt = time(times?.downTime) ?? b.keyAt;
      const heldMs = upAt !== null && downAt !== null ? upAt - downAt : now() - b.at;
      const click = !b.stroked && heldMs < PEN_BUTTON_CLICK_MS;
      if (b.from === 'eraser') {
        // Already erasing: a click goes back to the tool a click left.
        if (click) { setTool(toggledFrom || 'select'); toggledFrom = null; }
        return;
      }
      if (click) { toggledFrom = b.from; return; }
      setTool(b.from);
    },
    /** A pen stroke began: with the button held, it is a held button. */
    stroke() { if (held) held.stroked = true; },
    get held() { return !!held; },
  };
}
