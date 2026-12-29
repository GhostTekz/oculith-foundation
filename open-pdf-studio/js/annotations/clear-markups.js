// Clear Page Markups and Clear All Markups (Edit menu), after the user
// confirmed. On a large set the markups of a page are read when it is shown:
// a clear of the pages read so far would leave the others in the file, so
// the pages it covers are read first. One undo step brings everything back.

import { getActiveDocument } from '../core/state.js';
import { recordClearAll, recordClearPage } from '../core/undo-manager.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';
import i18next from '../i18n/config.js';
import { everyPageRead } from './read-every-page.js';

const tr = (key, defaultValue, vars = {}) => i18next.t(`clearMarkups.${key}`, { defaultValue, ...vars });
const unread = (count) => tr('unread', 'The markups of {{count}} pages could not be read. Nothing was cleared.', { count });

/** Whether `doc` is still in front (undo records there); the user is told when not. */
function inFront(doc) {
  if (getActiveDocument() === doc) return true;
  updateStatusMessage(tr('otherDrawing', 'Clear stopped: another drawing is in front now. Nothing was cleared.'));
  return false;
}

/** True when there is a markup to clear, or a page whose markups are not read yet. */
export async function mayHaveMarkups(doc) {
  if (!doc) return false;
  if (doc.annotations.length) return true;
  const { markupPagesState } = await import('../pdf/loader.js');
  const { loaded, total } = markupPagesState(doc);
  return loaded < total;
}

/** Clear the markups of every page of `doc`. Resolves true when that was done; else nothing changed. */
export async function clearAllMarkups(doc) {
  const read = await everyPageRead(doc, { cancelled: () => tr('cancelled', 'Clear cancelled: nothing was cleared.'), unread });
  if (!read || !inFront(doc)) return false;
  recordClearAll(doc.annotations);
  doc.annotations = [];
  return true;
}

/** Clear the markups of page `page` of `doc`, as clearAllMarkups. */
export async function clearPageMarkups(doc, page) {
  const ready = () => !doc._annotationPagesReady || doc._annotationPagesReady.has(page);
  // A page change during the read can give the number to another page.
  const epoch = doc._annotationPagesEpoch || 0;
  if (!ready()) {
    const { ensureAnnotationsForPage } = await import('../pdf/loader.js');
    await ensureAnnotationsForPage(page, doc).catch((error) => console.warn('[markups] reading the page failed:', error?.message ?? error));
    if (!inFront(doc)) return false;
    if (!ready() || epoch !== (doc._annotationPagesEpoch || 0)) {
      updateStatusMessage(unread(1));
      return false;
    }
  }
  recordClearPage(page, doc.annotations);
  doc.annotations = doc.annotations.filter((a) => a.page !== page);
  return true;
}
