// The words on the buttons of a confirmation.
//
// A confirming button names what it does (Delete, Save, Reset, Open), and the
// other one is Cancel. Never Yes and No: those only mean something after the
// question has been read, and a prompt that is answered many times a day is
// answered from its buttons. Android's own dialogs label the positive button
// with the action ("Start" and "Cancel" in its guide), Microsoft's and
// GNOME's guidelines ask for a specific verb, and so does every review of
// confirmation dialogs the tablet work drew on.
//
// Pure (no Solid, no DOM): the in-app prompt (ConfirmDialog.jsx) and the
// system's own boxes (ask through the dialog plug-in) both take their labels
// from here.

/** The verbs a confirming button can carry: keys of the common translations. */
export const CONFIRM_VERBS = Object.freeze(['ok', 'delete', 'save', 'apply', 'reset', 'open']);

/**
 * The labels of the in-app prompt's two buttons: `{ confirm, cancel }`.
 * @param {{ confirm?: string }} data what the caller passed to showConfirm
 * @param {(key: string) => string} t translates in the common namespace
 */
export function confirmLabels(data, t) {
  const verb = CONFIRM_VERBS.includes(data?.confirm) ? data.confirm : 'ok';
  return { confirm: t(verb), cancel: t('cancel') };
}

/**
 * The button labels for a question the system's own box asks (the dialog
 * plug-in's `ask`, which says Yes and No when given none): the action's
 * name and Cancel. The system puts them in its own order.
 * @param {string} action the label of the confirming button, translated
 * @param {string} cancel the word for Cancel, translated
 */
export function askLabels(action, cancel) {
  const ok = String(action || '').replace(/\s*(\.\.\.|…)\s*$/u, '').trim();
  return ok && cancel ? { okLabel: ok, cancelLabel: String(cancel) } : {};
}
