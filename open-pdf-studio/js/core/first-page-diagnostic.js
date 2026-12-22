// The startup diagnostics note, once per run, that a document's page was
// drawn on screen: its PDFium bitmap ('raster') or its vector content
// ('vector'). The installers' start checks open a small PDF and wait for
// this line, so a build that starts but cannot show a drawing fails there.
// Nothing about the document (name, path, size, page) is written.

let noted = false;

/** @param {'raster'|'vector'} kind */
export function noteFirstPageShown(kind, invoke = globalThis.window?.__TAURI__?.core?.invoke) {
  if (noted) return false;
  noted = true;
  try {
    void invoke?.('startup_diagnostic', { phase: 'document-page-shown', detail: kind })?.catch?.(() => {});
  } catch { /* diagnostics never throw */ }
  return true;
}

/** Tests only: forget that a page was noted. */
export function resetFirstPageShownForTests() {
  noted = false;
}
