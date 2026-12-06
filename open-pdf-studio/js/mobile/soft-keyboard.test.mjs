// A field the app focused gets the keyboard, as an Android text field does
// (soft-keyboard.js).

import assert from 'node:assert/strict';
import test from 'node:test';

import { raiseKeyboardFor, KEYBOARD_ASK_MS } from './soft-keyboard.js';

function rig({ focused = true } = {}) {
  const field = { isConnected: true };
  const calls = [];
  const waits = [];
  const io = {
    show: async () => { calls.push('show'); },
    active: () => (rig.focus ?? (focused ? field : null)),
    wait: async (ms) => { waits.push(ms); },
  };
  rig.focus = undefined;
  return { field, calls, waits, io };
}

test('a focused field gets the keyboard at once and once more a moment later', async () => {
  const r = rig();
  assert.equal(await raiseKeyboardFor(r.field, r.io), KEYBOARD_ASK_MS.length);
  assert.deepEqual(r.calls, ['show', 'show']);
  assert.deepEqual(r.waits, KEYBOARD_ASK_MS.filter((ms) => ms > 0));
});

test('a field without the focus gets no keyboard', async () => {
  const r = rig({ focused: false });
  assert.equal(await raiseKeyboardFor(r.field, r.io), 0);
  assert.deepEqual(r.calls, []);
});

test('a field that lost the focus meanwhile is not asked for again', async () => {
  const r = rig();
  r.io.wait = async () => { rig.focus = { other: true }; };
  assert.equal(await raiseKeyboardFor(r.field, r.io), 1);
  assert.deepEqual(r.calls, ['show']);
});

test('a field that is gone is left alone', async () => {
  const r = rig();
  r.field.isConnected = false;
  assert.equal(await raiseKeyboardFor(r.field, r.io), 0);
  assert.equal(await raiseKeyboardFor(null, r.io), 0);
});

test('a keyboard that cannot be shown ends quietly', async () => {
  const r = rig();
  r.io.show = async () => { throw new Error('no tablet shell'); };
  assert.equal(await raiseKeyboardFor(r.field, r.io), 0);
});

// The note popup: the focus it takes when it opens is not taken away by the
// mouse events that follow the tap which opened it, and a tablet asks for
// the keyboard (StickyNotePopup.jsx).
test('the note keeps the focus it takes when it opens, and asks for the keyboard on a tablet', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../solid/components/StickyNotePopup.jsx', import.meta.url), 'utf8');
  const mount = src.slice(src.indexOf('onMount(() => {'), src.indexOf('onCleanup(() => {', src.indexOf('onMount(() => {')));
  assert.match(mount, /textareaRef\.focus\(\);[\s\S]*if \(tablet\) void raiseKeyboardFor\(textareaRef\);/);
  // Outside presses count from the first new press, not from the opening tap.
  assert.match(mount, /document\.addEventListener\('pointerdown', armOutsideClick, true\);/);
  assert.doesNotMatch(mount.slice(0, mount.indexOf('const armOutsideClick')), /addEventListener\('mousedown', handleOutsideClick\)/);
  assert.match(mount, /const armOutsideClick = \(\) => \{[\s\S]*document\.addEventListener\('mousedown', handleOutsideClick\);/);
});
