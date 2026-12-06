// The one-time hint about saving from a set folder (set-folder-hint.js).

import assert from 'node:assert/strict';
import test from 'node:test';

import { offerSetFolderHint, setFolderHintDue } from './set-folder-hint.js';

const t = (key, o = {}) => o.defaultValue || key;

function rig(prefs = {}) {
  const calls = [];
  const preferences = { setFolderSaveHintShown: false, ...prefs };
  const io = {
    t,
    preferences: async () => preferences,
    save: async () => { calls.push(['save', preferences.setFolderSaveHintShown]); },
    ask: async (o) => { calls.push(['ask', o.title, o.message, o.choices.map((c) => c.label)]); return rig.answer; },
  };
  rig.answer = 'ok';
  return { io, calls, preferences };
}

test('after a save written over a drawing opened by itself, on storage that takes a swap: shown, in plain words', async () => {
  const r = rig();
  assert.equal(await offerSetFolderHint({ folderHint: true, swapped: false }, r.io), true);
  assert.deepEqual(r.calls[0], ['save', true], 'marked as shown before it is shown');
  assert.equal(r.calls[1][1], 'A safer save for this drawing');
  assert.match(r.calls[1][2], /Add its folder under Open > Places and open the drawing from there/u);
  assert.match(r.calls[1][2], /can no longer leave the file cut short/u);
  assert.deepEqual(r.calls[1][3], ['OK']);
});

test('once: not again after the next save, nor after it was closed without an answer', async () => {
  const r = rig();
  rig.answer = null;
  assert.equal(await offerSetFolderHint({ folderHint: true }, r.io), true);
  assert.equal(await offerSetFolderHint({ folderHint: true }, r.io), false);
  assert.equal(r.calls.filter((c) => c[0] === 'ask').length, 1);
  assert.equal(r.preferences.setFolderSaveHintShown, true);
});

test('not where it would not help, and not after a save that was swapped in', async () => {
  const r = rig();
  // A cloud document, or any provider that takes no swap: the plugin says no.
  assert.equal(await offerSetFolderHint({ folderHint: false, swapped: false }, r.io), false);
  // Opened from a set folder and swapped in: nothing to hint at.
  assert.equal(await offerSetFolderHint({ folderHint: false, swapped: true }, r.io), false);
  assert.equal(await offerSetFolderHint({ folderHint: true, swapped: true }, r.io), false);
  // An older shell says nothing.
  assert.equal(await offerSetFolderHint({}, r.io), false);
  assert.equal(await offerSetFolderHint(null, r.io), false);
  assert.deepEqual(r.calls, []);
  assert.equal(setFolderHintDue({ folderHint: true }, { setFolderSaveHintShown: true }), false);
  assert.equal(setFolderHintDue({ folderHint: true }, {}), true);
});

test('a preference that cannot be kept does not stop the hint', async () => {
  const r = rig();
  r.io.save = async () => { throw new Error('disk'); };
  assert.equal(await offerSetFolderHint({ folderHint: true }, r.io), true);
});
