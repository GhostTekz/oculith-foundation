// A drawing the tablet may read but not save over. Its provider says so
// (a drawing picked from the picker's "Documents" category: the system's
// media store opens those for reading only), or refuses the write when it
// comes. Said in words when it opens; Save then makes a copy the person
// chooses (Save As), with every markup; the original is left as it is. A set
// too large for Save As on the tablet gets the large-set notice, with the
// markup export as the way to keep the work.

import i18next from '../i18n/config.js';
import { isContentUri } from '../core/document-name.js';

const tr = (key, defaultValue) => i18next.t(`readOnlyHere.${key}`, { defaultValue });

// The words of a refused write, from the document plugin ("this document is
// read-only here"), from the media store ("Media is read-only") or from a
// read-only file system.
const READ_ONLY_REFUSAL = /read-only here|media is read-only|read-only file system|\bEROFS\b/i;

/** Whether an error is a provider's refusal to write the document. */
export function isReadOnlyRefusal(error) {
  return READ_ONLY_REFUSAL.test(String(error?.message ?? error ?? ''));
}

/** Whether `doc` is a drawing the tablet cannot save over. */
export function readOnlyHere(doc) {
  return !!doc && !doc.isUntitled && isContentUri(doc.filePath) && doc._readOnlyHere === doc.filePath;
}

/** Note that `doc` cannot be saved over (at its current URI). */
export function markReadOnly(doc) {
  if (doc && isContentUri(doc.filePath)) doc._readOnlyHere = doc.filePath;
}

/** The words: the note at open, and the notice when a large set cannot be saved. */
export function readOnlyWords() {
  return {
    open: tr('open', 'Read-only here: this drawing can be read but not saved over. Save makes a copy you choose.'),
    openLarge: tr('openLarge', 'Read-only here: this set can be read but not saved over. Export your markups as XFDF to keep them.'),
    savingCopy: tr('savingCopy', 'This drawing is read-only here. Choose where to save a copy with your markups.'),
    refusedTitle: tr('refusedTitle', 'Read-only here'),
    refused: tr('refused', 'This drawing could not be saved over: it is read-only here. Your markups are still open. Save a copy you choose?'),
    saveCopy: tr('saveCopy', 'Save a copy'),
    cancel: tr('cancel', 'Not now'),
    large: tr('large', 'This set is read-only here and too large to save as a copy on the tablet. Your changes are kept in recovery on this tablet. To keep your markups safely, export them now as an XFDF file and import that file into the drawing on a computer.'),
    // A file picked through the plain file input: no place to save back to (file-input-open.js).
    openedAsCopy: tr('openedAsCopy', 'Opened as a copy: this file was picked without a place the app can save to. Save asks where to save a copy; the original stays as it is.'),
  };
}

/**
 * When a drawing has just opened from a content URI: ask its provider
 * whether it can be written; if not, note it and say so on the status line.
 * Resolves to whether it is read-only.
 * @param {object|null} doc
 * @param {{ info: (uri: string) => Promise<{writable?: boolean}|null>, say: (text: string) => void, large?: (doc: object) => Promise<boolean> }} deps
 */
export async function checkAccessAtOpen(doc, { info, say, large = async () => false }) {
  if (!doc || doc.isUntitled || !isContentUri(doc.filePath)) return false;
  const uri = doc.filePath;
  let answer = null;
  try { answer = await info(uri); } catch { answer = null; }
  // Only a plain "not writable" counts; no answer leaves Save as it was.
  if (answer?.writable !== false || doc.filePath !== uri) return false;
  markReadOnly(doc);
  let tooLarge = false;
  try { tooLarge = await large(doc); } catch { tooLarge = false; }
  say(tooLarge ? readOnlyWords().openLarge : readOnlyWords().open);
  return true;
}

/**
 * Save of a read-only drawing: a copy the person chooses (Save As), or for a
 * set too large for that, the large-set notice with the markup export.
 * @param {object} doc
 * @param {{ large: boolean, saveAs: (doc: object) => Promise<boolean>, largeNotice: (doc: object, message: string) => Promise<unknown>, say: (text: string) => void }} deps
 */
export async function saveReadOnly(doc, { large, saveAs, largeNotice, say }) {
  const words = readOnlyWords();
  if (large) {
    await largeNotice(doc, words.large);
    return false;
  }
  say(words.savingCopy);
  return saveAs(doc);
}

/**
 * A write the provider refused: the drawing is read-only from now on, and
 * the person is offered a copy instead of the raw error.
 * @param {object} doc
 * @param {{ large: boolean, ask: (q: object) => Promise<string|null>, saveAs: (doc: object) => Promise<boolean>, largeNotice: (doc: object, message: string) => Promise<unknown> }} deps
 */
export async function offerCopyAfterRefusal(doc, { large, ask, saveAs, largeNotice }) {
  markReadOnly(doc);
  const words = readOnlyWords();
  if (large) {
    await largeNotice(doc, words.large);
    return false;
  }
  const choice = await ask({
    title: words.refusedTitle,
    message: words.refused,
    choices: [{ id: 'cancel', label: words.cancel }, { id: 'copy', label: words.saveCopy, primary: true }],
  });
  return choice === 'copy' ? saveAs(doc) : false;
}
