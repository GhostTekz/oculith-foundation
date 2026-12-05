// The app's one watch on native answers (native-watchdog.js): the document
// plugin's calls (core/platform.js) and the field plugin's (mobile/field-bridge.js)
// go through `watchNative`. The wake call is DocumentPlugin.ping.

import { createNativeWatchdog } from './native-watchdog.js';

const core = () => (typeof window !== 'undefined' ? window.__TAURI__?.core : null);

const watchdog = createNativeWatchdog({
  poke: (note) => core()?.invoke('mobile_document_op', { op: 'ping', args: { note } }),
  report: (e) => {
    if (e.kind === 'overdue') console.warn(`[native] ${e.name} #${e.id}: no answer after ${e.ms} ms; wake call ${e.pokes}`);
    else console.warn(`[native] ${e.name} #${e.id}: the answer came after ${e.ms} ms and ${e.pokes} wake call(s)`);
  },
});

// Calls that wait on the user in another app (a picker, the camera, the
// share sheet): not poked while the page is behind it.
const WAITS_ON_USER = new Set(['pick', 'create', 'pickFile', 'folderPick', 'cameraCapture', 'shareCommit', 'printPdf']);

/**
 * A native call under the watch. `name` is the operation's name.
 * @template T
 * @param {string} name
 * @param {() => Promise<T>} start
 * @returns {Promise<T>}
 */
export function watchNative(name, start) {
  return watchdog.watch(name, start, { whileHidden: !WAITS_ON_USER.has(name) });
}

/** The last native calls and their times: { recent: [...], totals: {...} }. */
export function nativeCallTimes() {
  return { recent: watchdog.recent(), totals: watchdog.totals() };
}

// Read by the acceptance runs.
if (typeof globalThis !== 'undefined') globalThis.__ocudrawNativeCalls = nativeCallTimes;
