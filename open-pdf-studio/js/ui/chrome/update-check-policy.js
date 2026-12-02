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
 * Whether the startup check runs. A profile saved before the preference
 * existed has no value for it and keeps the default (on).
 */
export function startupUpdateCheckWanted(preferences, configured) {
  return configured === true && preferences?.checkForUpdatesOnStart !== false;
}
