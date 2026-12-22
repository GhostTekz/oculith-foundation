// A drawing picked through the plain file input: the phone viewer's fallback
// when the system picker cannot be reached (MobileApp.jsx). The input hands
// over the file's bytes and its bare name, nothing more: no path and no
// document the app could write back to, and nothing to check a save against.
//
// In the app it therefore opens as a copy (an untitled document under the
// picked name, held in the app's own backing file): Save asks where to save
// it (Save As, the system's create-document picker) and never writes a path
// made of the bare name. Said once when it opens. The browser build keeps
// the name as the document's (its save is a download, which replaces no file).

import { readOnlyWords } from './read-only-document.js';

/**
 * Open the picked file. `beforeLoad` runs once its tab is there (the viewer
 * binds its page elements); `say(text)` shows the note. Resolves to the
 * document.
 * @param {{ name?: string, arrayBuffer: () => Promise<ArrayBuffer> }} file
 * @param {{ inApp: boolean, say: (text: string) => void, beforeLoad?: () => void }} options
 */
export async function openFileInputPick(file, { inApp, say, beforeLoad = () => {} }) {
  const [{ loadPDF, openUntitledPDFBytes }, { createTab }, { state }] = await Promise.all([
    import('../pdf/loader.js'), import('../ui/chrome/tabs.js'), import('../core/state.js'),
  ]);
  const data = new Uint8Array(await file.arrayBuffer());
  const name = String(file?.name || '');
  if (inApp) {
    beforeLoad();
    // Nothing is unsaved yet: closing it loses nothing, the original is untouched.
    const doc = await openUntitledPDFBytes(data, name, { unsaved: false });
    if (doc?.pdfDoc) say(readOnlyWords().openedAsCopy);
    return doc || null;
  }
  const { index } = createTab(name);
  await new Promise((r) => setTimeout(r, 0));
  beforeLoad();
  await loadPDF(name, index, data);
  return state.documents[index] || null;
}
