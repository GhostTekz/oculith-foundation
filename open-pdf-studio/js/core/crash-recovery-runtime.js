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
import { isTauri, invoke, mobileDocumentExists, authorizePath, extractFileName } from './platform.js';
import { isContentUri } from './document-name.js';
import { state, findDocumentByPath } from './state.js';
import { rawOf, undoStackOf } from './undo-stacks.js';
import { applyRecoveredMarkups, missingEntry, parseRecovery, recoverySignature, recoverySnapshot, withCarried } from './crash-recovery.js';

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

// The entries the running autosave keeps in every write; null until it runs
// (the kept markups of the previous run are then not answered yet).
let keptEntries = null;

/**
 * The app closes and every drawing was closed (saved or given up). The file
 * goes, except for what is still to be offered: markups kept for later, and
 * those of drawings that were not there or could not be put back.
 */
export async function endCrashRecovery() {
  if (!isTauri() || keptEntries === null) return;
  if (keptEntries.length === 0) { await clearCrashRecovery(); return; }
  try {
    await invoke('crash_recovery_save', { data: JSON.stringify(withCarried(recoverySnapshot([]), keptEntries)) });
  } catch (e) { console.warn('[crash-recovery] keeping markups for later failed', e); }
}

/**
 * What an answer of the recovery question asks for. Only the Restore and
 * Discard buttons are answers; anything else (Keep for later, and a question
 * closed without a button: a tap beside it or Back on a tablet, Escape or the
 * window's close on the desktop, all of which the dialog plugin reports as
 * its cancel button) keeps the markups for the next start. A box that gives
 * its standard answer for a labelled button ('Yes', 'No') is read as that
 * button.
 * @param {string} answer the dialog's answer (a button's label)
 * @param {{restore: string, discard: string}} labels
 * @returns {'restore'|'discard'|'later'}
 */
export function recoveryChoice(answer, labels) {
  if (answer === labels.restore || answer === 'Yes') return 'restore';
  if (answer === labels.discard || answer === 'No') return 'discard';
  return 'later';
}

/** @returns {Promise<'restore'|'discard'|'later'>} */
async function ask(message, title) {
  const labels = {
    restore: i18next.t('dialogs:crashRecovery.restore', { defaultValue: 'Restore' }),
    discard: i18next.t('dialogs:crashRecovery.discard', { defaultValue: 'Discard' }),
    later: i18next.t('dialogs:crashRecovery.later', { defaultValue: 'Keep for later' }),
  };
  const dialog = window.__TAURI__?.dialog;
  // Three buttons, so that closing the question is not Discard: with two
  // (Restore and Discard as the cancel button) the plugin answers Discard for
  // a box closed without a choice, and the markups were deleted by a tap
  // beside the question.
  if (dialog?.message) {
    const answer = await dialog.message(message, {
      title,
      kind: 'warning',
      buttons: { yes: labels.restore, no: labels.discard, cancel: labels.later },
    });
    return recoveryChoice(answer, labels);
  }
  return window.confirm(message) ? 'restore' : 'discard';
}

/** Say which drawings kept their unsaved markups in the file because they could not be put back. */
async function tellNotRestored(entries, title) {
  const files = [...new Set(entries.map((entry) => entry.fileName || extractFileName(entry.filePath)))].join('\n');
  const message = `${i18next.t('dialogs:crashRecovery.notRestored', {
    defaultValue: 'The unsaved markups of these drawings could not be put back. They are kept and offered again at the next start:',
  })}\n\n${files}`;
  try { await window.__TAURI__?.dialog?.message?.(message, { title, kind: 'warning' }); } catch { /* the markups stay kept */ }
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
 * What the file at `path` holds now (pdf/disk-identity.js), read without
 * asking and only in the parts the identity is made of (about 130 KB,
 * whatever the size). Null when the path may not be read without a question,
 * and for a tablet document: its provider has no range read here, and a
 * whole read of a large set at restore is not worth the memory (as before,
 * nothing is known of it then).
 */
export async function fileIdentityNow(path, {
  allowed = (p) => authorizePath(p),
  openRange = async (p) => (await import('../pdf/file-range.js')).FileRangeSource.open(p),
} = {}) {
  if (typeof path !== 'string' || !path || isContentUri(path)) return null;
  if (!await allowed(path)) return null;
  const { identityFromReads } = await import('../pdf/disk-identity.js');
  const source = await openRange(path);
  try {
    return await identityFromReads(source.length, (begin, end) => source.read(begin, end));
  } finally {
    await source.close();
  }
}

/**
 * Offer the unsaved markups of the crash-recovery file. `openFiles(paths)`
 * opens drawings and resolves when they are loaded (main.js).
 * `kept`: the file stays as it was (not answered, or not checkable);
 * `carried`: the entries every later write of the file keeps.
 * @returns {Promise<{offered: number, restored: number, kept?: boolean, carried?: object[]}>}
 */
export async function offerCrashRecovery({ openFiles, notice = null }) {
  if (!isTauri()) return { offered: 0, restored: 0 };
  if (notice) console.error(`[crash-recovery] the page was reloaded after its web process ended (${notice.reason})`);
  let snapshot = null;
  try { snapshot = parseRecovery(await invoke('crash_recovery_load')); } catch { snapshot = null; }
  if (!snapshot) return { offered: 0, restored: 0 };

  const present = [];
  // Drawings that are not there now, or whose presence could not be checked:
  // not offered, and carried into every later write of the file (`carried`).
  // One that stays missing is dropped after a month (missingEntry).
  const unchecked = [];
  for (const entry of snapshot.documents) {
    const there = await documentPresence(entry.filePath);
    if (there === 'present') {
      const { missingSince, ...found } = entry;
      present.push(found);
    } else if (there === 'unknown') unchecked.push(entry);
    else {
      const missing = missingEntry(entry);
      if (missing) unchecked.push(missing);
    }
  }
  if (present.length === 0) {
    // Only when every drawing has been missing for a month does the file go.
    if (unchecked.length) return { offered: 0, restored: 0, kept: true, carried: unchecked };
    await clearCrashRecovery();
    return { offered: 0, restored: 0 };
  }

  diagnostic('crash-recovery-offered');
  // A drawing can have two entries (withCarried).
  const paths = [...new Set(present.map((entry) => entry.filePath))];
  const count = paths.length;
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
  // A question that could not be shown is not an answer either.
  let choice = 'later';
  try { choice = await ask(message, title); } catch { choice = 'later'; }
  if (choice === 'later') {
    // Nothing restored and nothing given up: the file stays as it is, and
    // every drawing it holds rides along in the writes that follow, so the
    // question comes again at the next start.
    return { offered: count, restored: 0, kept: true, carried: [...present, ...unchecked] };
  }
  if (choice === 'discard') {
    await clearCrashRecovery();
    // Discard is for what was offered; the unchecked drawings stay.
    return { offered: count, restored: 0, carried: unchecked };
  }

  await openFiles(paths, { activate: true });
  let restored = 0;
  // Drawings that did not open (in use, a password not given, no longer
  // readable) or no longer fit their markups: these stay in the file too.
  const left = [];
  const done = new Set();
  for (const entry of present) {
    const index = findDocumentByPath(entry.filePath);
    const doc = index === -1 ? null : state.documents[index];
    if (!doc?.pdfDoc) { left.push(entry); continue; }
    try {
      const result = await applyRecoveredMarkups(doc, entry, {
        ensurePage: async (page, d) => (await import('../pdf/loader.js')).ensureAnnotationsForPage(page, d),
        // What the load reads after the first sheet (loader.js expectFileReads).
        wholeFile: (d) => d._catalogApplied,
        identityNow: fileIdentityNow,
        newerInDocument: done.has(entry.filePath),
      });
      if (!result.skipped) done.add(entry.filePath);
      if (result.rescaled) (await import('../annotations/measurement.js')).recalculateMeasurementsOf(doc);
      if (result.skipped) {
        console.warn(`[crash-recovery] markups of a drawing not restored (${result.skipped})`);
        left.push(entry);
      }
      restored += result.restored;
    } catch (e) {
      console.warn('[crash-recovery] restoring markups failed', e);
      left.push(entry);
    }
  }
  await redraw();
  diagnostic('crash-recovery-restored');
  if (left.length) await tellNotRestored(left, title);
  return { offered: count, restored, ...(left.length ? { kept: true } : {}), carried: [...left, ...unchecked] };
}

/**
 * Keep the crash-recovery file current while the app runs.
 * @returns {() => void} stop
 */
export function startCrashRecoveryAutosave({ intervalMs = AUTOSAVE_INTERVAL_MS, keepExisting = false, carried = [] } = {}) {
  if (!isTauri()) return () => {};
  keptEntries = carried;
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
      // Synchronous read only. Copying thousands of marks through reactive
      // getters creates proxies for every vertex and can stall the canvas.
      // recoverySnapshot still detaches each record before the first await.
      const documents = state.documents.map(rawOf);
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
      // A failed write has no durable signature. Retry even if the drawing
      // stays unchanged, instead of waiting for the forced refresh.
      lastSignature = null;
      console.warn('[crash-recovery] autosave failed', e);
    } finally {
      busy = false;
      if (again) { again = false; lastSignature = null; void tick(); }
    }
  };
  // Start each periodic check a little early. During a drag, reserve the
  // remaining time for the gesture. Never delay a check past the original
  // interval, even if the operator keeps drawing.
  const margin = Math.min(400, Math.floor(intervalMs / 10));
  let pending = null;
  const timer = setInterval(() => {
    if (pending !== null) return;
    if (margin > 0 && (state.isDrawing || state.isDragging || state.isResizing || state.isPanning || state.isRubberBanding)) {
      pending = setTimeout(() => { pending = null; void tick(); }, margin);
    } else {
      void tick();
    }
  }, intervalMs - margin);
  // Leaving the app (another app on top, the app swiped away, the screen
  // off): write now. The system may end a process in the background at any
  // moment, and swiping it away gives no warning at all. The Android shell
  // also says so when the activity stops (MainActivity.kt, ocudraw:app-stop).
  const now = () => {
    clearTimeout(pending);
    pending = null;
    lastSignature = null;
    void tick();
  };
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
    clearTimeout(pending);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', now);
    window.removeEventListener('ocudraw:document-saved', now);
    window.removeEventListener('ocudraw:document-discarded', now);
    window.removeEventListener('ocudraw:app-stop', now);
  };
}
