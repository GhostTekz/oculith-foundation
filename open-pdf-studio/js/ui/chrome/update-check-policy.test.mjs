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
import { startupUpdateCheckWanted, updaterConfigured } from './update-check-policy.js';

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
