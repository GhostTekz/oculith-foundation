// Native message and file boxes open over their window on Linux.
//
// The dialog plugin's Linux backend shows its boxes without a parent window,
// so a Wayland compositor may put them anywhere on the desktop, off the screen
// the app is on, where the app looks frozen until the box is found. On Linux
// the plugin's calls (`message`, `ask`, `confirm`, `open`, `save`, and the
// `alert` and `confirm` it puts on the window) are sent to the native
// `parented_message` and `parented_file_dialog` commands instead, which show
// the same boxes as children of the window that asked
// (src-tauri/src/parented_dialog.rs). They take the plugin's arguments and give
// its answers, so no caller changes. Other systems keep the plugin as it is:
// there it gives its boxes their parent itself.

// The plugin's button sets, as it sends them (its guest code).
export function buttonSpec(buttons) {
  if (buttons === undefined) return undefined;
  if (typeof buttons === 'string') return buttons;
  if ('ok' in buttons && 'cancel' in buttons) return { OkCancelCustom: [buttons.ok, buttons.cancel] };
  if ('yes' in buttons && 'no' in buttons && 'cancel' in buttons) {
    return { YesNoCancelCustom: [buttons.yes, buttons.no, buttons.cancel] };
  }
  if ('ok' in buttons) return { OkCustom: buttons.ok };
  return undefined;
}

/** The plugin's dialog functions, shown through `invoke(command, args)`. */
export function parentedDialogs(invoke) {
  const show = (message, options) => invoke('parented_message', {
    message: String(message),
    title: options?.title,
    kind: options?.kind,
    buttons: buttonSpec(options?.buttons),
  });
  const twoWay = (fallbackOk, fallbackCancel, standard) => async (message, options) => {
    const o = typeof options === 'string' ? { title: options } : options;
    const custom = o?.okLabel || o?.cancelLabel;
    const ok = o?.okLabel ?? fallbackOk;
    const answer = await show(message, {
      title: o?.title,
      kind: o?.kind,
      buttons: custom ? { ok, cancel: o.cancelLabel ?? fallbackCancel } : standard,
    });
    return answer === ok;
  };
  return {
    message: (message, options) => {
      const o = typeof options === 'string' ? { title: options } : options ? { ...options } : options;
      if (o && !o.buttons && o.okLabel) o.buttons = { ok: o.okLabel };
      return show(message, o);
    },
    ask: twoWay('Yes', 'No', 'YesNo'),
    confirm: twoWay('Ok', 'Cancel', 'OkCancel'),
    open: (options = {}) => invoke('parented_file_dialog', { save: false, options }),
    save: (options = {}) => invoke('parented_file_dialog', { save: true, options }),
  };
}

function onLinux(win) {
  try {
    const type = win.__TAURI__?.os?.type?.();
    if (type) return type === 'linux';
  } catch { /* fall back to the user agent */ }
  return /Linux/i.test(win.navigator?.userAgent || '') && !/Android/i.test(win.navigator?.userAgent || '');
}

/**
 * Send the plugin's boxes through the parented commands, on Linux in the
 * desktop app. Returns whether it did.
 */
export function installParentedDialogs(win = globalThis.window) {
  const dialog = win?.__TAURI__?.dialog;
  const invoke = win?.__TAURI__?.core?.invoke;
  if (!dialog || Object.isFrozen(dialog) || typeof invoke !== 'function' || !onLinux(win)) return false;
  const boxes = parentedDialogs((command, args) => invoke(command, args));
  // The shell is asked once whether it has the parented commands; until it
  // says yes (and wherever it does not, such as a page run without them),
  // every box is the plugin's own, as before.
  const own = { message: dialog.message, ask: dialog.ask, confirm: dialog.confirm, open: dialog.open, save: dialog.save };
  const ownAlert = win.alert, ownConfirm = win.confirm;
  let available = null;
  const parented = () => {
    available ??= Promise.resolve().then(() => invoke('parented_dialogs_available')).then((v) => v === true, () => false);
    return available;
  };
  for (const name of Object.keys(own)) {
    if (typeof own[name] !== 'function') continue;
    dialog[name] = async (...args) => ((await parented()) ? boxes[name](...args) : own[name].apply(dialog, args));
  }
  win.alert = (message) => {
    void parented().then((yes) => (yes ? boxes.message(String(message)) : ownAlert?.call(win, message))).catch(() => {});
  };
  win.confirm = async (message) => ((await parented()) ? boxes.confirm(String(message)) : ownConfirm?.call(win, message));
  return true;
}
