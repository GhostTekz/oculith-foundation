// Which version the app shows a person: in the window title, in About and
// wherever else it is named. One rule for the build and for the running
// app, so a release shows the version it was released as. No imports: the
// build configuration reads it too (vite.config.js).
//
// - A release names its version when it builds (OCUDRAW_RELEASE_VERSION,
//   <major>.<minor>.<run number>; scripts/build-community.mjs hands the same
//   value to the native app). The source's own version (package.json) keeps
//   its last part at 0, so a build that showed that one read "….0" for every
//   release.
// - A packaged app also knows the version it was built as natively (what
//   the update check compares). When the two differ, the native one is the
//   app's real version.

const THREE_NUMBERS = /^\d+\.\d+\.\d+$/u;

/**
 * The version a build shows: the release's when the release names one,
 * else the source's. A release version that is not three numbers stops the
 * build rather than ship under a wrong name.
 * @param {string} sourceVersion  package.json's version
 * @param {string|undefined|null} releaseVersion  OCUDRAW_RELEASE_VERSION
 */
export function buildVersion(sourceVersion, releaseVersion) {
  if (releaseVersion === undefined || releaseVersion === null || releaseVersion === '') return sourceVersion;
  if (!THREE_NUMBERS.test(releaseVersion)) throw new Error(`Invalid release version: ${String(releaseVersion).slice(0, 40)}`);
  return releaseVersion;
}

/**
 * The version a packaged app shows: its native version when that is a
 * version and differs from what the build shows, else what the build shows.
 * @param {string} shown  the build's version (buildVersion)
 * @param {unknown} native  the native app's version, when it could be asked
 */
export function packagedVersion(shown, native) {
  return typeof native === 'string' && THREE_NUMBERS.test(native) && native !== shown ? native : shown;
}
