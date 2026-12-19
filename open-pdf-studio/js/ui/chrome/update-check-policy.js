/**
 * When the editor looks for a newer version on its own.
 *
 * Only a signed release build has an update channel: its build sets
 * VITE_OCULITH_UPDATER_ENABLED (scripts/build-community.mjs). Such a build
 * checks once, quietly, a few seconds after start, unless the user turned
 * "Check for updates when the app starts" off in Preferences ▸ General.
 * Help ▸ Check for Updates asks on demand whatever this setting says.
 */

/** True in a build that has an update channel and the key to verify it. */
export function updaterConfigured(env = import.meta.env) {
  return env?.VITE_OCULITH_UPDATER_ENABLED === 'true';
}

/**
 * What the desktop does with an update the updater found, given the native
 * answer about that release (`update_release_gate`: a release can be
 * withdrawn, or rolled out to a share of installs first):
 * 'offer' it; 'none' (withdrawn, or not this install's turn: the same as no
 * update); or 'later' (the release's values could not be read now, so it is
 * not offered this time). Anything unexpected is 'later', never 'offer'.
 */
export function offerAfterGate(gate) {
  switch (gate?.state) {
    case 'open': return 'offer';
    case 'held':
    case 'notYet': return 'none';
    default: return 'later';
  }
}

/**
 * What the native side is asked about an update the updater found
 * (`update_release_gate`): its version, whether the person asked (`manual`),
 * and whether the release says that it has a control file. The release
 * workflow writes `"control": 1` into the updater's `latest.json` for a
 * release with one; the updater hands that file over as `rawJson`. For such
 * a release a control file that is missing is not permission: it is being
 * replaced, or was lost, and the answer is "retry". A release from before
 * control files has no mark and is offered as it always was.
 */
export function gateRequest(update, manual) {
  return { version: String(update?.version ?? ''), manual: manual === true, declared: update?.rawJson?.control === 1 };
}

/**
 * Whether the startup check runs. A profile saved before the preference
 * existed has no value for it and keeps the default (on).
 */
export function startupUpdateCheckWanted(preferences, configured) {
  return configured === true && preferences?.checkForUpdatesOnStart !== false;
}
