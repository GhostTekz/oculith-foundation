// Keep the tablet's screen on while a drawing is open and being worked on
// (FLAG_KEEP_SCREEN_ON through the field plugin; a window flag, no wake
// lock). It holds while the user touched, drew or typed in the last
// `keepScreenAwakeMinutes` minutes (0: as long as a drawing is open), and
// lets the screen sleep as usual once the tablet has been put down. Turned
// off with Preferences ▸ Behavior ▸ Keep the screen on, or by a company
// preset (managed configuration).

/**
 * Whether the screen should stay on now.
 * enabled: the preference; hasDocument: a drawing is open; visible: the app
 * is in front; lastActivity/now: ms; idleMinutes: 0 = no idle limit.
 */
export function shouldKeepAwake({ enabled, hasDocument, visible, lastActivity, now, idleMinutes }) {
  if (!enabled || !hasDocument || !visible) return false;
  const limit = Number(idleMinutes);
  if (!Number.isFinite(limit) || limit <= 0) return true;
  return now - lastActivity < limit * 60_000;
}

/** The idle limit in minutes from the preferences (default 10, 0..240). */
export function keepAwakeMinutes(prefs) {
  const v = Number(prefs?.keepScreenAwakeMinutes);
  if (!Number.isFinite(v) || v < 0) return 10;
  return Math.min(240, Math.round(v));
}

const CHECK_MS = 30_000;
const ACTIVITY_THROTTLE_MS = 2_000;

/**
 * Starts the controller. deps: { getPrefs, hasDocument, setAwake, now?,
 * win?, doc? } (injectable for tests). Returns a stop function that also
 * turns the flag off.
 */
export function startKeepAwake(deps) {
  const win = deps.win || window;
  const doc = deps.doc || document;
  const now = deps.now || (() => Date.now());
  let lastActivity = now();
  let lastActivityEval = 0;
  let current = null;

  const evaluate = () => {
    const prefs = deps.getPrefs() || {};
    const want = shouldKeepAwake({
      enabled: prefs.keepScreenAwake !== false,
      hasDocument: !!deps.hasDocument(),
      visible: doc.visibilityState !== 'hidden',
      lastActivity,
      now: now(),
      idleMinutes: keepAwakeMinutes(prefs),
    });
    if (want !== current) {
      current = want;
      Promise.resolve(deps.setAwake(want)).catch(() => { current = null; });
    }
    return want;
  };

  const onActivity = () => {
    lastActivity = now();
    // Waking from idle must not wait for the next tick; otherwise throttle.
    if (current === false || lastActivity - lastActivityEval > ACTIVITY_THROTTLE_MS) {
      lastActivityEval = lastActivity;
      evaluate();
    }
  };
  const opts = { capture: true, passive: true };
  for (const type of ['pointerdown', 'keydown', 'wheel']) win.addEventListener(type, onActivity, opts);
  doc.addEventListener('visibilitychange', evaluate);
  win.addEventListener('ocudraw:keep-awake-changed', evaluate);
  const timer = setInterval(evaluate, CHECK_MS);
  evaluate();

  return function stop() {
    clearInterval(timer);
    for (const type of ['pointerdown', 'keydown', 'wheel']) win.removeEventListener(type, onActivity, opts);
    doc.removeEventListener('visibilitychange', evaluate);
    win.removeEventListener('ocudraw:keep-awake-changed', evaluate);
    current = false;
    Promise.resolve(deps.setAwake(false)).catch(() => {});
  };
}

/** The app's controller (main.js on a tablet). */
export async function installKeepAwake() {
  const [{ state }, { setKeepAwake }, { createRoot, createEffect, on }] = await Promise.all([
    import('../core/state.js'), import('./field-bridge.js'), import('solid-js'),
  ]);
  const hasDocument = () => (state.documents || []).some((d) => d && (d.pdfDoc || d.filePath));
  const stop = startKeepAwake({ getPrefs: () => state.preferences, hasDocument, setAwake: setKeepAwake });
  // A drawing opened or closed: decide now, not at the next tick.
  const dispose = createRoot((disposeRoot) => {
    createEffect(on(() => [(state.documents || []).length, hasDocument(), state.preferences?.keepScreenAwake,
      state.preferences?.keepScreenAwakeMinutes], () => window.dispatchEvent(new Event('ocudraw:keep-awake-changed')), { defer: true }));
    return disposeRoot;
  });
  return () => { dispose(); stop(); };
}
