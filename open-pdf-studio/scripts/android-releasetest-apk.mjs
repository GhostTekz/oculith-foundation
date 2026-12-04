// The release-test APK: the release build exactly (R8 minify and the keep
// rules, release Rust, stripped native library, the update channel) but
// debug-signed and with the WebView's debugging port, so the acceptance
// suites (SUITE=all) run on the code a release-key APK ships. Every owner
// APK passes two SUITE=all runs on this build first.
//
// Environment: OCULITH_UPDATE_PUBKEY(_FILE) as for the release APK (optional
// here: without it the build has no update channel); never OCULITH_KEYSTORE.
// Usage: node scripts/android-releasetest-apk.mjs [--out <file>] [extra tauri arguments]
import { copyFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'src-tauri/gen/android/app/build');
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
const out = outAt >= 0 ? argv.splice(outAt, 2)[1] : null;
const fail = (msg) => { console.error(`android-releasetest-apk: ${msg}`); process.exit(1); };
if (process.env.OCULITH_KEYSTORE) fail('OCULITH_KEYSTORE is set: a release-test build is never signed with the release key');

let pubkey = process.env.OCULITH_UPDATE_PUBKEY;
if (!pubkey && process.env.OCULITH_UPDATE_PUBKEY_FILE) pubkey = readFileSync(process.env.OCULITH_UPDATE_PUBKEY_FILE, 'utf8');
for (const stale of ['outputs/apk', 'intermediates/apk']) rmSync(join(app, stale), { recursive: true, force: true });
const env = {
  ...process.env,
  OCULITH_RELEASETEST: '1',
  OCULITH_SOURCEMAP: process.env.OCULITH_SOURCEMAP || 'hidden',
  ...(pubkey ? { OCULITH_UPDATE_PUBKEY: pubkey.trim(), VITE_OCULITH_ANDROID_SELF_UPDATE: 'true' } : {}),
  CARGO_PROFILE_RELEASE_STRIP: 'symbols',
  OCULITH_VERSION_CODE: process.env.OCULITH_VERSION_CODE || String((await import('./android-version-code.mjs')).versionCodeAt()),
};
console.log(`release-test build, versionCode ${env.OCULITH_VERSION_CODE}`);
// Both ABIs by default (the tablet and the emulator); OCULITH_RT_TARGETS=x86_64
// for a quicker emulator-only build while iterating.
const targets = (process.env.OCULITH_RT_TARGETS || 'aarch64,x86_64').split(',').filter(Boolean).flatMap((t) => ['--target', t]);
const run = spawnSync('npm', ['run', 'tauri:android:build', '--', '--apk', ...targets, '--ci', ...argv], { cwd: root, env, stdio: 'inherit' });
if (run.status !== 0) process.exit(run.status ?? 1);
const apk = join(app, 'outputs/apk/universal/release/app-universal-release.apk');
if (!existsSync(apk)) fail(`no APK at ${apk}`);
console.log(`release-test APK: ${apk} (${(statSync(apk).size / 1e6).toFixed(1)} MB)`);
const check = spawnSync('node', [join(root, 'scripts/check-android-16k.mjs'), apk], { stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);
if (out) { copyFileSync(apk, out); console.log(`copied to ${out}`); }
