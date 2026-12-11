// Content derived from a document's markups and kept up to date on its own:
// a table placed on the sheet that lists markups, a tag that numbers them.
// Such an update runs a little after the edit it follows (a panel collects
// the changes first), so a save started right after an edit could take its
// snapshot before the update and then see the update land while it writes:
// "The document changed while saving", for no edit of the user.
//
// The save settles them instead. Before it takes its snapshot it asks every
// registered updater to bring the document's derived content up to date
// now, so the file holds the markups and what follows from them together.
// While the save writes, an automatic update waits (saveInProgress,
// afterSave) and runs once the save is done. An edit of the user during the
// save still fails it, as before: the save never writes a file that mixes
// two states of the document.

import { markupReadsHeld, markupReadsReleased } from './markup-read-hold.js';

const updaters = new Set();
// A settle that keeps finding work (an updater that waits on something
// that keeps changing) ends after this many passes; the save's own check
// then decides.
const MAX_PASSES = 3;
// An updater that has not finished after this long is not waited for any
// longer: the save goes on, and its own check (the document changed while
// saving) decides. A save never hangs on derived content.
export const SETTLE_WAIT_MS = 2000;

/**
 * Register `settle(doc)`: it brings the derived content of `doc` up to date
 * now, before a save takes its snapshot (it may return a promise). Returns
 * the function that removes it.
 */
export function registerDerivedUpdates(settle) {
  if (typeof settle !== 'function') throw new TypeError('registerDerivedUpdates needs a function');
  const entry = { settle };
  updaters.add(entry);
  return () => { updaters.delete(entry); };
}

/**
 * Run every registered updater for `doc` (the saver, right before its
 * snapshot). An updater that fails is logged and the save goes on with the
 * content as it is. When an updater waited (returned a promise), another
 * pass follows, so an edit made meanwhile is settled too; the snapshot is
 * taken in the same task as the last pass.
 */
export async function settleDerivedUpdates(doc) {
  if (!doc) return;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const waiting = [];
    for (const { settle } of [...updaters]) {
      try {
        const result = settle(doc);
        if (result && typeof result.then === 'function') waiting.push(result);
      } catch (error) {
        console.warn('[save] a derived update failed before the save:', error);
      }
    }
    if (!waiting.length) return;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), SETTLE_WAIT_MS); });
    const results = await Promise.race([Promise.allSettled(waiting), late]);
    clearTimeout(timer);
    if (!results) {
      console.warn(`[save] a derived update took longer than ${SETTLE_WAIT_MS} ms; saving without waiting for it`);
      return;
    }
    for (const result of results) {
      if (result.status === 'rejected') console.warn('[save] a derived update failed before the save:', result.reason);
    }
  }
}

/** Whether a save is writing `doc`: an automatic update waits for afterSave(doc). */
export function saveInProgress(doc) {
  return markupReadsHeld(doc);
}

/** Resolves once no save is writing `doc`. */
export function afterSave(doc) {
  return markupReadsReleased(doc);
}
