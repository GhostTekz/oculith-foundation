// What the user is told when the Android self-update fails.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { updateFailure, updateFailureText, stageError } from './self-update-failures.js';

const key = (failure) => updateFailure(failure).key.replace('selfUpdate.fail.', '');
const MANIFEST = 'https://example.invalid/foundation/android/latest.json';

test('the check: no connection, a server answer that is not the update, a description that does not verify', () => {
  assert.equal(key({ stage: 'check', reason: `${MANIFEST}: error sending request for url (${MANIFEST})` }), 'offline');
  assert.equal(key({ stage: 'check', reason: `${MANIFEST}: operation timed out` }), 'offline');
  assert.equal(key({ stage: 'check', reason: `${MANIFEST}: HTTP 404 Not Found` }), 'server');
  assert.equal(key({ stage: 'check', reason: `${MANIFEST}.sig: HTTP 503 Service Unavailable` }), 'server');
  assert.equal(key({ stage: 'check', reason: "the manifest's signature does not verify" }), 'untrusted');
  assert.equal(key({ stage: 'check', reason: 'signature is not base64' }), 'untrusted');
  assert.equal(key({ stage: 'check', reason: 'manifest: expected value at line 1 column 1' }), 'untrusted');
  assert.equal(key({ stage: 'check', reason: `${MANIFEST}: larger than 65536 bytes` }), 'untrusted');
  assert.equal(key({ stage: 'check', reason: 'public key has 31 bytes' }), 'untrusted');
  assert.equal(key({ stage: 'check', reason: 'something new' }), 'check');
  assert.equal(key({}), 'check', 'nothing known: still a sentence, never an empty box');
});

test('an update the app turned down: too old to update itself, or not valid for this app', () => {
  assert.equal(key({ state: 'refused', reason: 'this version is too old to update directly' }), 'tooOld');
  for (const reason of ['the manifest is for another app', 'unknown manifest schema', 'the APK URL is not https',
    'sha256 is not 64 hex digits', 'the APK size is out of range', 'a version is not year.minor.patch', 'minVersion is not a version']) {
    assert.equal(key({ state: 'refused', reason }), 'refused', reason);
  }
});

test('the download: interrupted, no room, a server answer, a damaged file', () => {
  assert.equal(key({ stage: 'download', reason: 'the download stopped at 1048576 of 73400320 bytes' }), 'interrupted');
  assert.equal(key({ stage: 'download', reason: 'error sending request for url (https://example.invalid/a.apk)' }), 'interrupted');
  assert.equal(key({ stage: 'download', reason: 'error decoding response body' }), 'interrupted');
  assert.equal(key({ stage: 'download', reason: 'No space left on device (os error 28)' }), 'storage');
  assert.equal(key({ stage: 'download', reason: 'download: HTTP 500 Internal Server Error' }), 'server');
  assert.equal(key({ stage: 'download', reason: "the download's sha256 does not match the manifest" }), 'damaged');
  assert.equal(key({ stage: 'download', reason: 'the download is larger than the manifest says' }), 'damaged');
  assert.equal(key({ stage: 'download', reason: 'Permission denied (os error 13)' }), 'download');
});

test('the install: a damaged file, no room, anything else', () => {
  assert.equal(key({ stage: 'install', reason: 'the downloaded APK does not match the manifest' }), 'damaged');
  assert.equal(key({ stage: 'install', reason: 'No space left on device (os error 28)' }), 'installStorage');
  assert.equal(key({ stage: 'install', reason: 'INSTALL_FAILED_INSUFFICIENT_STORAGE: not enough space' }), 'installStorage');
  assert.equal(key({ stage: 'install', reason: 'not a downloaded update' }), 'install');
  assert.equal(key({ stage: 'install', reason: '' }), 'install');
});

test("the install Android turned down: worded by the installer's status, a plain failure by its reason", () => {
  const turnedDown = { aborted: 'cancelled', blocked: 'blocked', conflict: 'conflict', incompatible: 'incompatible', invalid: 'invalid',
    storage: 'installStorage', noAnswer: 'noAnswer' };
  for (const [code, k] of Object.entries(turnedDown)) assert.equal(key({ stage: 'install', code, reason: 'INSTALL_FAILED_X: why' }), k, code);
  assert.equal(key({ stage: 'install', code: 'failure', reason: 'INSTALL_FAILED_INTERNAL_ERROR' }), 'install');
  assert.equal(key({ stage: 'install', code: 'failure', reason: 'INSTALL_FAILED_INSUFFICIENT_STORAGE' }), 'installStorage');
  assert.equal(key({ stage: 'install', code: 'toString', reason: '' }), 'install', 'an unknown word is no key');
  // The status words an install only.
  assert.equal(key({ stage: 'download', code: 'conflict', reason: 'x' }), 'download');
  assert.equal(key({ stage: 'check', code: 'noAnswer', reason: '' }), 'check');
});

test('the text is the plain message, with the technical reason after it and never alone', () => {
  const t = (k, o) => (k === 'selfUpdate.fail.details' ? `Details: ${o.detail}` : `[${k}${o?.version ? ` ${o.version}` : ''}]`);
  assert.equal(updateFailureText({ stage: 'download', reason: '  No space left on device\n(os error 28) ' }, t),
    '[selfUpdate.fail.storage]\n\nDetails: No space left on device (os error 28)');
  assert.equal(updateFailureText({ stage: 'install', reason: '', version: '2026.70.0' }, t), '[selfUpdate.fail.install 2026.70.0]');
});

test('an error keeps the step it came from', () => {
  const e = stageError('download', 'the download stopped at 1 of 2 bytes');
  assert.equal(e.stage, 'download');
  assert.equal(e.message, 'the download stopped at 1 of 2 bytes');
  assert.equal(stageError('install', new Error('x')).message, 'x');
});

test('every failure message exists in English and Dutch, says what to do, and carries no code of its own', () => {
  const keys = ['offline', 'server', 'untrusted', 'check', 'tooOld', 'refused', 'interrupted', 'storage', 'damaged',
    'download', 'installStorage', 'install', 'cancelled', 'blocked', 'conflict', 'incompatible', 'invalid', 'noAnswer', 'details'];
  for (const lang of ['en', 'nl']) {
    const all = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/common.json`, import.meta.url), 'utf8'));
    const fail = all.selfUpdate?.fail || {};
    assert.deepEqual(Object.keys(fail).sort(), [...keys].sort(), `${lang}: the keys of selfUpdate.fail`);
    for (const k of keys.filter((x) => x !== 'details')) {
      assert.ok(fail[k].length >= 40, `${lang} ${k}: a whole sentence`);
      assert.ok(!/HTTP|sha|os error|manifest|APK|\d{3}/u.test(fail[k]), `${lang} ${k}: plain words`);
    }
    assert.ok(fail.details.includes('{{detail}}'), `${lang}: the detail line carries the reason`);
    for (const k of ['title', 'upToDate', 'storeBuild', 'allowInstall', 'tryAgain']) {
      assert.equal(typeof all.selfUpdate[k], 'string', `${lang}: selfUpdate.${k}`);
    }
  }
});

test('the page words every failing step, and the update itself runs as before', () => {
  const page = readFileSync(new URL('./self-update.js', import.meta.url), 'utf8');
  // The download's failure is told apart from the check's; the error goes on as it did.
  assert.match(page, /const d = await invoke\('mobile_update_download'\)\.catch\(\(e\) => \{ throw stageError\('download', e\); \}\);/);
  // A failed install goes to the banner with its reason (self-update-flow.js
  // makes it the failed state, which offers Try again; its test covers that,
  // and Android's "install unknown apps" setting explained while it is open).
  assert.match(page, /step\(\{ type: 'installFailed', reason: e\?\.message \?\? e \}\);\s*return false;/);
  assert.match(page, /const text = view\.text\.failure \? updateFailureText\(view\.text\.failure, t\) : t\(view\.text\.key, view\.text\.options\);/);
  assert.match(page, /step\(\{ type: 'installResult', result: r \}\);\s*return r\?\.state !== 'permission';/);
  // The check at start stays silent when it fails.
  assert.match(page, /checkForAndroidUpdate\(\)\.catch\(\(e\) => console\.warn\('\[update\] check failed:', e\?\.message \|\| e\)\);/);
  // The update itself still goes through the same native calls; the page
  // also asks what became of an install and can show Android's question again.
  const calls = [...new Set([...page.matchAll(/invoke\('(mobile_update_[a-z_]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(calls, ['mobile_update_check', 'mobile_update_confirm', 'mobile_update_download', 'mobile_update_install',
    'mobile_update_status', 'mobile_update_whats_new']);
});

test('Help > Check for Updates shows the plain message, translated, never the bare reason', () => {
  const updater = readFileSync(new URL('../ui/chrome/updater.js', import.meta.url), 'utf8');
  const android = updater.slice(updater.indexOf("=== 'android'"), updater.indexOf('// Only a signed release build'));
  assert.match(android, /\.catch\(\(e\) => \(\{ state: 'error', stage: e\?\.stage \|\| 'check', reason: String\(e\?\.message \|\| e\) \}\)\);/);
  assert.match(android, /: updateFailureText\(r, t\);/);
  assert.match(android, /t\('selfUpdate\.upToDate', \{ product: edition\.productName, version: r\.current \}\)/);
  assert.match(android, /t\('selfUpdate\.storeBuild', \{ product: edition\.productName \}\)/);
  assert.match(android, /showMessage\(text, t\('selfUpdate\.title'\)\);/);
  assert.doesNotMatch(android, /Could not check for updates|is up to date\.`|'Software Update'/);
});

test('an install that waits because the release could not be confirmed, and a manifest older than one already read', () => {
  // mobile_update.rs: the server answered at the install and what it gave is
  // not a manifest to act on. The install failed; Try again is offered.
  for (const why of ['update-android.json: HTTP 503 Service Unavailable', "the manifest's signature does not verify",
    "the release's values are older than the ones this install has already read"]) {
    const reason = `the update could not be confirmed with the release just now (${why})`;
    const f = updateFailure({ stage: 'install', reason });
    assert.equal(f.key, 'selfUpdate.fail.install', why);
    assert.equal(f.detail, reason);
    assert.doesNotMatch(f.detail, /https?:\/\//);
  }
  // At the check, an earlier signed manifest served again is a refused update.
  const stale = updateFailure({ stage: 'check', state: 'refused', reason: "the release's values are older than the ones this install has already read" });
  assert.equal(stale.key, 'selfUpdate.fail.refused');
});
