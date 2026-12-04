// Company tablet presets (managed-config.js): parsing the policy values,
// hidden tools, and the presets written over the user's preferences.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseManaged, isHiddenBy, enforceManaged, MANAGED_KEYS } from './managed-config.js';

test('only known keys with allowed values are taken; unset and junk are ignored', () => {
  const m = parseManaged({ gloveMode: 'on', fingerDraw: 'NEVER', tabletHand: 'unset', measureDisplayUnit: 'ft-in',
    checkForUpdatesOnStart: 'off', keepScreenAwake: 'maybe', theme: 'light', hiddenTools: '' });
  assert.deepEqual(m.prefs, { gloveMode: true, checkForUpdatesOnStart: false, fingerDraw: 'never', measureDisplayUnit: 'ft-in' });
  assert.deepEqual(parseManaged(null), { prefs: {}, hidden: [] });
  assert.ok(MANAGED_KEYS.includes('tabletHand'));
});

test('hidden tools: ids and prefixes, separated by commas or spaces; bad entries dropped', () => {
  const m = parseManaged({ hiddenTools: 'tools.markup.pen, tools.raceway.  file.share;javascript:x() tools.markup.pen' });
  assert.deepEqual(m.hidden, ['tools.markup.pen', 'tools.raceway.', 'file.share']);
  assert.equal(isHiddenBy(m.hidden, 'tools.raceway.conduit'), true);
  assert.equal(isHiddenBy(m.hidden, 'tools.markup.pen'), true);
  assert.equal(isHiddenBy(m.hidden, 'tools.markup.penEraser'), false, 'an id is exact unless it ends in a dot');
});

test('the presets are written over the preferences', () => {
  const prefs = { gloveMode: false, fingerDraw: 'auto', tabletHand: 'left' };
  assert.equal(enforceManaged(prefs, { prefs: { gloveMode: true, fingerDraw: 'never' }, hidden: [] }), true);
  assert.deepEqual(prefs, { gloveMode: true, fingerDraw: 'never', tabletHand: 'left' });
  assert.equal(enforceManaged(prefs, { prefs: { gloveMode: true }, hidden: [] }), false, 'nothing to change');
});
