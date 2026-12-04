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

/** The banner's state for a downloaded update: install now, or wait for a save. */
export function readyBanner(version, unsaved) {
  return { version, key: unsaved ? 'selfUpdate.readyAfterSave' : 'selfUpdate.ready' };
}
