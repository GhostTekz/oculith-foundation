// The signed update manifest for an Android release (read by
// src-tauri/src/mobile_update.rs, checked by update_manifest.rs):
// update-android.json and update-android.json.sig (base64 of the Ed25519
// signature over the file's exact bytes).
//
// Usage: node scripts/android-update-manifest.mjs --apk <app.apk> --version <v>
//          --url <download url> --key <ed25519 private key PEM> --out <dir>
//          [--notes <file>] [--min-version <v>] [--app <application id>] [--version-code <n>]
//          [--rollout <0-100>] [--hold] [--serial <n>]
// --rollout is the share of installs that take the release by themselves,
// --hold withdraws it; both can be changed after the release without a new
// build (scripts/update-rollout.mjs). Without them every install takes it.
// The manifest carries a serial, a number that grows with every signing of
// one version's manifest (the time of signing, in seconds, unless --serial
// says otherwise): an app does not act on a manifest with a lower serial
// than it has read before, so an earlier signed manifest cannot be served
// again to undo a hold.
// The private key never leaves the machine or CI secret it is read from.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const APP_ID = 'com.ghosttekz.ocudraw.community';

/** The manifest object for an APK's bytes. */
export function buildManifest({ apkBytes, version, url, notes = null, minVersion = null, app = APP_ID, versionCode = null,
  rollout = null, hold = null, serial = null }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version ${version} is not year.minor.patch`);
  if (!/^https?:\/\//.test(url)) throw new Error('url must be http(s)');
  const m = {
    schema: 1,
    app,
    version,
    url,
    sha256: createHash('sha256').update(apkBytes).digest('hex'),
    size: apkBytes.length,
  };
  if (versionCode != null) m.versionCode = Number(versionCode);
  if (minVersion) m.minVersion = minVersion;
  if (notes) m.notes = notes;
  return withReleaseValues(m, { rollout, hold, serial });
}

/** A rollout share as the app reads it: a whole number from 0 to 100. */
export function rolloutShare(value) {
  const text = String(value).trim();
  if (!/^\d{1,3}$/.test(text) || Number(text) > 100) throw new Error(`rollout ${value} is not a whole number from 0 to 100`);
  return Number(text);
}

/** A serial as the app reads it: a whole number from 0 up. */
export function serialNumber(value) {
  const text = String(value).trim();
  if (!/^\d{1,15}$/.test(text)) throw new Error(`serial ${value} is not a whole number from 0 up`);
  return Number(text);
}

/**
 * The serial for a signing made now of a file whose published serial is
 * `previous` (0 or nothing for none): the time in seconds, and always more
 * than `previous`. Time, so that a file rebuilt after it was lost still gets
 * a higher serial than the one nobody can read any more.
 */
export function nextSerial(previous = 0, now = Date.now()) {
  return Math.max(serialNumber(previous ?? 0) + 1, Math.floor(now / 1000));
}

/**
 * `manifest` with the release's `hold`, `rollout` and `serial` set; a value
 * left out (null or undefined) stays as it is. `hold` is true or false.
 */
export function withReleaseValues(manifest, { rollout = null, hold = null, serial = null } = {}) {
  const m = { ...manifest };
  if (serial != null) m.serial = serialNumber(serial);
  if (hold != null) {
    if (typeof hold !== 'boolean') throw new Error('hold is true or false');
    m.hold = hold;
  }
  if (rollout != null) m.rollout = rolloutShare(rollout);
  return m;
}

/** The manifest's bytes and their signature (base64), signed with `privateKeyPem`. */
export function signManifest(manifest, privateKeyPem) {
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the key is not Ed25519');
  const signature = sign(null, bytes, key).toString('base64');
  // Check with the public half before anything is published.
  if (!verify(null, bytes, createPublicKey(key), Buffer.from(signature, 'base64'))) throw new Error('signature does not verify');
  return { bytes, signature };
}

function arg(name, required = true) {
  const i = process.argv.indexOf(`--${name}`);
  const v = i > 0 ? process.argv[i + 1] : undefined;
  if (required && !v) { console.error(`missing --${name}`); process.exit(2); }
  return v;
}

if (process.argv[1] && process.argv[1].endsWith('android-update-manifest.mjs')) {
  const apk = arg('apk');
  const notesFile = arg('notes', false);
  const manifest = buildManifest({
    apkBytes: readFileSync(apk),
    version: arg('version'),
    url: arg('url'),
    notes: notesFile ? readFileSync(notesFile, 'utf8').trim() : null,
    minVersion: arg('min-version', false) || null,
    app: arg('app', false) || APP_ID,
    versionCode: arg('version-code', false) || null,
    rollout: arg('rollout', false) ?? null,
    hold: process.argv.includes('--hold') ? true : null,
    serial: arg('serial', false) ?? nextSerial(0),
  });
  const { bytes, signature } = signManifest(manifest, readFileSync(arg('key'), 'utf8'));
  const out = arg('out');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'update-android.json'), bytes);
  writeFileSync(join(out, 'update-android.json.sig'), `${signature}\n`);
  console.log(`update-android.json: ${manifest.version}, ${statSync(apk).size} bytes, sha256 ${manifest.sha256}`
    + `${manifest.rollout != null ? `, rollout ${manifest.rollout}%` : ''}${manifest.hold ? ', held' : ''}, serial ${manifest.serial}`);
}
