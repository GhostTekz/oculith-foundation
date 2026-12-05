// One footer order for every dialog, the platform's: the buttons sit at the
// right; on Windows and Linux the affirmative button comes first and the safe
// one (Cancel, Close) last (Microsoft's dialog guidance), on macOS the default
// button is at the trailing end with Cancel to its left (Apple HIG), and so
// it is on Android and iPadOS (Material dialogs: the confirming action at the
// trailing edge, the dismissing one before it). Any other action (Reset to
// Defaults, Clear, Import…) keeps its place before them.
//
//   Windows, Linux:          [other …]            [Primary] [Cancel]
//   macOS, Android, iPadOS:  [other …]            [Cancel] [Primary]
//
// The other actions sit at the left edge unless the footer lays itself out
// with a spacer.
//
// Dialogs mark the buttons with data-dialog-action="primary" / "cancel";
// without a mark, a class with "primary" in it is the primary button and a
// button labelled Cancel or Close (in the current language) is the safe one.
// The order is applied with CSS `order`, so Solid keeps owning the nodes.

import { isMacPlatform } from '../commands/shortcut-display.js';

const PRIMARY_CLASS = /(^|[\s-])primary(\s|$)/;

/** Whether the platform puts the primary button last (see above). */
export function primaryLast({ mac = isMacPlatform(), mobile = false } = {}) {
  return !!(mac || mobile);
}

function norm(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Classify the footer's buttons: { primary, dismiss } (either may be null).
 *  `pair`: in a footer of exactly two buttons, the one that is not the safe
 *  one is the primary even without a mark (Cancel + Apply). */
export function footerRoles(footer, dismissLabels, { pair = false } = {}) {
  const buttons = [...footer.querySelectorAll('button')];
  const labels = new Set([...dismissLabels].map(norm));
  const dismiss = buttons.find((b) => b.dataset.dialogAction === 'cancel')
    || buttons.findLast((b) => labels.has(norm(b.textContent)))
    || null;
  const primary = buttons.find((b) => b !== dismiss && b.dataset.dialogAction === 'primary')
    || buttons.find((b) => b !== dismiss && PRIMARY_CLASS.test(b.className))
    || (pair && dismiss && buttons.length === 2 ? buttons.find((b) => b !== dismiss) : null)
    || null;
  return { primary, dismiss };
}

/** Put the action pair at the right in the platform's order (see above),
 *  and the other actions at the left. */
export function orderFooter(footer, dismissLabels, { mac = isMacPlatform() } = {}, roles = {}) {
  const { primary, dismiss } = footerRoles(footer, dismissLabels, roles);
  for (const el of footer.querySelectorAll('[data-dialog-ordered]')) {
    el.style.order = '';
    el.style.marginInlineEnd = '';
    delete el.dataset.dialogOrdered;
  }
  const mark = (el, style) => { Object.assign(el.style, style); el.dataset.dialogOrdered = 'true'; };
  if (primary) mark(primary, { order: mac ? '2' : '1' });
  if (dismiss) mark(dismiss, { order: mac ? '1' : '2' });
  // The footer's own children that hold neither button are the other
  // actions; the last of them pushes the action pair to the right.
  const actions = [primary, dismiss].filter(Boolean);
  if (actions.length && !footer.querySelector('[class*="spacer"]')) {
    const holder = (el) => [...footer.children].find((c) => c === el || c.contains(el));
    const actionKids = new Set(actions.map(holder));
    const others = [...footer.children].filter((c) => !actionKids.has(c) && !c.matches('[hidden]'));
    const last = others.at(-1);
    if (last) mark(last, { marginInlineEnd: 'auto' });
  }
  return { primary, dismiss };
}
