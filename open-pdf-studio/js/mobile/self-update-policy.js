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

/** The banner's state for a downloaded update: install now, or wait for a save. */
export function readyBanner(version, unsaved) {
  return { version, key: unsaved ? 'selfUpdate.readyAfterSave' : 'selfUpdate.ready' };
}
