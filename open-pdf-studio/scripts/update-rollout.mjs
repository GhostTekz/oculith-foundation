// Withdraw a published release, or change the share of installs that take it,
// without a new build. Installed apps read these signed values with each
// update check (src-tauri/src/update_manifest.rs):
//   hold     true: nobody installs this version; a downloaded copy is deleted
//   rollout  0 to 100: the share of installs that take it by themselves
//            (a check the person asks for takes it whatever the share, so 0
//            is not a stop: hold is)
//   serial   grows with every signing; an app does not act on a file with a
//            lower serial than it has read before for the same version, so
//            an earlier signed file cannot be served again to undo a hold
// They are in update-android.json (the tablet's update manifest) and in
// update-desktop.json (the desktop's release control), each signed with the
// Ed25519 manifest key as <file>.sig. This script rewrites the values in a
// release's files, signs them again and replaces those small assets. The
// installers and the APK are not touched.
//
// Change a published release (needs the gh CLI with write access to the repository):
//   node scripts/update-rollout.mjs --tag v2026.69.412 --key <manifest key PEM>
//        [--rollout <0-100>] [--hold true|false] [--repo <owner/name>] [--dry-run]
//        [--pubkey <the public key the apps carry>] [--keep <dir>]
//   A value left out stays as it is. Apps read the files of the latest
//   release only, so changing an older release has no effect on them.
//   --keep writes the signed files there as well (the workflow keeps them
//   with its run). --pubkey refuses a key that is not the apps' key.
//
// Repair a release whose files are incomplete (a run that failed half way,
// a deleted asset): the same with --repair and BOTH values stated,
//   node scripts/update-rollout.mjs --repair --tag v2026.69.412 --key <PEM>
//        --rollout <0-100> --hold true|false [--version-code <n>] [--notes <file>]
//   A file that is missing, or whose signature does not fit it, is built
//   again from the release itself (its version; for the tablet the APK on
//   the release) and the stated values. Nothing that is on the release
//   without a valid signature is copied into what gets signed.
//
// Write the desktop's control file for a new release (the release workflow):
//   node scripts/update-rollout.mjs --new-desktop --version <v> --key <PEM> --out <dir>
//        [--rollout <0-100>] [--hold true|false]
// Check what was signed against the public key the apps carry, before it is
// published (the release workflow):
//   node scripts/update-rollout.mjs --check-signed <dir> --pubkey <key> [--version <v>]
//
// How the assets are replaced. GitHub cannot overwrite a release asset, and
// `gh release upload --clobber` deletes the old one before it uploads the
// new one: a failed upload would leave the release without the file. Here
// the new file is uploaded beside the old one under a temporary name and
// read back; only then the old one is deleted and the new one renamed into
// its place (two short calls, no upload between them). While a name is
// absent, or a file and its signature are of different signings, the apps do
// not act on the release: they ask again later. That holds for the desktop
// because the updater's latest.json says that the release has a control file
// ("control": 1). The run reads everything back at the end, tries again when
// something is off, and fails with the command that repairs the release.
//
// The private key is read from the file named by --key and never leaves the
// machine or CI secret it comes from.
import { createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildManifest, nextSerial, signManifest, withReleaseValues } from './android-update-manifest.mjs';

/** The files of a release that carry the values. */
export const FILES = ['update-android.json', 'update-desktop.json'];
/** The updater's own file, which says whether the release has a control file. */
export const UPDATER_FILE = 'latest.json';
/** What a new file is called until it takes the place of the old one. */
export const NEXT = '.next';
const VERSION = /^\d+\.\d+\.\d+$/;
const SCRIPT = 'open-pdf-studio/scripts/update-rollout.mjs';

/** The desktop's release control for `version`. */
export function desktopControl({ version, rollout = null, hold = null, serial = null }) {
  if (!VERSION.test(version)) throw new Error(`version ${version} is not year.minor.patch`);
  return withReleaseValues({ schema: 1, version }, { rollout, hold, serial });
}

/** "true" or "false" as a boolean; null when left out. */
export function holdValue(text) {
  if (text == null) return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  throw new Error('--hold is true or false');
}

function ed25519(privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the key is not Ed25519');
  return key;
}

/** Whether `signature` (base64) is `publicKey`'s signature over `bytes`. */
export function signedBy(bytes, signature, publicKey) {
  const sig = Buffer.from(String(signature).trim(), 'base64');
  return sig.length === 64 && verify(null, bytes, publicKey, sig);
}

/**
 * The public key as the apps carry it (update_manifest.rs `parse_public_key`):
 * base64 of the 32-byte key or of its SubjectPublicKeyInfo, bare or as PEM.
 */
export function publicKeyFrom(text) {
  const t = String(text ?? '').trim();
  const b64 = t.startsWith('-----BEGIN') ? t.split(/\r?\n/).filter((l) => !l.startsWith('-----')).join('') : t;
  if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) throw new Error('the public key is not base64');
  const raw = Buffer.from(b64, 'base64');
  const prefix = Buffer.from('302a300506032b6570032100', 'hex');
  const der = raw.length === 32 ? Buffer.concat([prefix, raw]) : raw;
  if (der.length !== 44 || !der.subarray(0, 12).equals(prefix)) throw new Error(`the public key has ${raw.length} bytes, not an Ed25519 key`);
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

/** Refuse a private key whose public half is not `publicKeyText` (the apps' key). */
export function sameKey(privateKeyPem, publicKeyText) {
  const mine = createPublicKey(ed25519(privateKeyPem)).export({ type: 'spki', format: 'der' });
  const theirs = publicKeyFrom(publicKeyText).export({ type: 'spki', format: 'der' });
  if (!mine.equals(theirs)) throw new Error('this key is not the one the apps verify with (the public key given); nothing was signed');
}

/**
 * A published file with new values, signed again: { bytes, signature,
 * before, after }. `bytes` and `signature` are the file and its .sig as
 * published. Refused when the published signature does not verify with the
 * public half of `privateKeyPem`. The serial is raised from the published one.
 */
export function restage({ bytes, signature, privateKeyPem, rollout = null, hold = null, now = Date.now() }) {
  if (rollout == null && hold == null) throw new Error('nothing to change: give --rollout, --hold or both');
  if (!signedBy(bytes, signature, createPublicKey(ed25519(privateKeyPem)))) {
    throw new Error('the published file is not signed with this key; nothing was changed');
  }
  const before = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (before.schema !== 1 || !VERSION.test(String(before.version))) throw new Error('the published file is not a release manifest');
  const after = withReleaseValues(before, { rollout, hold, serial: nextSerial(before.serial ?? 0, now) });
  return { ...signManifest(after, privateKeyPem), before, after };
}

/** "held" or the share, as a line says it. */
export function describe(m) {
  return `${m.hold === true ? 'held, ' : ''}rollout ${m.rollout ?? 100}%`;
}

/**
 * The signed files in `files` (name -> bytes, each with its `.sig`) checked
 * against the public key the apps carry: every one of FILES that is there
 * verifies and, with `version`, names that version. Throws otherwise, and
 * when none is there. Answers the names checked.
 */
export function checkSigned(files, publicKeyText, { version = null } = {}) {
  const key = publicKeyFrom(publicKeyText);
  const checked = [];
  for (const name of FILES) {
    const bytes = files.get(name);
    const signature = files.get(`${name}.sig`);
    if (!bytes && !signature) continue;
    if (!bytes || !signature) throw new Error(`${name} and its .sig are not both there`);
    if (!signedBy(bytes, signature.toString('utf8'), key)) {
      throw new Error(`${name} does not verify with the public key the apps carry: the manifest key and that public key are not a pair`);
    }
    const found = JSON.parse(bytes.toString('utf8')).version;
    if (version != null && found !== version) throw new Error(`${name} is for ${found}, not ${version}`);
    checked.push(name);
  }
  if (!checked.length) throw new Error(`neither ${FILES.join(' nor ')} is there`);
  return checked;
}

/** The command that puts a release's files right, with the values to state. */
export function repairCommand({ tag, repo = null, rollout, hold }) {
  return `node ${SCRIPT} --repair --tag ${tag}${repo ? ` --repo ${repo}` : ''} --rollout ${rollout} --hold ${hold} --key <manifest key PEM>`;
}

const isApk = (name) => name.endsWith('.apk');

/** The APK a release's manifest names: the file with the version in its name, not the fixed-name copy. */
export function apkAsset(names, version) {
  const apks = names.filter(isApk);
  const own = apks.filter((n) => n.includes(version));
  const pick = own.length ? own : apks;
  if (pick.length !== 1) throw new Error(`the release has ${pick.length} APK files (${pick.join(', ') || 'none'}); the tablet manifest cannot be rebuilt from it`);
  return pick[0];
}

/**
 * Bring the release's assets to `wanted` (name -> bytes), one name at a
 * time: upload under the temporary name, read it back, then delete the old
 * asset and rename the new one into its place. A name that already has the
 * wanted bytes is left alone, so this can be run again after a failure.
 */
export function converge(api, wanted) {
  for (const [name, bytes] of wanted) {
    const temporary = `${name}${NEXT}`;
    const assets = api.assets();
    const live = assets.find((a) => a.name === name);
    let next = assets.find((a) => a.name === temporary);
    if (live && api.download(live).equals(bytes)) {
      if (next) api.remove(next);
      continue;
    }
    if (next && !api.download(next).equals(bytes)) {
      api.remove(next);
      next = null;
    }
    if (!next) {
      api.upload(temporary, bytes);
      next = api.assets().find((a) => a.name === temporary);
      if (!next) throw new Error(`${temporary} is not on the release after its upload`);
    }
    // The old file goes only once the new one is there, whole.
    if (!api.download(next).equals(bytes)) throw new Error(`${temporary} on the release is not what was uploaded`);
    if (live) api.remove(live);
    api.rename(next, name);
  }
}

/** What is wrong on the release compared with `wanted` and with what was there `before`; [] when nothing. */
export function faults(api, wanted, before) {
  const assets = api.assets();
  const wrong = [];
  for (const [name, bytes] of wanted) {
    const asset = assets.find((a) => a.name === name);
    if (!asset) wrong.push(`${name} is missing`);
    else if (!api.download(asset).equals(bytes)) wrong.push(`${name} is not the file that was signed`);
    if (assets.some((a) => a.name === `${name}${NEXT}`)) wrong.push(`${name}${NEXT} was left behind`);
  }
  for (const name of before) if (!assets.some((a) => a.name === name)) wrong.push(`${name} was on the release before and is gone`);
  return [...new Set(wrong)];
}

/**
 * Change (or with `repair` rebuild) the signed files of the release `tag`
 * through `api`: { assets(): [{ id, name }], download(asset): Buffer,
 * upload(name, bytes), remove(asset), rename(asset, name), pause?(attempt) }.
 * Answers { files: Map(name -> bytes) as signed, uploaded }.
 */
export function changeRelease({ api, tag, repo = null, privateKeyPem, rollout = null, hold = null, repair = false, dry = false,
  keep = null, now = Date.now(), attempts = 3, versionCode = null, notes = null, minVersion = null, downloadBase = null,
  log = console.log }) {
  if (rollout == null && hold == null) throw new Error('nothing to change: give --rollout, --hold or both');
  if (repair && (rollout == null || hold == null)) throw new Error('--repair needs both --rollout and --hold: a rebuilt file has no earlier values to keep');
  const version = String(tag).replace(/^v/, '');
  if (!VERSION.test(version)) throw new Error(`tag ${tag} is not v<year>.<minor>.<patch>`);
  const publicKey = createPublicKey(ed25519(privateKeyPem));
  const assetsBefore = api.assets();
  const before = assetsBefore.map((a) => a.name).filter((n) => !n.endsWith(NEXT));
  const has = (name) => before.includes(name);
  const read = (name) => api.download(assetsBefore.find((a) => a.name === name));
  // A release whose latest.json says "control": 1 has a desktop control file; one with an APK has a tablet manifest.
  const expected = {
    'update-android.json': () => before.some(isApk),
    'update-desktop.json': () => has(UPDATER_FILE) && JSON.parse(read(UPDATER_FILE).toString('utf8')).control === 1,
  };
  const wanted = new Map();
  const state = {};
  for (const name of FILES) {
    let problem = null;
    let published = null;
    if (has(name) && has(`${name}.sig`)) {
      published = { bytes: read(name), signature: read(`${name}.sig`).toString('utf8') };
      if (!signedBy(published.bytes, published.signature, publicKey)) {
        problem = 'the file and its .sig do not fit this key (a run that stopped half way, or another key)';
        published = null;
      }
    } else if (has(name)) problem = 'its .sig is missing';
    else if (has(`${name}.sig`)) problem = 'the file is missing (its .sig is there)';
    else if (expected[name]()) problem = 'the release should have it and it is missing';
    else {
      log(`${name}: this release has none (it was made without one); skipped`);
      continue;
    }
    let done;
    if (published) {
      done = restage({ ...published, privateKeyPem, rollout, hold, now });
      if (done.after.version !== version) throw new Error(`${name} on ${tag} is for ${done.after.version}`);
      log(`${name} ${version}: ${describe(done.before)} -> ${describe(done.after)}, serial ${done.after.serial}`);
    } else if (!repair) {
      throw new Error(`${tag}: ${name}: ${problem}.\nWhile it is like this the apps do not act on the release. To rebuild the file, state both values:\n  `
        + repairCommand({ tag, repo, rollout: rollout ?? '<0-100>', hold: hold ?? '<true|false>' }));
    } else {
      const values = { rollout, hold, serial: nextSerial(0, now) };
      let after;
      if (name === 'update-desktop.json') after = desktopControl({ version, ...values });
      else {
        const apk = apkAsset(before, version);
        if (!downloadBase) throw new Error('the address of the release downloads is not known; give --repo');
        after = buildManifest({ apkBytes: read(apk), version, url: `${downloadBase}/${apk}`, versionCode, notes, minVersion, ...values });
        log(`${name}: rebuilt from ${apk} (sha256 ${after.sha256}, ${after.size} bytes)`
          + `${versionCode == null ? '; no versionCode (give --version-code to keep it)' : ''}${notes ? '' : '; no notes'}`);
      }
      done = { ...signManifest(after, privateKeyPem), after };
      log(`${name} ${version}: ${problem}; rebuilt -> ${describe(after)}, serial ${after.serial}`);
    }
    state[name] = done.after;
    wanted.set(name, done.bytes);
    wanted.set(`${name}.sig`, Buffer.from(`${done.signature}\n`, 'utf8'));
  }
  if (!wanted.size) throw new Error(`release ${tag} has neither ${FILES.join(' nor ')}`);
  if (dry) {
    log('dry run: nothing uploaded');
    return { files: wanted, uploaded: false };
  }
  if (keep) {
    mkdirSync(keep, { recursive: true });
    for (const [name, bytes] of wanted) writeFileSync(join(keep, name), bytes);
  }
  let wrong = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      converge(api, wanted);
      wrong = faults(api, wanted, before);
    } catch (e) {
      wrong = [e.stderr?.toString?.().trim() || e.message];
    }
    if (!wrong.length) {
      log(`release ${tag} updated and read back`);
      return { files: wanted, uploaded: true };
    }
    log(`attempt ${attempt} of ${attempts}: ${wrong.join('; ')}`);
    if (attempt < attempts) api.pause?.(attempt);
  }
  const any = Object.values(state)[0];
  throw new Error(`release ${tag} is not as signed: ${wrong.join('; ')}.\n`
    + 'While a file is missing or does not fit its .sig the apps do not act on the release. To repair it, run:\n  '
    + repairCommand({ tag, repo, rollout: any.rollout ?? 100, hold: any.hold === true }));
}

function gh(args, options = {}) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024, ...options });
}

/** The release `tag` of `repo` through the gh CLI. */
function ghRelease(repo, tag, dir) {
  const release = () => JSON.parse(gh(['api', `repos/${repo}/releases/tags/${tag}`]));
  return {
    assets: () => release().assets.map((a) => ({ id: a.id, name: a.name })),
    download: (asset) => gh(['api', '-H', 'Accept: application/octet-stream', `repos/${repo}/releases/assets/${asset.id}`], { encoding: 'buffer' }),
    upload: (name, bytes) => {
      writeFileSync(join(dir, name), bytes);
      gh(['release', 'upload', tag, '-R', repo, join(dir, name)]);
    },
    remove: (asset) => { gh(['api', '-X', 'DELETE', `repos/${repo}/releases/assets/${asset.id}`]); },
    rename: (asset, name) => { gh(['api', '-X', 'PATCH', `repos/${repo}/releases/assets/${asset.id}`, '-f', `name=${name}`]); },
    pause: (attempt) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000 * attempt); },
  };
}

function arg(name, required = true) {
  const i = process.argv.indexOf(`--${name}`);
  const v = i > 0 ? process.argv[i + 1] : undefined;
  if (required && !v) { console.error(`missing --${name}`); process.exit(2); }
  return v;
}

function main() {
  if (process.argv.includes('--check-signed')) {
    const dir = arg('check-signed');
    const files = new Map();
    for (const name of FILES.flatMap((n) => [n, `${n}.sig`])) {
      try { files.set(name, readFileSync(join(dir, name))); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    const checked = checkSigned(files, arg('pubkey'), { version: arg('version', false) ?? null });
    console.log(`${checked.join(', ')}: signed with the key the apps carry`);
    return;
  }
  const privateKeyPem = readFileSync(arg('key'), 'utf8');
  const rollout = arg('rollout', false) ?? null;
  const hold = holdValue(arg('hold', false) ?? null);
  const pubkey = arg('pubkey', false);
  if (pubkey) sameKey(privateKeyPem, pubkey);
  if (process.argv.includes('--new-desktop')) {
    const control = desktopControl({ version: arg('version'), rollout, hold, serial: nextSerial(0) });
    const { bytes, signature } = signManifest(control, privateKeyPem);
    const out = arg('out');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'update-desktop.json'), bytes);
    writeFileSync(join(out, 'update-desktop.json.sig'), `${signature}\n`);
    console.log(`update-desktop.json: ${control.version}, ${describe(control)}, serial ${control.serial}`);
    return;
  }
  const tag = arg('tag');
  const repo = arg('repo', false) || JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
  const notesFile = arg('notes', false);
  const dir = mkdtempSync(join(tmpdir(), 'update-rollout-'));
  try {
    const latest = JSON.parse(gh(['release', 'view', '-R', repo, '--json', 'tagName'])).tagName;
    if (latest !== tag) console.warn(`note: ${tag} is not the latest release (${latest}); installed apps read the latest release only`);
    changeRelease({
      api: ghRelease(repo, tag, dir), tag, repo, privateKeyPem, rollout, hold,
      repair: process.argv.includes('--repair'), dry: process.argv.includes('--dry-run'), keep: arg('keep', false) || null,
      versionCode: arg('version-code', false) || null, minVersion: arg('min-version', false) || null,
      notes: notesFile ? readFileSync(notesFile, 'utf8').trim() : null,
      downloadBase: `https://github.com/${repo}/releases/download/${tag}`,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith('update-rollout.mjs')) {
  try { main(); } catch (e) { console.error(`update-rollout: ${e.stderr?.toString?.().trim() || e.message}`); process.exit(1); }
}
