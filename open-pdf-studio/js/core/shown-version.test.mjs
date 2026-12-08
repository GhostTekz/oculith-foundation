// The version a person sees (window title, About) is the version the app
// was released as: the same one the update check compares.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildVersion, packagedVersion } from './shown-version.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a build shows the release\'s version when the release names one, else the source\'s', () => {
  assert.equal(buildVersion('2026.68.0', undefined), '2026.68.0');
  assert.equal(buildVersion('2026.68.0', ''), '2026.68.0');
  assert.equal(buildVersion('2026.68.0', null), '2026.68.0');
  assert.equal(buildVersion('2026.68.0', '2026.68.49'), '2026.68.49');
  assert.equal(buildVersion('2026.68.0', '2027.1.3'), '2027.1.3');
});

test('a release version that is not three numbers stops the build', () => {
  for (const bad of ['2026.68', 'v2026.68.49', '2026.68.49 ', '2026.68.49-rc1', '1.0.0 --debug', 'latest']) {
    assert.throws(() => buildVersion('2026.68.0', bad), /Invalid release version/u, bad);
  }
});

test('a packaged app shows its own native version where the build\'s differs from it', () => {
  // A release built without the build knowing its version: the native side has the real one.
  assert.equal(packagedVersion('2026.68.0', '2026.68.49'), '2026.68.49');
  assert.equal(packagedVersion('2026.68.49', '2026.68.49'), '2026.68.49');
  // No answer, or not a version: what the build shows stays.
  for (const none of [undefined, null, '', 'unknown', 2026, '2026.68']) assert.equal(packagedVersion('2026.68.0', none), '2026.68.0');
});

test('the build takes the shown version from the variable the release sets for the native version', () => {
  const vite = read('../../vite.config.js');
  assert.match(vite, /'__APP_VERSION__': JSON\.stringify\(buildVersion\(pkg\.version, process\.env\.OCUDRAW_RELEASE_VERSION\)\)/u);
  // The native app gets its version from the same variable (scripts/build-community.mjs).
  assert.match(read('../../scripts/build-community.mjs'), /env\.OCUDRAW_RELEASE_VERSION/u);
});

test('the title and About read that version, and a packaged app corrects it from its native version at start', () => {
  const title = read('../ui/chrome/tabs.js');
  assert.match(title, /const baseTitle = `\$\{edition\.productName\} v\$\{appVersion\(\)\}`/u, 'the window title');
  const appVersion = read('./app-version.js');
  assert.match(appVersion, /packagedVersion\(appVersion\(\), await app\.getVersion\(\)\)/u);
  assert.match(appVersion, /window\.__APP_VERSION__ = versie;\s+const \{ updateWindowTitle \}/u, 'About\'s source and the title follow');
  assert.match(read('./platform.js'), /export async function getAppVersion\(\) \{[^}]*window\.__APP_VERSION__/u, 'About asks the same value');
  assert.match(read('../main.js'), /m\.initPackagedVersionSync\(\)/u, 'asked once at start');
  const about = read('../solid/components/dialogs/AboutDialog.jsx');
  assert.match(about, /for version \{versionNumber\(\) \|\| source\(\)\.version\}/u, 'the source sentence names the app\'s version');
});
