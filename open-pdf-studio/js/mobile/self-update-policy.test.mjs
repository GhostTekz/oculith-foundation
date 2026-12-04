// When the Android app checks for and installs an update.
import assert from 'node:assert/strict';
import test from 'node:test';
import { startupCheckAllowed, hasUnsavedWork, readyBanner } from './self-update-policy.js';

test('the startup check follows the update-check setting (off: no request)', () => {
  assert.equal(startupCheckAllowed({ checkForUpdatesOnStart: true }), true);
  assert.equal(startupCheckAllowed({}), true, 'a profile from before the setting keeps the default');
  assert.equal(startupCheckAllowed({ checkForUpdatesOnStart: false }), false);
});

test('an unsaved document or text being typed holds the install', () => {
  assert.equal(hasUnsavedWork([{ modified: false }, { modified: false }]), false);
  assert.equal(hasUnsavedWork([{ modified: false }, { modified: true }]), true);
  assert.equal(hasUnsavedWork([], { isContentEditable: true }), true);
  assert.equal(hasUnsavedWork([], { isContentEditable: false, closest: () => null }), false);
  assert.equal(hasUnsavedWork(null), false);
});

test('the banner says whether the update waits for a save', () => {
  assert.deepEqual(readyBanner('2026.69.0', false), { version: '2026.69.0', key: 'selfUpdate.ready' });
  assert.deepEqual(readyBanner('2026.69.0', true), { version: '2026.69.0', key: 'selfUpdate.readyAfterSave' });
});

test('the page wires: What\'s new first, the check only behind the setting, install after a save', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./self-update.js', import.meta.url), 'utf8');
  const start = src.slice(src.indexOf('export function startAndroidSelfUpdate'));
  assert.ok(start.indexOf('whatsNew()') < start.indexOf('startupCheckAllowed'), "What's new does not wait for the setting");
  assert.ok(start.indexOf('if (!startupCheckAllowed(state.preferences))') < start.indexOf('checkForAndroidUpdate()'), 'no check with the setting off');
  assert.match(src, /async function install\(\) \{\n  if \(!ready \|\| installing \|\| unsaved\(\)\) return false;/, 'never installs over unsaved work');
});
