// A finger or pen tap leaves no focus behind on the control it pressed.
//
// A tap on a button focuses it, as a click does. With a mouse that is the
// desktop's habit; on a tablet it left the button focused after its work was
// done: the next key (a keyboard on the tablet, a pen button, the Back key)
// made the focus ring appear on a button the user had long left, the
// tooltip for keyboard focus showed, and Enter or Space pressed it again.
// Android works the same way in its "touch mode": a finger or pen puts the
// device in touch mode, where tapped buttons take no focus; a key press
// leaves it.
//
// So after a tap (finger or pen, never mouse or keyboard) the control that
// took the focus with it gives it up again, once the tap's click has done its
// work. What the click did with the focus stays: a dialog that opened and
// took the focus keeps it, and so does a text field (its keyboard belongs to
// it), a select (its picker is open) or a range or date input. A tapped
// control inside a dialog hands the focus to the dialog itself, so Tab and
// Escape still stay with that dialog. The keyboard is untouched: a key press
// leaves touch mode, and the focus Tab and the arrow keys move stays where
// it is.
//
// `inTouchMode()` also tells code that would put the focus back on a control
// (a closing dialog returning it to the button that opened it) that the last
// press was a finger or pen.

import { takesKeyboard } from '../mobile/soft-keyboard.js';

/** Input types that act as buttons: a tap on one leaves no focus. */
const BUTTON_INPUTS = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'image']);

/** What the focus goes to inside a dialog when a tapped control gives it up. */
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

/** A control that opts out (keeps the focus a tap gives it). */
const KEEP_SELECTOR = '[data-keep-tap-focus]';

/**
 * Popups that stay open while the focus is in them: a menu and its items (a
 * context menu closes when the focus leaves it, a submenu row opens on a tap
 * by taking the focus), and a control whose popup is open. Taking the focus
 * from them closed the whole menu at the tap that opened a submenu. A note
 * being typed (StickyNotePopup.jsx) is marked data-keep-tap-focus.
 */
const HOLDS_FOCUS_SELECTOR = '[role="menu"], [role="menubar"], [role="menuitem"], [role="menuitemcheckbox"], '
  + '[role="menuitemradio"], [aria-expanded="true"]';

/**
 * Whether `el`, focused by a tap, gives the focus up again: buttons, links,
 * and anything made focusable with tabindex >= 0 (list rows, tabs, handles).
 * Never a field that takes typing, a select, an input other than a
 * button-like one, a place the app focuses itself (tabindex="-1": dialogs,
 * panes), a menu or a control with its popup open (they close when the focus
 * leaves them), or a control marked data-keep-tap-focus.
 * @param {any} el
 */
export function releasesFocusAfterTap(el) {
  if (!el || (el.nodeType !== undefined && el.nodeType !== 1)) return false;
  if (typeof el.closest === 'function' && (el.closest(KEEP_SELECTOR) || el.closest(HOLDS_FOCUS_SELECTOR))) return false;
  if (takesKeyboard(el)) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT') return BUTTON_INPUTS.has(String(el.type ?? '').toLowerCase());
  if (tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'IFRAME' || tag === 'BODY' || tag === 'HTML') return false;
  if (tag === 'BUTTON' || tag === 'SUMMARY') return true;
  if (tag === 'A' && el.hasAttribute?.('href')) return true;
  const tabindex = el.getAttribute?.('tabindex');
  return tabindex != null && tabindex !== '' && Number(tabindex) >= 0;
}

/** Whether a pointerType is a finger or a pen. */
const isTouchPointer = (type) => type === 'touch' || type === 'pen';

/**
 * The tap-focus rules on a document, without listening (tests drive the
 * handlers). `schedule(fn)` runs fn once the click has been handled.
 * @param {{ doc: any, schedule?: (fn: () => void) => void }} env
 */
export function createTouchFocus({ doc, schedule = (fn) => setTimeout(fn, 0) }) {
  let touch = false;
  // The controls the press in progress put the focus on.
  let pressFocused = new Set();
  // The controls that took the focus since the tap's click began: the one it
  // pressed, and one its work gave the focus back to (a closing dialog's
  // opener, a closing menu's button).
  let watching = null;

  const release = (control, focused) => {
    const active = doc.activeElement;
    if (!active || !releasesFocusAfterTap(active)) return;
    if (active !== control && !focused.has(active)) return;
    const dialog = typeof active.closest === 'function' ? active.closest(DIALOG_SELECTOR) : null;
    active.blur?.();
    if (dialog && dialog.isConnected !== false && doc.activeElement !== dialog) dialog.focus?.({ preventScroll: true });
  };

  return {
    /** The last press was a finger or a pen (and no key since). */
    inTouchMode: () => touch,
    onPointerDown(e) { touch = isTouchPointer(e?.pointerType); pressFocused = new Set(); },
    onTouchStart() { touch = true; pressFocused = new Set(); },
    onKeyDown() { touch = false; },
    onFocusIn(e) {
      if (!e?.target) return;
      if (touch) pressFocused.add(e.target);
      if (watching) watching.add(e.target);
    },
    onClick(e) {
      if (!e?.isTrusted) return; // a click made by code
      const type = typeof e.pointerType === 'string' && e.pointerType ? e.pointerType : null;
      // A click with no pointer behind it is the keyboard's (Enter, Space).
      if (type ? !isTouchPointer(type) : (!touch || e.detail === 0)) return;
      // The control this tap pressed: the focus it took, or one around what
      // was tapped. A control focused before (by the keyboard) that the tap
      // did not press keeps its focus.
      const active = doc.activeElement;
      const target = e.target;
      const pressed = !!active && (pressFocused.has(active) || active === target
        || (typeof active.contains === 'function' && !!target && active.contains(target)));
      const control = pressed ? active : null;
      const focused = new Set();
      watching = focused;
      schedule(() => {
        if (watching === focused) watching = null;
        release(control, focused);
      });
    },
  };
}

let installed = null;

/** Whether the last press was a finger or pen (false before install). */
export function inTouchMode() {
  return !!installed?.inTouchMode();
}

/** Listen on the window: called once at start-up (ui/setup.js). */
export function installTouchFocusRelease(win = typeof window === 'undefined' ? null : window) {
  if (!win || installed) return;
  const rules = createTouchFocus({ doc: win.document });
  installed = rules;
  const capture = { capture: true, passive: true };
  win.addEventListener('pointerdown', rules.onPointerDown, capture);
  win.addEventListener('touchstart', rules.onTouchStart, capture);
  win.addEventListener('keydown', rules.onKeyDown, capture);
  win.addEventListener('focusin', rules.onFocusIn, capture);
  win.addEventListener('click', rules.onClick, capture);
}
