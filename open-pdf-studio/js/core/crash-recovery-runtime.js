// Crash recovery in the running app (the model is crash-recovery.js).
//
// - After start: if the page came back after its web process ended (the
//   native shell reloads it, src-tauri/src/webview_recovery.rs), or the
//   crash-recovery file holds unsaved markups from a run that did not close
//   normally, the user is asked whether to restore them. The drawings are
//   opened again and their markups put back, marked as unsaved.
// - While running: every few seconds, when the open drawings changed, the
//   unsaved markups are written to the crash-recovery file; with nothing
//   unsaved the file is removed.

import i18next from '../i18n/config.js';
import { isTauri, invoke, isContentUri, mobileDocumentExists } from './platform.js';
import { state, findDocumentByPath } from './state.js';
import { undoStackOf } from './undo-stacks.js';
import { applyRecoveredMarkups, parseRecovery, recoverySignature, recoverySnapshot, withCarried } from './crash-recovery.js';

export const AUTOSAVE_INTERVAL_MS = 5000;
// With unsaved changes, write at least this often even when the fingerprint
// did not move (a property edit that left no history step).
const AUTOSAVE_FORCE_MS = 60000;

function diagnostic(phase) {
  try { void invoke('startup_diagnostic', { phase, detail: null })?.catch?.(() => {}); } catch { /* never throws */ }
}

/** How the page's last web process ended, once; null when it did not (or outside the desktop app). */
export async function takeWebviewTermination() {
  if (!isTauri()) return null;
  try { return (await invoke('webview_termination_notice')) || null; } catch { return null; }
}

/** Remove the crash-recovery file. */
export async function clearCrashRecovery() {
  if (!isTauri()) return;
  try { await invoke('crash_recovery_clear'); } catch (e) { console.warn('[crash-recovery] clear failed', e); }
}

async function ask(message, title) {
  const dialog = window.__TAURI__?.dialog;
  if (dialog?.ask) {
    return dialog.ask(message, {
      title,
      kind: 'warning',
      okLabel: i18next.t('dialogs:crashRecovery.restore', { defaultValue: 'Restore' }),
      cancelLabel: i18next.t('dialogs:crashRecovery.discard', { defaultValue: 'Discard' }),
    });
  }
  return window.confirm(message);
}

async function redraw() {
  try {
    const { refreshAnnotationLayers } = await import('../solid/stores/annotationLayersStore.js');
    refreshAnnotationLayers();
    const { redrawAnnotations, redrawContinuous } = await import('../annotations/rendering.js');
    if (state.documents[state.activeDocumentIndex]?.viewMode === 'continuous') redrawContinuous();
    else redrawAnnotations();
  } catch (e) {
    console.warn('[crash-recovery] redraw failed', e);
  }
}

/**
 * Whether a recovered drawing is still there: 'present', 'gone', or
 * 'unknown' when that cannot be told. A content URI (Android) asks the
 * document's provider; a path asks the native side, whose check sees past
 * the fs plugin's scope (a path this run has not opened yet).
 * @returns {Promise<'present'|'gone'|'unknown'>}
 */
export async function documentPresence(path, { exists = mobileDocumentExists, fileExists = (p) => invoke('file_exists', { path: p }) } = {}) {
  try {
    const there = isContentUri(path) ? await exists(path) : await fileExists(path);
    return there ? 'present' : 'gone';
  } catch {
    return 'unknown';
  }
}

/**
 * Offer the unsaved markups of the crash-recovery file. `openFiles(paths)`
 * opens drawings and resolves when they are loaded (main.js).
 * @returns {Promise<{offered: number, restored: number}>}
 */
export async function offerCrashRecovery({ openFiles, notice = null }) {
  if (!isTauri()) return { offered: 0, restored: 0 };
  if (notice) console.error(`[crash-recovery] the page was reloaded after its web process ended (${notice.reason})`);
  let snapshot = null;
  try { snapshot = parseRecovery(await invoke('crash_recovery_load')); } catch { snapshot = null; }
  if (!snapshot) return { offered: 0, restored: 0 };

  const present = [];
  // Drawings whose presence could not be checked: not offered now, and
  // carried into every later write of the file (`carried`), never dropped.
  const unchecked = [];
  for (const entry of snapshot.documents) {
    const there = await documentPresence(entry.filePath);
    if (there === 'present') present.push(entry);
    else if (there === 'unknown') unchecked.push(entry);
  }
  if (present.length === 0) {
    // Only when every drawing is known to be gone does the file go.
    if (unchecked.length) return { offered: 0, restored: 0, kept: true, carried: unchecked };
    await clearCrashRecovery();
    return { offered: 0, restored: 0 };
  }

  diagnostic('crash-recovery-offered');
  const count = present.length;
  const title = i18next.t('dialogs:crashRecovery.title', { defaultValue: 'Recover unsaved markups' });
  const message = notice
    ? i18next.t('dialogs:crashRecovery.afterReload', {
      count,
      defaultValue: 'The drawing view stopped unexpectedly and was reloaded. Unsaved markups of {{count}} drawing(s) were kept. Restore them?',
    })
    : i18next.t('dialogs:crashRecovery.afterRestart', {
      count,
      defaultValue: 'The app did not close normally last time. Unsaved markups of {{count}} drawing(s) were kept. Restore them?',
    });
  let restore = false;
  try { restore = await ask(message, title); } catch { restore = false; }
  if (!restore) {
    await clearCrashRecovery();
    // Discard is for what was offered; the unchecked drawings stay.
    return { offered: count, restored: 0, carried: unchecked };
  }

  await openFiles(present.map((entry) => entry.filePath), { activate: true });
  const { ensureAnnotationsForPage } = await import('../pdf/loader.js');
  let restored = 0;
  for (const entry of present) {
    const index = findDocumentByPath(entry.filePath);
    const doc = index === -1 ? null : state.documents[index];
    if (!doc?.pdfDoc) continue;
    try {
      const result = await applyRecoveredMarkups(doc, entry, {
        ensurePage: (page, d) => ensureAnnotationsForPage(page, d),
        // What the load reads after the first sheet (loader.js expectFileReads).
        wholeFile: (d) => d._catalogApplied,
      });
      if (result.skipped) console.warn(`[crash-recovery] markups of a drawing not restored (${result.skipped})`);
      restored += result.restored;
    } catch (e) {
      console.warn('[crash-recovery] restoring markups failed', e);
    }
  }
  await redraw();
  diagnostic('crash-recovery-restored');
  return { offered: count, restored, carried: unchecked };
}

/**
 * Keep the crash-recovery file current while the app runs.
 * @returns {() => void} stop
 */
export function startCrashRecoveryAutosave({ intervalMs = AUTOSAVE_INTERVAL_MS, keepExisting = false, carried = [] } = {}) {
  if (!isTauri()) return () => {};
  let lastSignature = null;
  let lastWrite = 0;
  // A file from before is removed on the first tick with nothing unsaved,
  // unless the offer of its markups failed (`keepExisting`): then it stays
  // until there is something new to write.
  let hasFile = !keepExisting;
  let busy = false;
  let again = false;
  const tick = async () => {
    // A write asked for while one runs (a save landing mid-write) runs after it.
    if (busy) { again = true; return; }
    busy = true;
    try {
      const documents = state.documents;
      const signature = recoverySignature(documents, (doc) => undoStackOf(doc)?.length || 0);
      const anyUnsaved = documents.some((doc) => doc?.modified);
      const due = anyUnsaved && Date.now() - lastWrite >= AUTOSAVE_FORCE_MS;
      if (signature === lastSignature && !due) return;
      lastSignature = signature;
      // The entries the start could not check ride along (withCarried).
      const snapshot = withCarried(recoverySnapshot(documents), carried);
      if (snapshot.documents.length > 0) {
        await invoke('crash_recovery_save', { data: JSON.stringify(snapshot) });
        hasFile = true;
        lastWrite = Date.now();
      } else if (hasFile) {
        await invoke('crash_recovery_clear');
        hasFile = false;
      }
    } catch (e) {
      console.warn('[crash-recovery] autosave failed', e);
    } finally {
      busy = false;
      if (again) { again = false; lastSignature = null; void tick(); }
    }
  };
  const timer = setInterval(() => { void tick(); }, intervalMs);
  // Leaving the app (another app on top, the app swiped away, the screen
  // off): write now. The system may end a process in the background at any
  // moment, and swiping it away gives no warning at all. The Android shell
  // also says so when the activity stops (MainActivity.kt, ocudraw:app-stop).
  const now = () => { lastSignature = null; void tick(); };
  const onVisibility = () => { if (document.visibilityState === 'hidden') now(); };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', now);
  window.addEventListener('ocudraw:app-stop', now);
  // A save just made a drawing clean: its entry leaves the file now, not on
  // the next tick. A process killed in those seconds offered the markups of a
  // drawing that was already saved (a Restore would add them a second time).
  window.addEventListener('ocudraw:document-saved', now);
  // Unsaved changes were given up for the file on disk (Reload from disk):
  // they are not offered back after a crash in the seconds that follow.
  window.addEventListener('ocudraw:document-discarded', now);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', now);
    window.removeEventListener('ocudraw:document-saved', now);
    window.removeEventListener('ocudraw:document-discarded', now);
    window.removeEventListener('ocudraw:app-stop', now);
  };
}
