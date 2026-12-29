// Every page's markups in the model before a command that must cover the
// whole document whatever pages were shown so far (an XFDF export or import,
// Clear All Markups). The pages left are read as when they are shown
// (pdf/loader.js readAllMarkups: their annotation dictionaries, never a
// page's content or a render), with the page count on the progress toast and
// a Cancel button.

import { state } from '../core/state.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';
import i18next from '../i18n/config.js';

const wholeReads = new WeakMap(); // document -> Promise<result> of its read under way

/**
 * Resolves true when every page of `doc` is read. Otherwise the caller must
 * change and write nothing, and the user is told why: cancelled, or pages
 * that could not be read.
 * @param {object} doc
 * @param {{ cancelled: () => string, unread: (count: number) => string }} say the caller's own words
 */
export async function everyPageRead(doc, say) {
  if (!doc?.pdfDoc) return true;
  // One read of a drawing at a time: a second command asked for while it
  // runs waits for the same read (and its Cancel).
  let read = wholeReads.get(doc);
  if (!read) {
    read = readEveryPage(doc).finally(() => { if (wholeReads.get(doc) === read) wholeReads.delete(doc); });
    wholeReads.set(doc, read);
  }
  const result = await read;
  if (result.complete) return true;
  if (result.cancelled) {
    // The Cancel button closed the toast.
    updateStatusMessage(say.cancelled());
    return false;
  }
  const progress = await import('../solid/stores/printProgressStore.js');
  if (!state.documents.includes(doc)) progress.sluitPrintProgress();
  else progress.failPrintProgress(say.unread(Math.max(1, result.total - result.loaded)));
  return false;
}

async function readEveryPage(doc) {
  const { markupPagesState, readAllMarkups } = await import('../pdf/loader.js');
  const before = markupPagesState(doc);
  if (before.loaded >= before.total) return { complete: true };
  const progress = await import('../solid/stores/printProgressStore.js');
  const label = ({ loaded, total }) => i18next.t('xfdf.readingPages', { defaultValue: 'Reading markups: page {{loaded}} of {{total}}', loaded, total });
  const controller = new AbortController();
  progress.startPrintProgress(label(before), {
    actie: { label: i18next.t('cancel', { defaultValue: 'Cancel' }), uitvoeren: () => controller.abort() },
  });
  let result;
  try {
    result = await readAllMarkups(doc, {
      signal: controller.signal,
      onProgress: (now) => { if (!controller.signal.aborted) progress.updatePrintProgress(label(now), now.total ? now.loaded / now.total : 0); },
    });
  } catch (error) {
    console.warn('[markups] reading every page failed:', error?.message ?? error);
    result = { complete: false, cancelled: controller.signal.aborted, ...markupPagesState(doc) };
  }
  if (result.complete) progress.sluitPrintProgress();
  return result;
}
