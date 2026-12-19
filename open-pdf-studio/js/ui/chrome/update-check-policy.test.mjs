// The startup update check (update-check-policy.js): on by default in a signed
// release, off when the user turns it off, never in a build without an update
// channel; Help ▸ Check for Updates stays available; the preference is in
// every locale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import { startupUpdateCheckWanted, updaterConfigured, offerAfterGate, gateRequest } from './update-check-policy.js';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { DEFAULT_PREFERENCES } = await import('../../core/constants.js');

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), 'utf8');

test('only a build with the update channel is configured', () => {
  assert.equal(updaterConfigured({ VITE_OCULITH_UPDATER_ENABLED: 'true' }), true);
  assert.equal(updaterConfigured({ VITE_OCULITH_UPDATER_ENABLED: 'false' }), false);
  assert.equal(updaterConfigured({}), false);
  assert.equal(updaterConfigured(undefined), false);
});

test('the startup check is on by default and honours the preference', () => {
  assert.equal(DEFAULT_PREFERENCES.checkForUpdatesOnStart, true);
  assert.equal(startupUpdateCheckWanted(DEFAULT_PREFERENCES, true), true);
  assert.equal(startupUpdateCheckWanted({ ...DEFAULT_PREFERENCES, checkForUpdatesOnStart: false }, true), false);
  assert.equal(startupUpdateCheckWanted({}, true), true, 'a profile saved before the preference keeps the default');
  assert.equal(startupUpdateCheckWanted(DEFAULT_PREFERENCES, false), false, 'no channel, no check');
});

test('main.js asks the policy before the startup check', () => {
  const main = read('../../main.js');
  const at = main.indexOf('startupUpdateCheckWanted(state.preferences, updaterConfigured())');
  assert.ok(at > 0, 'startup check consults the preference');
  assert.ok(at < main.indexOf("import('./ui/chrome/updater.js')", at), 'before the updater loads');
});

test('Help ▸ Check for Updates asks on demand, not quietly', () => {
  const src = read('../../solid/commands/oculith.js');
  assert.match(src, /id: 'help\.checkForUpdates'[\s\S]*?checkForUpdates\(false\)/);
  assert.match(read('../../solid/commands/menus.js'), /'help\.checkForUpdates'/);
  for (const lang of ['en', 'nl']) {
    const common = JSON.parse(read(`../../i18n/locales/${lang}/common.json`).replace(/^﻿/, ''));
    assert.equal(typeof common.commands.checkForUpdates, 'string', `${lang} command label`);
  }
});

test('every locale has the preference text, translated', () => {
  const dir = join(here, '../../i18n/locales');
  const text = (l) => JSON.parse(readFileSync(join(dir, l, 'preferences.json'), 'utf8').replace(/^﻿/, '')).general?.checkForUpdatesOnStart;
  const en = text('en');
  assert.equal(en, 'Check for updates when the app starts');
  const locales = readdirSync(dir);
  assert.equal(locales.length, 39);
  for (const l of locales) {
    assert.ok(typeof text(l) === 'string' && text(l).trim(), `${l} missing`);
    if (l !== 'en') assert.notEqual(text(l), en, `${l} is the English text`);
  }
});

test('a found update is offered only when its release is open to this install', () => {
  assert.equal(offerAfterGate({ state: 'open' }), 'offer');
  assert.equal(offerAfterGate({ state: 'held' }), 'none', 'withdrawn: the same as no update');
  assert.equal(offerAfterGate({ state: 'notYet' }), 'none', 'staged, not this install yet: silent');
  assert.equal(offerAfterGate({ state: 'retry', reason: 'offline' }), 'later');
  assert.equal(offerAfterGate({}), 'later', 'never offered on an answer that is not understood');
  assert.equal(offerAfterGate(undefined), 'later');
});

test('the desktop asks about the release before it shows the update, and says who asked', () => {
  const page = read('./updater.js');
  const ask = page.indexOf('askReleaseGate(update, !silent)');
  assert.ok(ask > page.indexOf('await check()'));
  assert.ok(ask < page.indexOf("openDialog('update'"));
  const gate = read('./update-gate.js');
  assert.match(gate, /invoke\('update_release_gate', gateRequest\(update, manual\)\)/);
  const lib = read('../../../src-tauri/src/lib.rs');
  assert.ok(lib.includes('update_gate::update_release_gate,'), 'the command is registered');
});

test('the question says whether the release declares a control file', () => {
  // As the release workflow writes latest.json: "control": 1 beside the platforms.
  const update = { version: '2026.69.412', rawJson: { version: '2026.69.412', platforms: {}, control: 1 } };
  assert.deepEqual(gateRequest(update, false), { version: '2026.69.412', manual: false, declared: true });
  assert.deepEqual(gateRequest(update, true), { version: '2026.69.412', manual: true, declared: true });
  // A release from before control files, and anything that is not the mark.
  for (const rawJson of [{ version: '2026.69.412' }, { control: 0 }, { control: '1' }, { control: true }, null, undefined]) {
    assert.equal(gateRequest({ version: '2026.69.412', rawJson }, false).declared, false, JSON.stringify(rawJson));
  }
  assert.equal(gateRequest({ version: '2026.69.412' }, undefined).manual, false);
  // The native side takes the three by these names (camelCase of its arguments).
  const native = read('../../../src-tauri/src/update_gate.rs');
  const command = native.slice(native.indexOf('pub async fn update_release_gate('));
  for (const name of ['version: String', 'manual: Option<bool>', 'declared: Option<bool>']) assert.ok(command.slice(0, 400).includes(name), name);
});

test('the release is asked about again when the person starts the install', () => {
  const dialog = read('../../solid/components/dialogs/UpdateDialog.jsx');
  const ask = dialog.indexOf('await askReleaseGate(upd, true)');
  const install = dialog.indexOf('upd.downloadAndInstall(');
  assert.ok(ask > 0 && install > 0 && ask < install, 'asked before anything is downloaded');
  const between = dialog.slice(ask, install);
  assert.match(between, /if \(offer !== 'offer'\) \{[\s\S]*?return;\n    \}/, 'and nothing is installed unless the answer is to offer it');
  // What the dialog then says is in the dialog's own namespace, and names no address.
  for (const lang of ['en', 'nl']) {
    const text = JSON.parse(read(`../../i18n/locales/${lang}/dialogs.json`).replace(/^\uFEFF/, '')).update;
    for (const key of ['withdrawn', 'notConfirmed']) {
      assert.ok(typeof text[key] === 'string' && text[key].trim(), `${lang} update.${key}`);
      assert.ok(dialog.includes(`t('update.${key}')`), `the dialog uses update.${key}`);
      assert.doesNotMatch(text[key], /https?:|\{\{/);
    }
  }
});

test('a release that could not be confirmed is said without an address or a technical reason', () => {
  const page = read('./updater.js');
  const said = page.slice(page.indexOf('function showNotConfirmedMessage()'), page.indexOf('function showUpdateError('));
  assert.match(said, /could not be confirmed/);
  assert.doesNotMatch(said, /reason|error\.|https?:/);
  assert.match(page, /offer === 'later'\) showNotConfirmedMessage\(\)/);
});
