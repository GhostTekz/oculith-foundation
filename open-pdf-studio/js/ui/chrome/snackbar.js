// A short message at the bottom of the window with up to three actions
// ("Photo added to the drawing · Move · Change · Undo"). One at a time: a new one replaces
// the old. It goes after `ms` (6 s by default) or when an action is taken.
// The bar itself: solid/components/Snackbar.jsx, mounted on first use.

import { createSignal } from 'solid-js';

export const SNACKBAR_MS = 6000;

const [current, setCurrent] = createSignal(null);
export const currentSnackbar = current;

let timer = 0;
let seq = 0;
let mounted = false;

function mount() {
  if (mounted || typeof document === 'undefined') return;
  mounted = true;
  import('../../solid/components/Snackbar.jsx').then((m) => m.mountSnackbar()).catch(() => { mounted = false; });
}

/**
 * Shows `text` with `actions` ([{ id?, label, run }]). Returns the
 * snackbar's id, which hideSnackbar(id) takes.
 */
export function showSnackbar({ text, actions = [], ms = SNACKBAR_MS } = {}) {
  mount();
  const id = ++seq;
  clearTimeout(timer);
  const was = current();
  if (was) notifyHidden(was.id);
  setCurrent({ id, text: String(text || ''), actions: actions.slice(0, 3) });
  if (ms > 0) timer = setTimeout(() => hideSnackbar(id), ms);
  return id;
}

const hiddenListeners = new Set();
/** Calls `fn(id)` when a snackbar goes (timed out, closed, or replaced). */
export function onSnackbarHidden(fn) {
  hiddenListeners.add(fn);
  return () => hiddenListeners.delete(fn);
}
function notifyHidden(id) {
  for (const fn of [...hiddenListeners]) { try { fn(id); } catch { /* a listener's own problem */ } }
}

/** Hides the snackbar (only the one with `id`, when given). */
export function hideSnackbar(id = null) {
  const now = current();
  if (!now || (id !== null && now.id !== id)) return;
  clearTimeout(timer);
  setCurrent(null);
  notifyHidden(now.id);
}

/** Runs an action of the shown snackbar and hides it. */
export function runSnackbarAction(index) {
  const now = current();
  const action = now?.actions?.[index];
  hideSnackbar(now?.id ?? null);
  if (action?.run) Promise.resolve().then(() => action.run()).catch((e) => console.warn('[snackbar]', e));
}
