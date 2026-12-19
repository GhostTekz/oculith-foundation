// When the Android app checks for, and installs, an update (self-update.js).
// Pure, for tests.

/**
 * The startup check runs only when the user has not turned "Check for
 * updates when the app starts" off (the same setting as the desktop). With
 * it off the app makes no update request at all.
 */
export function startupCheckAllowed(preferences) {
  return preferences?.checkForUpdatesOnStart !== false;
}

/**
 * Work that an install would lose: an unsaved document, or text being
 * typed. The update waits for it ("installs when you save").
 */
export function hasUnsavedWork(documents, activeElement = null) {
  if ((documents || []).some((d) => d && d.modified)) return true;
  return !!(activeElement && (activeElement.isContentEditable || activeElement.closest?.('[contenteditable="true"]')));
}

/**
 * A check asked for by hand that joined the quiet check at start is told
 * that check's outcome. When the quiet check left a newer version for later
 * because of the rollout share (`withheld: 'rollout'`), the person's own
 * check has to be made: asked for, it takes the version at once. A held
 * release (`withheld: 'hold'`) stays not offered.
 */
export function askedCheckAgain(result) {
  return result?.state === 'upToDate' && result?.withheld === 'rollout';
}

// The one line a release carries when nobody wrote notes for it: the
// product, the version and the build it was made from.
const BUILD_LINE = /^[^\n]{1,120} \d+\.\d+\.\d+ from [0-9a-f]{7,64}\.?$/iu;

/**
 * The notes to show under "What's new" after an update, or '' for none.
 * A release without written notes still carries one generated line that
 * names its build ("<product> <version> from <commit>."). That line tells
 * the person nothing, so it counts as no notes; anything else shows as it
 * was written.
 */
export function releaseNotes(notes) {
  const text = String(notes ?? '').trim();
  return BUILD_LINE.test(text) ? '' : text;
}

/**
 * What "What's new" shows after an update: notes the update manifest
 * carried, when someone wrote them; else the notes the installed version
 * ships (whats-new-notes.js) in `lang`, or English when that language has
 * none, one per line; else '' ("This update has no release notes.").
 * The dialog is shown by the new version after its first start, so its own
 * notes are the notes of what was installed. Pure, for tests.
 * @param {*} manifestNotes
 * @param {Record<string, readonly string[]>} ownNotes
 * @param {string} [lang]
 */
export function notesToShow(manifestNotes, ownNotes, lang = 'en') {
  const written = releaseNotes(manifestNotes);
  if (written) return written;
  const clean = (lines) => (Array.isArray(lines) ? lines.map((l) => String(l ?? '').trim()).filter(Boolean) : []);
  const base = String(lang || 'en').toLowerCase().split('-')[0];
  const own = clean(ownNotes?.[base]);
  return (own.length ? own : clean(ownNotes?.en)).join('\n');
}

/** The banner's state for a downloaded update: install now, or wait for a save. */
export function readyBanner(version, unsaved) {
  return { version, key: unsaved ? 'selfUpdate.readyAfterSave' : 'selfUpdate.ready' };
}
