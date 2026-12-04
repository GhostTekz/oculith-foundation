// Whether this start follows the death of the page's web process (Android):
// MainActivity.restartAfterRendererGone marks it before it restarts the app,
// and DocumentPlugin.takeRendererGone reads the mark once. The drawings of
// the session then come back on their pages. A kill for any other reason
// (the user swiping the app away, a force-stop) starts empty, as before.

/** True once after a restart for a dead page process; false otherwise. */
export async function rendererWasGone(op = defaultOp) {
  try { return !!(await op('takeRendererGone', {}))?.gone; } catch { return false; }
}

function defaultOp(op, args) {
  return globalThis.window?.__TAURI__?.core?.invoke('mobile_document_op', { op, args });
}
