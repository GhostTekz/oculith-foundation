// The test APK for tablets (debug build, debug key, so it installs as an
// update over an earlier test APK): small enough to download.
//
// Two things made it 1.27 GB:
// - the app library kept its full debug info (627 MB of a 48 MB library):
//   the Rust dev profile is built here without debug info and stripped;
// - Gradle updates the debug APK in place and leaves the space of replaced
//   entries in the file (half of it was old copies): the previous APK is
//   removed first, so it is written fresh.
//
// It fails when a native library is not 16 KB page aligned.
//
// Usage: node scripts/android-test-apk.mjs [extra tauri arguments]
import { rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'src-tauri/gen/android/app/build');
for (const stale of ['outputs/apk', 'intermediates/apk']) rmSync(join(app, stale), { recursive: true, force: true });

// A versionCode that only grows (scripts/android-version-code.mjs), so a
// newer test APK always installs as an update.
const { versionCodeAt } = await import('./android-version-code.mjs');
const env = { ...process.env, CARGO_PROFILE_DEV_DEBUG: '0', CARGO_PROFILE_DEV_STRIP: 'symbols',
  OCULITH_VERSION_CODE: process.env.OCULITH_VERSION_CODE || String(versionCodeAt()) };
console.log(`versionCode ${env.OCULITH_VERSION_CODE}`);
const args = ['run', 'tauri:android:build', '--', '--debug', '--apk', '--target', 'aarch64', '--ci', ...process.argv.slice(2)];
const run = spawnSync('npm', args, { cwd: root, env, stdio: 'inherit' });
if (run.status !== 0) process.exit(run.status ?? 1);

const apk = join(app, 'outputs/apk/universal/debug/app-universal-debug.apk');
console.log(`test APK: ${apk} (${(statSync(apk).size / 1e6).toFixed(1)} MB)`);

// Every native library 16 KB page aligned (scripts/check-android-16k.mjs).
const check = spawnSync('node', [join(root, 'scripts/check-android-16k.mjs'), apk], { stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);
