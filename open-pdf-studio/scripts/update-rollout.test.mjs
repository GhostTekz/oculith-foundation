// Withdrawing and staging a published release (update-rollout.mjs): the
// values the apps read (update_manifest.rs), changed and signed again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, signManifest, withReleaseValues, rolloutShare, nextSerial, serialNumber } from './android-update-manifest.mjs';
import { restage, desktopControl, holdValue, describe, changeRelease, converge, faults, checkSigned, publicKeyFrom, sameKey,
  repairCommand, apkAsset, signedBy, NEXT } from './update-rollout.mjs';

const pair = () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { pem: privateKey.export({ type: 'pkcs8', format: 'pem' }), pub: createPublicKey(privateKey) };
};
/** A fixed time of signing: 2025-12-17T19:33:20Z, in milliseconds. */
const T0 = 1_766_000_000_000;
const shell = (script) => execFileSync('bash', ['-c', script], { encoding: 'utf8' }).trim();
const shellStatus = (script, env) => {
  try { execFileSync('bash', ['-c', `set -euo pipefail\n${script}`], { env: { ...process.env, ...env }, stdio: 'pipe' }); return 0; } catch (e) { return e.status; }
};
const apk = { apkBytes: Buffer.from('apk'), version: '2026.69.412', url: 'https://example.invalid/a.apk', versionCode: 2027484831, notes: 'New' };

test('a manifest without the values is as before; with them they are part of it', () => {
  const plain = buildManifest(apk);
  assert.ok(!('hold' in plain) && !('rollout' in plain), 'no new field unless asked for');
  const staged = buildManifest({ ...apk, rollout: '10' });
  assert.equal(staged.rollout, 10);
  assert.ok(!('hold' in staged));
  assert.deepEqual({ ...staged, rollout: undefined }, { ...plain, rollout: undefined }, 'nothing else changes');
  assert.equal(buildManifest({ ...apk, rollout: 0, hold: true }).hold, true);
});

test('a rollout share is a whole number from 0 to 100; hold is true or false', () => {
  for (const ok of [0, 1, 10, 100, '0', '25', ' 50 ']) assert.equal(rolloutShare(ok), Number(ok));
  for (const bad of [-1, 101, 12.5, '', 'all', '1e2', '0x10', '1000']) assert.throws(() => rolloutShare(bad), /whole number/, String(bad));
  assert.throws(() => withReleaseValues({}, { hold: 'true' }), /true or false/);
  assert.equal(holdValue('true'), true);
  assert.equal(holdValue('false'), false);
  assert.equal(holdValue(null), null);
  assert.throws(() => holdValue('yes'));
});

test('changing a published manifest keeps every other field and its order, and signs it again', () => {
  const { pem, pub } = pair();
  const published = signManifest(buildManifest({ ...apk, rollout: 10 }), pem);
  const done = restage({ bytes: published.bytes, signature: published.signature, privateKeyPem: pem, rollout: 100, now: T0 });
  assert.equal(done.before.rollout, 10);
  assert.equal(done.after.rollout, 100);
  assert.ok(verify(null, done.bytes, pub, Buffer.from(done.signature, 'base64')));
  assert.ok(!verify(null, done.bytes, pub, Buffer.from(published.signature, 'base64')), 'the old signature is for the old values');
  const after = JSON.parse(done.bytes.toString('utf8'));
  // The serial is the one field that is added (a file from before serials has none).
  assert.deepEqual(Object.keys(after), [...Object.keys(done.before), 'serial']);
  assert.deepEqual({ ...after, rollout: 10, serial: undefined }, { ...done.before, serial: undefined }, 'the APK, its sum and its version are untouched');
  assert.equal(done.bytes.toString('utf8'),
    published.bytes.toString('utf8').replace('"rollout": 10', `"rollout": 100,\n  "serial": ${T0 / 1000}`));
  // A file that has a serial keeps its place in the file and gets a higher one.
  const again = restage({ bytes: done.bytes, signature: done.signature, privateKeyPem: pem, rollout: 50, now: T0 });
  assert.equal(again.bytes.toString('utf8'),
    done.bytes.toString('utf8').replace('"rollout": 100', '"rollout": 50').replace(`"serial": ${T0 / 1000}`, `"serial": ${T0 / 1000 + 1}`));
});

test('every signing of a version has a higher serial than the one before', () => {
  assert.equal(nextSerial(0, T0), T0 / 1000, 'the time of signing, in seconds');
  assert.equal(nextSerial(undefined, T0), T0 / 1000);
  assert.equal(nextSerial(T0 / 1000, T0), T0 / 1000 + 1, 'twice in one second');
  assert.equal(nextSerial(T0 / 1000 + 500, T0), T0 / 1000 + 501, 'a clock that went back does not lower it');
  assert.equal(nextSerial(7, T0 + 60_000), T0 / 1000 + 60);
  for (const bad of [-1, 1.5, 'x', '', '1e3']) assert.throws(() => serialNumber(bad), /whole number/, String(bad));
  assert.equal(buildManifest({ ...apk, serial: 12 }).serial, 12);
  assert.ok(!('serial' in buildManifest(apk)), 'no serial unless asked for');
  const { pem } = pair();
  let file = signManifest(buildManifest({ ...apk, rollout: 100, serial: nextSerial(0, T0) }), pem);
  const serials = [JSON.parse(file.bytes).serial];
  for (const change of [{ hold: true }, { hold: false }, { rollout: 50 }]) {
    file = restage({ bytes: file.bytes, signature: file.signature, privateKeyPem: pem, ...change, now: T0 });
    serials.push(file.after.serial);
  }
  assert.deepEqual(serials, [0, 1, 2, 3].map((n) => T0 / 1000 + n));
});

test('a hold is set and taken off again; a value left out stays', () => {
  const { pem } = pair();
  const published = signManifest(buildManifest({ ...apk, rollout: 10 }), pem);
  const held = restage({ bytes: published.bytes, signature: published.signature, privateKeyPem: pem, hold: true });
  assert.deepEqual([held.after.hold, held.after.rollout], [true, 10]);
  assert.equal(describe(held.after), 'held, rollout 10%');
  const free = restage({ bytes: held.bytes, signature: held.signature, privateKeyPem: pem, hold: false, rollout: 50 });
  assert.deepEqual([free.after.hold, free.after.rollout], [false, 50]);
  assert.equal(describe(free.after), 'rollout 50%');
  // A release published before the values existed gets them the same way.
  const old = signManifest(buildManifest(apk), pem);
  assert.equal(describe(JSON.parse(old.bytes)), 'rollout 100%');
  assert.equal(restage({ bytes: old.bytes, signature: old.signature, privateKeyPem: pem, hold: true }).after.hold, true);
});

test('nothing is signed that this key did not sign before, and nothing without a change', () => {
  const { pem } = pair();
  const other = pair();
  const published = signManifest(buildManifest(apk), other.pem);
  assert.throws(() => restage({ bytes: published.bytes, signature: published.signature, privateKeyPem: pem, hold: true }), /not signed with this key/);
  const mine = signManifest(buildManifest(apk), pem);
  const changed = Buffer.from(mine.bytes.toString('utf8').replace('a.apk', 'b.apk'));
  assert.throws(() => restage({ bytes: changed, signature: mine.signature, privateKeyPem: pem, hold: true }), /not signed with this key/);
  assert.throws(() => restage({ bytes: mine.bytes, signature: 'AAAA', privateKeyPem: pem, hold: true }), /not signed with this key/);
  assert.throws(() => restage({ bytes: mine.bytes, signature: mine.signature, privateKeyPem: pem }), /nothing to change/);
  assert.throws(() => restage({ bytes: mine.bytes, signature: mine.signature, privateKeyPem: pem, rollout: 101 }), /whole number/);
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => restage({ bytes: mine.bytes, signature: mine.signature, privateKeyPem: rsa, hold: true }), /not Ed25519/);
});

test("the desktop's control file names its release and carries the same values", () => {
  assert.deepEqual(desktopControl({ version: '2026.69.412', rollout: 10 }), { schema: 1, version: '2026.69.412', rollout: 10 });
  assert.deepEqual(desktopControl({ version: '2026.69.412' }), { schema: 1, version: '2026.69.412' });
  assert.throws(() => desktopControl({ version: 'next' }));
  const { pem, pub } = pair();
  const dir = mkdtempSync(join(tmpdir(), 'update-rollout-test-'));
  try {
    writeFileSync(join(dir, 'key.pem'), pem);
    const script = fileURLToPath(new URL('./update-rollout.mjs', import.meta.url));
    const out = execFileSync(process.execPath, [script, '--new-desktop', '--version', '2026.69.412', '--rollout', '10',
      '--key', join(dir, 'key.pem'), '--out', dir], { encoding: 'utf8' });
    assert.match(out, /update-desktop\.json: 2026\.69\.412, rollout 10%/);
    const bytes = readFileSync(join(dir, 'update-desktop.json'));
    const written = JSON.parse(bytes);
    assert.ok(Number.isSafeInteger(written.serial) && Math.abs(written.serial - Date.now() / 1000) < 600, 'the time of signing');
    assert.deepEqual(written, { schema: 1, version: '2026.69.412', rollout: 10, serial: written.serial });
    assert.ok(verify(null, bytes, pub, Buffer.from(readFileSync(join(dir, 'update-desktop.json.sig'), 'utf8').trim(), 'base64')));
    const held = restage({ bytes, signature: readFileSync(join(dir, 'update-desktop.json.sig'), 'utf8'), privateKeyPem: pem, hold: true });
    assert.ok(held.after.serial > written.serial);
    assert.deepEqual(held.after, { schema: 1, version: '2026.69.412', rollout: 10, serial: held.after.serial, hold: true });
    // What the release workflow asks before it publishes: do the apps' key and the signing key fit?
    const pubRaw = pub.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');
    const ok = execFileSync(process.execPath, [script, '--check-signed', dir, '--pubkey', pubRaw, '--version', '2026.69.412'], { encoding: 'utf8' });
    assert.match(ok, /update-desktop\.json: signed with the key the apps carry/);
    const otherRaw = pair().pub.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');
    assert.throws(() => execFileSync(process.execPath, [script, '--check-signed', dir, '--pubkey', otherRaw], { encoding: 'utf8', stdio: 'pipe' }),
      (e) => e.status === 1 && /not a pair/.test(e.stderr));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the release workflow stages a new release and the rollout workflow changes one, with the names the release already uses', () => {
  // In the published repository the two files are its workflows.
  const read = (name) => {
    for (const place of [`../../docs/foundation-${name}`, `../../.github/workflows/${name}`]) {
      try { return readFileSync(new URL(place, import.meta.url), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    throw new Error(`${name} not found`);
  };
  const release = read('installers.yml');
  // Every install takes a new release unless the variable says otherwise, and
  // a variable of 0 is 0: the default is given in the shell, not by an
  // expression that could take "0" for "not set".
  assert.match(release, /\n {10}ROLLOUT: \$\{\{ vars\.OCULITH_UPDATE_ROLLOUT \}\}\n/);
  assert.match(release, /\n {10}ROLLOUT="\$\{ROLLOUT:-100\}"\n/);
  assert.doesNotMatch(release, /OCULITH_UPDATE_ROLLOUT \|\|/);
  assert.doesNotMatch(release, /10 when it is not set|10 if unset/);
  assert.equal(shell('ROLLOUT=""; ROLLOUT="${ROLLOUT:-100}"; echo "$ROLLOUT"'), '100');
  assert.equal(shell('ROLLOUT="0"; ROLLOUT="${ROLLOUT:-100}"; echo "$ROLLOUT"'), '0');
  // The step's own check of the share, as it is written there.
  const guardAt = release.indexOf('          ROLLOUT="${ROLLOUT:-100}"');
  const guard = release.slice(guardAt, release.indexOf('          base=$(node', guardAt));
  assert.match(guard, /-le 100/);
  for (const [value, code] of [['', 0], ['0', 0], ['10', 0], ['100', 0], ['101', 1], ['ten', 1], ['-1', 1], ['1.5', 1], ['${{ vars.X }}', 1]]) {
    assert.equal(shellStatus(guard, { ROLLOUT: value }), code, `OCULITH_UPDATE_ROLLOUT=${JSON.stringify(value)}`);
  }
  // An older build that is run again does not take the place of a newer release.
  const newestAt = release.indexOf('          newest=$(gh release list');
  const newest = release.slice(newestAt, release.indexOf('          url="$GITHUB_SERVER_URL', newestAt));
  assert.match(newest, /exit 1/);
  for (const [latest, tag, code] of [['v2026.69.4', 'v2026.69.2', 1], ['v2026.69.4', 'v2026.69.11', 0], ['v2026.69.4', 'v2026.70.1', 0], ['', 'v2026.69.1', 0]]) {
    assert.equal(shellStatus(`gh() { printf '%s' "$LATEST"; }\n${newest}`, { GITHUB_REPOSITORY: 'o/r', LATEST: latest, tag }), code, `${tag} after ${latest || 'no release'}`);
  }
  // The summary says the share and how to raise it or withdraw the release.
  assert.match(release, /rollout share of \*\*\$ROLLOUT%\*\*/);
  assert.match(release, /gh workflow run update-rollout\.yml -R \$GITHUB_REPOSITORY -f tag=\$tag -f rollout=100/);
  assert.match(release, /gh workflow run update-rollout\.yml -R \$GITHUB_REPOSITORY -f tag=\$tag -f hold=true"/);
  assert.match(release, />> "\$GITHUB_STEP_SUMMARY"/);
  // The release says that it has a control file, and what was signed is
  // checked against the apps' key before anything is published.
  assert.match(release, /\{control: 1\}/);
  const check = release.indexOf('update-rollout.mjs --check-signed out --pubkey "$OCULITH_UPDATE_PUBKEY" --version "$version"');
  assert.ok(check > 0 && check < release.indexOf('gh release create'), 'checked before the release is created');
  assert.match(release, /\n {10}OCULITH_UPDATE_PUBKEY: \$\{\{ vars\.OCULITH_UPDATE_PUBKEY \}\}\n/);
  // The key file is removed however the step ends.
  const keyAt = release.indexOf(`printf '%s\\n' "$OCULITH_UPDATE_MANIFEST_KEY" > "$key"`);
  const trapAt = release.indexOf(`trap 'rm -f "$key"' EXIT`);
  assert.ok(trapAt > 0 && trapAt < keyAt, 'the trap is set before the key is written');
  assert.match(release, /android-update-manifest\.mjs[^\n]*\\\n[^\n]*--rollout "\$ROLLOUT"\n/);
  assert.match(release, /update-rollout\.mjs --new-desktop --version "\$version" --rollout "\$ROLLOUT"/);
  assert.match(release, /open-pdf-studio\/scripts\/update-rollout\.mjs\n/, 'the publish job checks the script out');
  const rollout = read('update-rollout.yml');
  assert.match(rollout, /workflow_dispatch:/);
  assert.doesNotMatch(rollout, /\n {2}(push|pull_request|schedule):/, 'only by hand');
  assert.match(rollout, /secrets\.OCULITH_UPDATE_MANIFEST_KEY/);
  const secrets = [...rollout.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(secrets)], ['OCULITH_UPDATE_MANIFEST_KEY'], 'no other secret');
  // Inputs reach the shell as environment values, never as script text.
  const run = rollout.slice(rollout.indexOf('run: |'));
  assert.doesNotMatch(run, /\$\{\{/);
  // The signed files stay with the run, also when the upload failed.
  assert.match(run, /--keep update-rollout-signed\)/);
  assert.match(run, /if: always\(\)\n\s+uses: actions\/upload-artifact@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+name: update-rollout-signed\n\s+path: update-rollout-signed\//);
  assert.match(run, /\[ "\$REPAIR" != true \] \|\| args\+=\(--repair\)/);
});

// --- the release's assets, as GitHub keeps them -----------------------------

/**
 * A release in memory with GitHub's rules: a name is taken once, an asset is
 * replaced only by deleting it. `fail(op, name)` makes a call fail; `log`
 * lists every call with the names on the release after it.
 */
function fakeRelease(files, { fail = () => false } = {}) {
  let id = 0;
  const assets = new Map();
  for (const [name, bytes] of Object.entries(files)) assets.set(++id, { name, bytes: Buffer.from(bytes) });
  const log = [];
  const names = () => [...assets.values()].map((a) => a.name);
  const call = (op, name, act) => {
    if (fail(op, name, log)) { log.push({ op, name, failed: true, names: names() }); throw new Error(`${op} ${name}: the connection was lost`); }
    act();
    log.push({ op, name, names: names() });
  };
  return {
    log, names,
    file: (name) => [...assets.values()].find((a) => a.name === name)?.bytes ?? null,
    drop: (name) => { for (const [key, a] of assets) if (a.name === name) assets.delete(key); },
    assets: () => [...assets].map(([key, a]) => ({ id: key, name: a.name })),
    download: (asset) => { const a = assets.get(asset.id); if (!a) throw new Error(`asset ${asset.id} is not there`); return Buffer.from(a.bytes); },
    upload: (name, bytes) => call('upload', name, () => {
      if (names().includes(name)) throw new Error(`${name} already exists`);
      assets.set(++id, { name, bytes: Buffer.from(bytes) });
    }),
    remove: (asset) => call('remove', assets.get(asset.id)?.name, () => { assets.delete(asset.id); }),
    rename: (asset, name) => call('rename', name, () => {
      if (names().includes(name)) throw new Error(`${name} already exists`);
      assets.get(asset.id).name = name;
    }),
  };
}

const TAG = 'v2026.69.412';
const APK_NAME = 'Oculith-Draw-Foundation-2026.69.412-android-arm64.apk';
const BASE = `https://example.invalid/releases/download/${TAG}`;
const SIGNED = ['update-android.json', 'update-android.json.sig', 'update-desktop.json', 'update-desktop.json.sig'];

/** A published release: installers stand-ins, the APK, latest.json and the four signed files. */
function published(pem, { rollout = 100, hold = null, control = true } = {}) {
  const apkBytes = Buffer.from('the apk');
  const android = signManifest(buildManifest({ apkBytes, version: '2026.69.412', url: `${BASE}/${APK_NAME}`, versionCode: 2027484831,
    notes: 'New', rollout, hold, serial: nextSerial(0, T0) }), pem);
  const desktop = signManifest(desktopControl({ version: '2026.69.412', rollout, hold, serial: nextSerial(0, T0) }), pem);
  return {
    'latest.json': JSON.stringify({ version: '2026.69.412', platforms: {}, ...(control ? { control: 1 } : {}) }),
    [APK_NAME]: apkBytes,
    'Oculith-Draw-Foundation-android-arm64.apk': apkBytes,
    'update-android.json': android.bytes,
    'update-android.json.sig': `${android.signature}\n`,
    'update-desktop.json': desktop.bytes,
    'update-desktop.json.sig': `${desktop.signature}\n`,
  };
}

const quiet = () => {};
const change = (api, pem, values, more = {}) => changeRelease({ api, tag: TAG, repo: 'example/repo', privateKeyPem: pem, downloadBase: BASE,
  now: T0 + 600_000, log: quiet, ...values, ...more });
const readPair = (api, name) => ({ json: JSON.parse(api.file(name)), bytes: api.file(name), signature: api.file(`${name}.sig`).toString('utf8') });

test('a hold reaches both signed files, and nothing else on the release changes', () => {
  const { pem, pub } = pair();
  const files = published(pem);
  const api = fakeRelease(files);
  const out = change(api, pem, { hold: true });
  assert.equal(out.uploaded, true);
  for (const name of ['update-android.json', 'update-desktop.json']) {
    const now = readPair(api, name);
    assert.equal(now.json.hold, true);
    assert.equal(now.json.rollout, 100);
    assert.equal(now.json.serial, (T0 + 600_000) / 1000, 'a higher serial than the published file');
    assert.ok(signedBy(now.bytes, now.signature, pub));
  }
  assert.deepEqual(api.names().sort(), Object.keys(files).sort(), 'the same assets, none left over');
  for (const name of ['latest.json', APK_NAME]) assert.deepEqual(api.file(name), Buffer.from(files[name]));
  assert.equal(readPair(api, 'update-android.json').json.sha256, JSON.parse(files['update-android.json']).sha256);
});

// Finding H1. `gh release upload --clobber` deletes the published file and
// then uploads; an upload that fails leaves the release without it.
test('an upload that fails leaves every published file in place', () => {
  const { pem } = pair();
  const files = published(pem, { rollout: 10 });
  for (const failing of SIGNED) {
    const api = fakeRelease(files, { fail: (op, name) => op === 'upload' && name === `${failing}${NEXT}` });
    assert.throws(() => change(api, pem, { rollout: 100 }, { attempts: 2 }), /is not as signed[\s\S]*--repair --tag v2026\.69\.412/);
    for (const name of SIGNED) {
      // What is on the release is the old file or the new one, never nothing.
      assert.ok(api.names().includes(name), `${name} is still there after the upload of ${failing} failed`);
    }
    assert.deepEqual(api.file(failing), Buffer.from(files[failing]), 'the file whose upload failed is the published one');
  }
});

test('the old file is deleted only when the new one is on the release, whole', () => {
  const { pem } = pair();
  const api = fakeRelease(published(pem));
  change(api, pem, { hold: true });
  for (const name of SIGNED) {
    const calls = api.log.filter((c) => c.name === name || c.name === `${name}${NEXT}`).map((c) => c.op);
    assert.deepEqual(calls, ['upload', 'remove', 'rename'], name);
    // The one moment a name is absent is between the delete and the rename.
    const absent = api.log.filter((c) => !c.names.includes(name));
    assert.equal(absent.length, 1, name);
    assert.deepEqual([absent[0].op, absent[0].name], ['remove', name]);
  }
  // A new file that does not read back as uploaded never takes the old one's place.
  const broken = fakeRelease(published(pem));
  const download = broken.download;
  broken.download = (asset) => {
    const name = broken.assets().find((a) => a.id === asset.id)?.name;
    return name?.endsWith(NEXT) ? Buffer.from('cut short') : download(asset);
  };
  assert.throws(() => change(broken, pem, { hold: true }, { attempts: 1 }), /is not as signed/);
  assert.ok(!broken.log.some((c) => c.op === 'remove' && SIGNED.includes(c.name)), 'no published file was deleted');
});

test('a call that fails once is tried again, and the run ends with the release read back', () => {
  const { pem, pub } = pair();
  for (const op of ['upload', 'remove', 'rename']) {
    let failed = false;
    const api = fakeRelease(published(pem), { fail: (o, name) => {
      if (failed || o !== op || !name?.startsWith('update-desktop.json')) return false;
      failed = true;
      return true;
    } });
    const lines = [];
    change(api, pem, { hold: true }, { log: (l) => lines.push(l) });
    assert.ok(failed, op);
    assert.ok(lines.some((l) => /^attempt 1 of 3: /.test(l)), `${op}: the failure is said`);
    assert.match(lines.at(-1), /updated and read back/);
    for (const name of ['update-android.json', 'update-desktop.json']) {
      const now = readPair(api, name);
      assert.ok(now.json.hold === true && signedBy(now.bytes, now.signature, pub), `${op}: ${name}`);
    }
    assert.ok(!api.names().some((n) => n.endsWith(NEXT)), 'nothing temporary is left');
  }
});

// Finding M2. A run that died between the delete and the rename, or after
// one of two files, leaves a release the plain command cannot read.
test('a run that cannot finish fails loudly with the command that repairs the release, and that command repairs it', () => {
  const { pem, pub } = pair();
  // The rename never works: update-android.json ends up deleted, its new file under the temporary name.
  const api = fakeRelease(published(pem, { rollout: 10 }), { fail: (op) => op === 'rename' && !api.mended });
  let message = '';
  try { change(api, pem, { hold: true }); } catch (e) { message = e.message; }
  assert.match(message, /release v2026\.69\.412 is not as signed/);
  assert.match(message, /node open-pdf-studio\/scripts\/update-rollout\.mjs --repair --tag v2026\.69\.412 --repo example\/repo --rollout 10 --hold true --key <manifest key PEM>/);
  assert.ok(!api.names().includes('update-android.json'), 'the state this test is about: a published file is gone');
  api.mended = true;
  // The plain command does not guess: it says what is wrong and how to repair it.
  assert.throws(() => change(api, pem, { rollout: 100 }), /update-android\.json: the file is missing[\s\S]*--repair --tag v2026\.69\.412/);
  // The command from the message.
  change(api, pem, { rollout: 10, hold: true }, { repair: true, versionCode: 2027484831 });
  for (const name of ['update-android.json', 'update-desktop.json']) {
    const now = readPair(api, name);
    assert.deepEqual([now.json.hold, now.json.rollout, now.json.version], [true, 10, '2026.69.412'], name);
    assert.ok(signedBy(now.bytes, now.signature, pub), name);
    assert.ok(now.json.serial > T0 / 1000, 'a higher serial than anything published before');
  }
  assert.ok(!api.names().some((n) => n.endsWith(NEXT)));
});

test('a lost file is rebuilt from the release and the stated values, not dropped and not guessed', () => {
  const { pem, pub } = pair();
  const files = published(pem, { rollout: 10 });
  for (const lost of SIGNED) {
    const api = fakeRelease(files);
    api.drop(lost);
    const name = lost.replace(/\.sig$/, '');
    // Before: a lost .json was left out without a word, a lost .sig stopped every run.
    assert.throws(() => change(api, pem, { hold: true }), new RegExp(`${name.replace('.', '\\.')}: [\\s\\S]*--repair`), lost);
    assert.throws(() => change(api, pem, { hold: true }, { repair: true }), /--repair needs both --rollout and --hold/);
    assert.deepEqual(api.log, [], 'nothing was changed by the refused runs');
    const lines = [];
    change(api, pem, { hold: true, rollout: 10 }, { repair: true, versionCode: 2027484831, notes: 'New', log: (l) => lines.push(l) });
    for (const file of ['update-android.json', 'update-desktop.json']) {
      const now = readPair(api, file);
      assert.ok(signedBy(now.bytes, now.signature, pub), `${lost}: ${file}`);
      assert.deepEqual([now.json.hold, now.json.rollout], [true, 10]);
    }
    assert.deepEqual(api.names().sort(), Object.keys(files).sort());
    const android = readPair(api, 'update-android.json').json;
    const before = JSON.parse(files['update-android.json']);
    // The rebuilt tablet manifest names the same APK as the published one did.
    for (const field of ['schema', 'app', 'version', 'url', 'sha256', 'size', 'versionCode', 'notes']) assert.deepEqual(android[field], before[field], field);
    if (name === 'update-android.json') assert.ok(lines.some((l) => l.includes(`rebuilt from ${APK_NAME}`)));
  }
  // A file whose signature is another key's is not copied into what gets signed.
  const other = pair();
  const foreign = published(other.pem);
  const api = fakeRelease({ ...files, 'update-desktop.json': Buffer.from(foreign['update-desktop.json'].toString().replace('"rollout": 100', '"rollout": 100,\n  "extra": "x"')) });
  assert.throws(() => change(api, pem, { hold: true }), /do not fit this key[\s\S]*--repair/);
  change(api, pem, { hold: false, rollout: 100 }, { repair: true });
  assert.ok(!('extra' in readPair(api, 'update-desktop.json').json));
});

test('a release that should have a file is told from one that never had it', () => {
  const { pem } = pair();
  // A release from before the desktop's control file: latest.json does not say it has one.
  const old = published(pem, { control: false });
  delete old['update-desktop.json'];
  delete old['update-desktop.json.sig'];
  const api = fakeRelease(old);
  const lines = [];
  change(api, pem, { hold: true }, { log: (l) => lines.push(l) });
  assert.ok(lines.some((l) => /^update-desktop\.json: this release has none/.test(l)), 'said, not passed over');
  assert.equal(readPair(api, 'update-android.json').json.hold, true);
  assert.ok(!api.names().includes('update-desktop.json'));
  // The same assets on a release whose latest.json says it has one: the file was lost.
  const lost = published(pem);
  delete lost['update-desktop.json'];
  delete lost['update-desktop.json.sig'];
  assert.throws(() => change(fakeRelease(lost), pem, { hold: true }), /update-desktop\.json: the release should have it and it is missing/);
  // A desktop-only release has no tablet manifest and wants none.
  const desktopOnly = published(pem);
  for (const name of [APK_NAME, 'Oculith-Draw-Foundation-android-arm64.apk', 'update-android.json', 'update-android.json.sig']) delete desktopOnly[name];
  const only = fakeRelease(desktopOnly);
  change(only, pem, { rollout: 50 });
  assert.equal(readPair(only, 'update-desktop.json').json.rollout, 50);
  // Neither file and nothing that says there should be one: nothing to change.
  assert.throws(() => change(fakeRelease({ 'latest.json': '{"version":"2026.69.412"}' }), pem, { hold: true }), /has neither/);
});

test('a file that was on the release before and is gone after is a failure', () => {
  const { pem } = pair();
  const api = fakeRelease(published(pem));
  const wanted = new Map([['update-desktop.json', Buffer.from('x')]]);
  const before = api.names();
  assert.deepEqual(faults(api, new Map(), before), []);
  api.drop('latest.json');
  assert.deepEqual(faults(api, new Map(), before), ['latest.json was on the release before and is gone']);
  assert.deepEqual(faults(api, wanted, []), ['update-desktop.json is not the file that was signed']);
  converge(api, wanted);
  assert.deepEqual(faults(api, wanted, []), []);
  // A rename that reports success and did nothing: read back, found, said.
  const lying = fakeRelease(published(pem));
  lying.rename = () => {};
  assert.throws(() => change(lying, pem, { hold: true }, { attempts: 1 }),
    /update-android\.json is missing; update-android\.json\.next was left behind[\s\S]*was on the release before and is gone/);
});

test('a dry run uploads nothing and keeps no signed file; a real run keeps what it signed', () => {
  const { pem } = pair();
  const dir = mkdtempSync(join(tmpdir(), 'update-rollout-keep-'));
  try {
    const api = fakeRelease(published(pem));
    const lines = [];
    const out = change(api, pem, { hold: true }, { dry: true, keep: join(dir, 'dry'), log: (l) => lines.push(l) });
    assert.equal(out.uploaded, false);
    assert.deepEqual(api.log, []);
    assert.ok(lines.includes('update-desktop.json 2026.69.412: rollout 100% -> held, rollout 100%, serial 1766000600'));
    assert.equal(lines.at(-1), 'dry run: nothing uploaded');
    assert.throws(() => readFileSync(join(dir, 'dry', 'update-desktop.json')), { code: 'ENOENT' }, 'a signed file of a change that was not made is kept nowhere');
    change(api, pem, { hold: true }, { keep: join(dir, 'kept') });
    for (const name of SIGNED) assert.deepEqual(readFileSync(join(dir, 'kept', name)), api.file(name));
    // Kept also when the upload fails: the run's artifact shows what was meant.
    const failing = fakeRelease(published(pem), { fail: (op) => op === 'upload' });
    assert.throws(() => change(failing, pem, { hold: true }, { keep: join(dir, 'failed'), attempts: 1 }));
    assert.equal(JSON.parse(readFileSync(join(dir, 'failed', 'update-desktop.json'))).hold, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what is signed is checked against the key the apps carry', () => {
  const { pem, pub } = pair();
  const der = pub.export({ type: 'spki', format: 'der' });
  const raw = der.subarray(12).toString('base64');
  const files = new Map(Object.entries(published(pem)).map(([name, bytes]) => [name, Buffer.from(bytes)]));
  for (const form of [raw, der.toString('base64'), pub.export({ type: 'spki', format: 'pem' }), ` ${raw}\n`]) {
    assert.deepEqual(checkSigned(files, form, { version: '2026.69.412' }), ['update-android.json', 'update-desktop.json']);
    assert.doesNotThrow(() => sameKey(pem, form));
  }
  const other = pair().pub.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');
  assert.throws(() => checkSigned(files, other), /not a pair/);
  assert.throws(() => sameKey(pem, other), /not the one the apps verify with/);
  assert.throws(() => checkSigned(files, raw, { version: '2026.69.413' }), /is for 2026\.69\.412, not 2026\.69\.413/);
  for (const bad of ['', 'AAAA', 'not a key', '${{ vars.OCULITH_UPDATE_PUBKEY }}']) assert.throws(() => publicKeyFrom(bad), /public key/, bad);
  const half = new Map(files);
  half.delete('update-desktop.json.sig');
  assert.throws(() => checkSigned(half, raw), /not both there/);
  assert.throws(() => checkSigned(new Map(), raw), /neither/);
  const changed = new Map(files);
  changed.set('update-android.json', Buffer.from(files.get('update-android.json').toString().replace('"rollout": 100', '"rollout": 99')));
  assert.throws(() => checkSigned(changed, raw), /not a pair/);
});

test('the repair command and the APK a manifest is rebuilt from', () => {
  assert.equal(repairCommand({ tag: TAG, rollout: 100, hold: false }),
    'node open-pdf-studio/scripts/update-rollout.mjs --repair --tag v2026.69.412 --rollout 100 --hold false --key <manifest key PEM>');
  assert.equal(apkAsset([APK_NAME, 'Oculith-Draw-Foundation-android-arm64.apk', 'latest.json'], '2026.69.412'), APK_NAME);
  assert.equal(apkAsset(['app.apk'], '2026.69.412'), 'app.apk');
  assert.throws(() => apkAsset(['a.apk', 'b.apk'], '2026.69.412'), /2 APK files/);
  assert.throws(() => apkAsset(['latest.json'], '2026.69.412'), /0 APK files/);
});

test('the script does not replace an asset by deleting it first', () => {
  const source = readFileSync(fileURLToPath(new URL('./update-rollout.mjs', import.meta.url)), 'utf8');
  const code = source.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /--clobber/);
});
