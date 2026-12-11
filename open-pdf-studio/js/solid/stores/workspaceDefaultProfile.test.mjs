// An edition's default profile (`defaultProfile`): a first start, with no
// preferences stored, opens on it and keeps it; a start with stored
// preferences keeps its own layout, or the editor's default when it has
// none. The editor's own composition names no default profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { edition: foundation } = await import('../../editions/community.js');
const { assertEditionContract } = await import('../../editions/contract.js');
globalThis.__ocudrawEdition = {
  ...foundation,
  profiles: [{ id: 'counting', label: 'Counting', base: 'quantityTakeoff', workflow: 'measure' }],
  defaultProfile: 'counting',
};
const { state } = await import('../../core/state.ts');
const { markFreshPreferences } = await import('../../core/first-run.js');
const wl = await import('./workspaceLayout.js');

function start(prefs, fresh) {
  markFreshPreferences(fresh);
  state.preferences = prefs;
  return wl.restoreWorkspaceLayout();
}

test('a first start opens on the edition default profile and stores it', () => {
  assert.equal(wl.FIRST_START_PROFILE, 'counting');
  const layout = start({}, true);
  assert.equal(layout.profile, 'counting');
  assert.equal(layout.workflow, 'measure');
  assert.equal(state.preferences.workspaceLayout?.profile, 'counting', 'kept for the next start');
  // The next start reads it back (not a first start any more).
  assert.equal(start(JSON.parse(JSON.stringify(state.preferences)), false).profile, 'counting');
});

test('a start with stored preferences keeps its layout, or the editor default', () => {
  const mine = wl.createProfileLayout('reviewer');
  assert.equal(start({ workspaceLayout: JSON.parse(JSON.stringify(mine)) }, false).profile, 'reviewer');
  assert.equal(start({ theme: 'default' }, false).profile, wl.DEFAULT_PROFILE, 'an update: not a first start');
  assert.equal(start({ workspaceProfile: 'takeoff' }, false).profile, 'quantityTakeoff', 'the older keys still migrate');
  // Even a first start keeps a layout that is there (an install that brought its settings).
  assert.equal(start({ workspaceLayout: JSON.parse(JSON.stringify(mine)) }, true).profile, 'reviewer');
  // A reset (garbage layout) goes to the editor default, not the edition's.
  assert.equal(start({ workspaceLayout: { version: 99 } }, false).profile, wl.DEFAULT_PROFILE);
  markFreshPreferences(false);
});

test('the contract: defaultProfile is optional, and a profile id when given', () => {
  assert.equal(foundation.defaultProfile, undefined, 'the editor itself names none');
  assert.doesNotThrow(() => assertEditionContract({ ...foundation, defaultProfile: 'basic' }));
  for (const bad of ['', 5, {}]) {
    assert.throws(() => assertEditionContract({ ...foundation, defaultProfile: bad }), /defaultProfile/);
  }
});

test('loadPreferences marks a start that found nothing stored', () => {
  const src = readFileSync(new URL('../../core/preferences.js', import.meta.url), 'utf8');
  assert.match(src, /markFreshPreferences\(!loaded\);\s*if \(loaded\) \{/);
});
