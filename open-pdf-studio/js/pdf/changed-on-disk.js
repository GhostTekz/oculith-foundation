// What happens when a save finds that the document's file is no longer the
// one the editor last read or wrote (disk-identity.js): another program or
// person changed it, or it is gone. The save wrote nothing. The user chooses,
// in one dialog (ChangedOnDiskDialog.jsx):
//
// - Save a copy…: Save As, starting from a name made from the original's, so
//   both versions exist;
// - Reload from disk: this window's unsaved changes are discarded (their
//   number is stated, and asked about once more when there are any) and the
//   file is opened again as it is now;
// - Overwrite anyway: the save runs again and replaces the file whatever it
//   holds. Never the default, and drawn as the dangerous choice;
// - Cancel: nothing happens; the document stays unsaved. The default: it has
//   the focus when the dialog opens, so Enter cancels as Esc does.
//
// One case has fewer choices ('unreadable'): a large file that is read piece
// by piece was written in place by another program, so the version this
// window opened can no longer be read. No save can be built from it, to the
// file or to a copy, and offering those would only bring the question back.
// Reload from disk and Cancel remain; Cancel leaves the markups in the
// window, from where they can still be exported.
//
// A save nobody can answer for does not come here: it rejects and the
// document stays unsaved (saver.js, `changedOnDisk: 'refuse'`).

import { documentName, isContentUri } from '../core/document-name.js';

/**
 * How many changes of `doc` are not in its file: the undo steps since the
 * last save, 0 for an unmodified document, or null when that cannot be
 * counted (the saved point was undone past, or a change left no undo step).
 */
export function unsavedChangeCount(doc, undoLength) {
  if (!doc?.modified) return 0;
  const saved = doc.savedUndoStackLength;
  if (!Number.isInteger(saved) || saved < 0 || !Number.isInteger(undoLength) || undoLength <= saved) return null;
  return undoLength - saved;
}

/**
 * The path a copy starts from in the file dialog: the original's folder and
 * name with `word` added ("Plan (copy).pdf"). A tablet document has no
 * folder to name: its display name only.
 */
export function copyPathFor(path, word = 'copy') {
  const name = documentName(path) || 'document.pdf';
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '.pdf';
  const copy = `${stem} (${word})${ext}`;
  if (!path || isContentUri(path)) return copy;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut >= 0 ? path.slice(0, cut + 1) + copy : copy;
}

const asking = new WeakSet();
let queue = Promise.resolve();

async function appDeps() {
  const [{ default: i18next }, saver, tabs, loader, { state }, { undoStackOf }, { openDialog }] = await Promise.all([
    import('../i18n/config.js'), import('./saver.js'), import('../ui/chrome/tabs.js'), import('./loader.js'),
    import('../core/state.js'), import('../core/undo-stacks.js'), import('../solid/stores/dialogStore.js'),
  ]);
  return {
    copyWord: () => i18next.t('dialogs:changedOnDisk.copyWord', { defaultValue: 'copy' }),
    undoLength: (doc) => undoStackOf(doc)?.length ?? 0,
    ask: (data) => new Promise((resolve) => openDialog('changed-on-disk', { ...data, resolve })),
    saveAs: (doc, suggestedPath) => saver.savePDFAs(doc, { suggestedPath }),
    save: (doc, saveAsPath, opties) => saver.savePDF(saveAsPath, opties, doc),
    // The tab is closed without saving and the file opened again: every
    // cache, the lock and the working copies go the way they do on a close.
    reload: async (doc, path) => {
      const index = state.documents.indexOf(doc);
      const view = { page: doc?.currentPage, scale: doc?.scale };
      if (index < 0 || !await tabs.closeTab(index, true)) return false;
      // The discarded changes leave the crash-recovery file now, not at its
      // next write: a crash in between would offer them back, over a file
      // they were not made on (crash-recovery-runtime.js).
      window.dispatchEvent(new CustomEvent('ocudraw:document-discarded'));
      const { index: opened } = tabs.createTab(path);
      await loader.loadPDFIfNeeded(path, opened);
      await restoreView(state.documents[opened], view, () => import('./renderer.js'));
      return true;
    },
  };
}

/**
 * Back to the sheet and zoom the window showed before the reload, as far as
 * the file on disk still has that sheet. A view that cannot be put back is
 * left as the file opened: never a reason for the reload to fail.
 */
export async function restoreView(doc, view, renderer) {
  try {
    const pages = Number(doc?.pdfDoc?.numPages) || 0;
    if (!doc || !pages) return false;
    const { goToPage, setZoom } = await renderer();
    if (Number.isFinite(view?.scale) && view.scale > 0 && view.scale !== doc.scale) await setZoom(view.scale);
    const page = Math.min(Math.trunc(view?.page) || 1, pages);
    if (page > 1 && page !== doc.currentPage) await goToPage(page, { skipHistory: true });
    return true;
  } catch (error) {
    console.warn('[changed-on-disk] the view was not put back after the reload:', error?.message ?? error);
    return false;
  }
}

/**
 * Ask what to do about a refused save and do it. Resolves to true when the
 * document's changes were saved (a copy, or over the file), false otherwise.
 * @param {object} doc
 * @param {import('./disk-identity.js').ChangedOnDiskError} refusal
 * @param {{ saveAsPath?: string|null, opties?: object }} save  the save that was refused
 */
export async function resolveChangedOnDisk(doc, refusal, { saveAsPath = null, opties = {} } = {}, deps = null) {
  // One question per document at a time: a second save of it while the
  // question is open (Ctrl+S again) is answered by the first.
  if (asking.has(doc)) return false;
  asking.add(doc);
  let choice = null;
  const d = deps || await appDeps();
  const path = refusal?.path || doc?.saveTargetPath || doc?.filePath || null;
  try {
    // The dialog host shows one dialog of a name: questions about two
    // documents (Save All) are asked one after the other.
    const asked = queue.then(() => d.ask({
      fileName: documentName(path) || doc?.fileName || '',
      how: refusal?.how || 'content',
      unsaved: unsavedChangeCount(doc, d.undoLength(doc)),
    }));
    queue = asked.then(() => undefined, () => undefined);
    choice = await asked;
  } finally {
    asking.delete(doc);
  }
  // The opened version cannot be read: only Reload and Cancel were offered,
  // and neither of the saving choices is acted on whatever came back.
  const unreadable = refusal?.how === 'unreadable';
  if (choice === 'copy' && !unreadable) return !!await d.saveAs(doc, copyPathFor(path, d.copyWord()));
  if (choice === 'overwrite' && !unreadable) {
    return !!await d.save(doc, saveAsPath, { ...opties, changedOnDisk: 'overwrite', zonderHandtekeningVraag: true });
  }
  if (choice === 'reload') await d.reload(doc, path);
  return false;
}
