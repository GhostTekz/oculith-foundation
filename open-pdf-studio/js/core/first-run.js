// Whether this start found no stored preferences (a fresh install, or
// preferences that were cleared): set by loadPreferences, read by what an
// edition may choose for a first start only (the workspace profile,
// workspaceLayout.js). Not stored.
let fresh = false;

/** loadPreferences: `true` when it found no stored preferences. */
export function markFreshPreferences(value) {
  fresh = !!value;
}

/** Did this start find no stored preferences? */
export const preferencesAreFresh = () => fresh;
