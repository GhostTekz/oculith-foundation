// A field the app focused gets the keyboard, as an Android text field does
// (soft-keyboard.js).

import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync } from 'node:fs';
import { raiseKeyboardFor, KEYBOARD_ASK_MS, takesKeyboard, keyboardAfter, releaseKeyboard, lowerKeyboardIfIdle } from './soft-keyboard.js';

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

const el = (tagName, extra = {}) => ({ nodeType: 1, tagName, ...extra });

test('what takes typing: text fields, text areas, editable text; not buttons, boxes or the page', () => {
  for (const type of ['text', 'search', 'email', 'url', 'tel', 'password', 'number', '']) assert.equal(takesKeyboard(el('INPUT', { type })), true, type || '(no type)');
  for (const type of ['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file']) assert.equal(takesKeyboard(el('INPUT', { type })), false, type);
  assert.equal(takesKeyboard(el('TEXTAREA')), true);
  assert.equal(takesKeyboard(el('DIV', { isContentEditable: true })), true);
  assert.equal(takesKeyboard(el('INPUT', { type: 'text', readOnly: true })), false, 'read-only');
  assert.equal(takesKeyboard(el('TEXTAREA', { disabled: true })), false, 'disabled');
  for (const tagName of ['BODY', 'DIV', 'BUTTON', 'CANVAS', 'A']) assert.equal(takesKeyboard(el(tagName)), false, tagName);
  assert.equal(takesKeyboard(null), false);
  assert.equal(takesKeyboard({ nodeType: 3 }), false, 'a text node');
});

test('hide or keep, given what has the focus (or was pressed) after the close', () => {
  assert.equal(keyboardAfter(null), 'hide', 'nothing: the drawing was pressed');
  assert.equal(keyboardAfter(el('BODY')), 'hide', 'the focus fell to the page');
  assert.equal(keyboardAfter(el('DIV', { className: 'modal-dialog confirm-dialog' })), 'hide', 'a dialog with nothing to type into');
  assert.equal(keyboardAfter(el('TEXTAREA', { className: 'sticky-popup-textarea' })), 'keep', 'another note');
  assert.equal(keyboardAfter(el('INPUT', { type: 'text' })), 'keep', 'a text field (a rename, a sheet number)');
});

test('a note\'s field gives up the keyboard as it closes, only while it has the focus, never for a field that takes typing next', () => {
  const field = { blurred: 0, blur() { this.blurred += 1; } };
  assert.equal(releaseKeyboard(field, null, { active: () => field }), true);
  assert.equal(field.blurred, 1, 'blurred once: its keyboard goes down');
  assert.equal(releaseKeyboard(field, el('TEXTAREA'), { active: () => field }), false, 'another note was pressed: the keyboard stays');
  assert.equal(releaseKeyboard(field, el('INPUT', { type: 'number' }), { active: () => field }), false);
  assert.equal(field.blurred, 1, 'no lowering and raising in between');
  assert.equal(releaseKeyboard(field, null, { active: () => el('INPUT', { type: 'text' }) }), false, 'the field no longer has the focus: left alone');
  assert.equal(releaseKeyboard(null, null, { active: () => null }), false);
});

test('wired: every close of a typed note releases the keyboard; a dialog blurs a text field outside it, never one inside', () => {
  const note = readFileSync(new URL('../solid/components/StickyNotePopup.jsx', import.meta.url), 'utf8');
  assert.match(note, /const handleClose = \(next = null\) => \{\s*if \(tablet\) releaseKeyboard\(textareaRef, next\?\.nodeType === 1 \? next : null\);\s*closeStickyPopup/);
  // The drawing ends the note (a tap, a pen press): closeTypingNote calls it with no argument, so nothing takes typing next.
  assert.match(note, /setTypingNote\(noteId, handleClose\)/);
  const store = readFileSync(new URL('../solid/stores/stickyNotePopupStore.js', import.meta.url), 'utf8');
  assert.match(store, /\n  t\.close\(\);\n/);
  assert.match(note, /handleClose\(e\.target\);/, 'a press elsewhere: what was pressed decides');
  assert.doesNotMatch(note, /onClick=\{handleClose\}/, 'a click event is not taken for what was pressed');
  const dialog = readFileSync(new URL('../solid/components/Dialog.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /const outsideField = isMobile\(\) && takesKeyboard\(opener\) && !dialogRef\.contains\(opener\);\s*if \(outsideField\) opener\.blur\(\);\s*if \(!dialogRef\.contains\(document\.activeElement\)\) dialogRef\.focus\(\);/);
  // Back is not touched.
  const back = readFileSync(new URL('../input/android-back.js', import.meta.url), 'utf8');
  assert.doesNotMatch(back, /releaseKeyboard|takesKeyboard/);
});

test('after the press and the settled focus: down when nothing takes typing, kept for a field that does', async () => {
  const run = async (focused) => {
    const order = [];
    const io = {
      pressEnded: async () => { order.push('press ended'); },
      settle: async () => { order.push('settled'); },
      active: () => { order.push('focus read'); return focused; },
      hide: async () => { order.push('hide'); },
    };
    return { lowered: await lowerKeyboardIfIdle(io), order };
  };
  const drawing = await run(el('BODY'));
  assert.equal(drawing.lowered, true);
  assert.deepEqual(drawing.order, ['press ended', 'settled', 'focus read', 'hide'], 'the focus is read only after the press ended and settled');
  assert.equal((await run(el('DIV', { className: 'modal-dialog confirm-dialog' }))).lowered, true, 'a prompt with nothing to type into');
  for (const field of [el('TEXTAREA', { className: 'sticky-popup-textarea' }), el('INPUT', { type: 'text' })]) {
    const r = await run(field);
    assert.equal(r.lowered, false, 'another note or a text field keeps the keyboard');
    assert.ok(!r.order.includes('hide'), 'no lowering and raising in between');
  }
  assert.equal(await lowerKeyboardIfIdle({ pressEnded: async () => {}, settle: async () => {}, active: () => null, hide: async () => { throw new Error('no shell'); } }), false, 'a refusal ends quietly');
});

test('wired: the native call, the op it is allowed as, the note and the dialog', () => {
  const kt = readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/com/ghosttekz/ocudraw/community/DocumentPlugin.kt', import.meta.url), 'utf8');
  assert.match(kt, /fun hideKeyboard\(invoke: Invoke\)[\s\S]*?imm\.hideSoftInputFromWindow\(token, 0\)/);
  const rs = readFileSync(new URL('../../src-tauri/src/mobile_document.rs', import.meta.url), 'utf8');
  assert.match(rs, /"showKeyboard",\s*"hideKeyboard",/);
  const platform = readFileSync(new URL('../core/platform.js', import.meta.url), 'utf8');
  assert.match(platform, /export async function mobileHideKeyboard\(\) \{\s*if \(!isMobile\(\) \|\| !getTauriCore\(\)\) return false;\s*const res = await documentOp\('hideKeyboard', \{\}\);/);
  const note = readFileSync(new URL('../solid/components/StickyNotePopup.jsx', import.meta.url), 'utf8');
  assert.match(note, /closeStickyPopup\(ann\(\)\.id\);[\s\S]{0,200}if \(tablet\) void lowerKeyboardIfIdle\(\);/);
  const dialog = readFileSync(new URL('../solid/components/Dialog.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /if \(outsideField\) void lowerKeyboardIfIdle\(\);/);
});
