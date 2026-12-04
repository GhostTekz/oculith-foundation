// The Android release APK of the direct distribution (GitHub Releases):
// release profile (R8 minify, stripped native library), signed with the
// permanent release key, with the self-update channel (the manifest's
// Ed25519 public key built in).
//
// Environment:
//   OCULITH_KEYSTORE, OCULITH_KEYSTORE_PASSWORD [, OCULITH_KEY_ALIAS, OCULITH_KEY_PASSWORD]
//       the release key (app/build.gradle.kts); without it the APK is unsigned and this fails
//   OCULITH_UPDATE_PUBKEY or OCULITH_UPDATE_PUBKEY_FILE
//       the manifest key's public half (base64 or PEM); without it there is no update channel
//   OCULITH_RELEASE_CERT_SHA256 (optional)
//       the release certificate's SHA-256; the build fails when the APK is signed otherwise
//   OCULITH_UPDATE_URL, OCULITH_UPDATE_ALLOW_HTTP (tests only): another manifest URL
//
// Checks: every native library 16 KB aligned, the APK under 80 MB, the
// signature. Usage: node scripts/android-release-apk.mjs [--out <file>] [extra tauri arguments]
import { copyFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readdirSync, existsSync } from 'node:fs';

const MAX_BYTES = 80 * 1000 * 1000;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'src-tauri/gen/android/app/build');
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
const out = outAt >= 0 ? argv.splice(outAt, 2)[1] : null;

const fail = (msg) => { console.error(`android-release-apk: ${msg}`); process.exit(1); };
if (!process.env.OCULITH_KEYSTORE) fail('OCULITH_KEYSTORE is not set (the release key)');
let pubkey = process.env.OCULITH_UPDATE_PUBKEY;
if (!pubkey && process.env.OCULITH_UPDATE_PUBKEY_FILE) pubkey = readFileSync(process.env.OCULITH_UPDATE_PUBKEY_FILE, 'utf8');
if (!pubkey) fail('OCULITH_UPDATE_PUBKEY(_FILE) is not set (the update manifest key)');

for (const stale of ['outputs/apk', 'intermediates/apk']) rmSync(join(app, stale), { recursive: true, force: true });
const env = {
  ...process.env,
  OCULITH_UPDATE_PUBKEY: pubkey.trim(),
  VITE_OCULITH_ANDROID_SELF_UPDATE: 'true',
  CARGO_PROFILE_RELEASE_STRIP: 'symbols',
  // Explicit, only growing (CI passes the one it checked against the last release).
  OCULITH_VERSION_CODE: process.env.OCULITH_VERSION_CODE || String((await import('./android-version-code.mjs')).versionCodeAt()),
};
console.log(`versionCode ${env.OCULITH_VERSION_CODE}`);
const run = spawnSync('npm', ['run', 'tauri:android:build', '--', '--apk', '--target', 'aarch64', '--ci', ...argv], { cwd: root, env, stdio: 'inherit' });
if (run.status !== 0) process.exit(run.status ?? 1);

const apk = join(app, 'outputs/apk/universal/release/app-universal-release.apk');
if (!existsSync(apk)) fail(`no APK at ${apk}`);
const size = statSync(apk).size;
console.log(`release APK: ${apk} (${(size / 1e6).toFixed(1)} MB)`);
if (size > MAX_BYTES) fail(`the APK is ${(size / 1e6).toFixed(1)} MB, over ${MAX_BYTES / 1e6} MB`);

const check = spawnSync('node', [join(root, 'scripts/check-android-16k.mjs'), apk], { stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);

// The signature, and which key made it.
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '/opt/android-sdk';
const bt = join(sdk, 'build-tools');
const version = existsSync(bt) ? readdirSync(bt).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop() : null;
const apksigner = version ? join(bt, version, 'apksigner') : 'apksigner';
const certs = spawnSync(apksigner, ['verify', '--print-certs', apk], { encoding: 'utf8' });
if (certs.status !== 0) fail(`apksigner verify: ${certs.stderr || certs.stdout}`);
const digest = (certs.stdout.match(/certificate SHA-256 digest: ([0-9a-f]+)/i) || [])[1];
console.log(`signed: certificate SHA-256 ${digest}`);
const want = (process.env.OCULITH_RELEASE_CERT_SHA256 || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
if (want && want !== digest?.toLowerCase()) fail(`signed with ${digest}, not the release certificate ${want}`);

if (out) { copyFileSync(apk, out); console.log(`copied to ${out}`); }
