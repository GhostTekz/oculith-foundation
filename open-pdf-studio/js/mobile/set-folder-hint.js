// A hint, shown once, after a large drawing was saved that was opened by
// itself (the document picker, "Open with") and not from a set folder.
//
// A save of a drawing opened from a set folder puts the new version beside
// the file and swaps it in: the file under its name is always the old
// version or the new one, never a cut one. A drawing opened by itself gives
// the app no access to its folder, so its save writes over the file (with a
// journal to restore from if it is cut off). The hint says how to get the
// safer save: add the drawing's folder under Open > Places and open the
// drawing from there.
//
// Only where that would help: the native side says so with the save's
// answer (`folderHint`: the drawing is on storage whose folders take a swap,
// and this save was written over the file). Shown once per tablet, whatever
// the user answers; closing it is enough.

const defaults = {
  ask: async (o) => (await import('./ask-choice.js')).askChoice(o),
  preferences: async () => (await import('../core/state.js')).state.preferences,
  save: async () => (await import('../core/preferences.js')).savePreferences(),
};

/** Whether the hint is due after a save that answered `saved`. */
export function setFolderHintDue(saved, preferences) {
  return !!saved && saved.folderHint === true && saved.swapped !== true && !preferences?.setFolderSaveHintShown;
}

/**
 * Shows the hint when it is due, and marks it as shown. Resolves to whether
 * it was shown.
 * @param {{folderHint?: boolean, swapped?: boolean}|null} saved  the save's answer (platform.js mobileDocumentAppend)
 * @param {object} [io] ask, preferences, save, t (tests)
 */
export async function offerSetFolderHint(saved, io = {}) {
  const { ask, preferences, save } = { ...defaults, ...io };
  const prefs = await preferences();
  if (!setFolderHintDue(saved, prefs)) return false;
  const t = io.t || (await import('../i18n/config.js')).default.t;
  // Marked before it is shown: once means once, also when the app is closed
  // with the hint still up.
  prefs.setFolderSaveHintShown = true;
  try { await save(); } catch (e) { console.warn('[set-folder-hint] not kept:', e?.message ?? e); }
  await ask({
    title: t('setFolderHintTitle', { defaultValue: 'A safer save for this drawing' }),
    message: t('setFolderHintMessage', {
      defaultValue: 'This drawing was opened by itself, so the tablet saves by writing over the file. '
        + 'Add its folder under Open > Places and open the drawing from there: a save then puts the new version beside the file and swaps it in, '
        + 'and a save that is interrupted can no longer leave the file cut short.',
    }),
    choices: [{ id: 'ok', label: t('setFolderHintOk', { defaultValue: 'OK' }), primary: true }],
  });
  return true;
}
