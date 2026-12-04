// The Android versionCode: explicit and only ever growing. Android installs
// an update only when its versionCode is higher than the installed one.
//
// Tauri derives it from the version (major*1e6 + minor*1e3 + patch); with the
// CI run number as the patch that collides or goes backwards once the run
// number passes 999, and every installed app would refuse the update. So a
// build sets OCULITH_VERSION_CODE (app/build.gradle.kts) to
//   2 027 000 000 + minutes since 2026-01-01 00:00 UTC
// at build time: higher than every code Tauri gave the earlier test builds
// (2 026 068 xxx), monotonic, and under Google Play's limit for about 139
// years. "The greatest value Google Play allows for versionCode is
// 2100000000." (developer.android.com/studio/publish/versioning, read
// 2026-12-03). A Play build could not be uploaded above it, so the script
// refuses to go past it.
//
// Usage: node scripts/android-version-code.mjs                 prints the code for now
//        node scripts/android-version-code.mjs --check <code> <latest>
//                                                              exits 1 unless code > latest
export const BASE = 2_027_000_000;
export const EPOCH_MS = Date.UTC(2026, 0, 1);
/** Google Play's largest versionCode (see above); below int32's limit. */
export const PLAY_MAX = 2_100_000_000;

/** The versionCode for a build at `date`. */
export function versionCodeAt(date = new Date()) {
  const minutes = Math.floor((date.getTime() - EPOCH_MS) / 60000);
  if (minutes < 0) throw new Error('the build clock is before 2026-01-01');
  const code = BASE + minutes;
  if (code > PLAY_MAX) throw new Error(`versionCode ${code} is past Google Play's limit ${PLAY_MAX}`);
  return code;
}

/** Whether `code` may follow the latest published code (missing: first release). */
export function followsLatest(code, latest) {
  if (latest == null || latest === '') return true;
  return Number(code) > Number(latest);
}

if (process.argv[1] && process.argv[1].endsWith('android-version-code.mjs')) {
  const i = process.argv.indexOf('--check');
  if (i > 0) {
    const [code, latest] = process.argv.slice(i + 1);
    if (!followsLatest(code, latest)) {
      console.error(`versionCode ${code} is not higher than the latest release's ${latest}`);
      process.exit(1);
    }
    console.log(`versionCode ${code} follows ${latest || '(no release yet)'}`);
  } else {
    console.log(versionCodeAt());
  }
}
