// Pen, touch and mouse rules (pointer-policy.js): roles, pen buttons, palm
// rejection and the touch gesture recognizer, driven with a fake clock.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pointerRole, penEraseMode, createPalmGuard, createTouchGestures,
  PALM_GRACE_MS, LONG_PRESS_MS, MULTI_TAP_MAX_MS, TAP_SLOP_PX,
  noteTypingRole, noteTypingGesture,
} from './pointer-policy.js';

test('the mouse keeps its role whatever the finger preference', () => {
  assert.equal(pointerRole({ pointerType: 'mouse' }), 'mouse');
  assert.equal(pointerRole({ pointerType: 'mouse' }, { drawWithFinger: true }), 'mouse');
  assert.equal(pointerRole({}), 'mouse');
});

test('the pen draws; a finger navigates unless Draw with finger is on', () => {
  assert.equal(pointerRole({ pointerType: 'pen' }), 'pen');
  assert.equal(pointerRole({ pointerType: 'touch' }), 'touch-navigate');
  assert.equal(pointerRole({ pointerType: 'touch' }, { drawWithFinger: false }), 'touch-navigate');
  assert.equal(pointerRole({ pointerType: 'touch' }, { drawWithFinger: true }), 'touch-draw');
  assert.equal(pointerRole({ pointerType: 'touch' }, { fingerDraw: 'always' }), 'touch-draw');
  assert.equal(pointerRole({ pointerType: 'touch' }, { fingerDraw: 'never' }, { tablet: true }), 'touch-navigate');
});

test('pen buttons: eraser end (button 5 / buttons 32) and barrel (button 2 / buttons 2)', () => {
  assert.equal(penEraseMode({ pointerType: 'pen', button: 0, buttons: 1 }), null);
  assert.equal(penEraseMode({ pointerType: 'pen', button: 5, buttons: 32 }), 'eraser');
  assert.equal(penEraseMode({ pointerType: 'pen', button: -1, buttons: 33 }), 'eraser');
  assert.equal(penEraseMode({ pointerType: 'pen', button: 0, buttons: 3 }), 'barrel');
  assert.equal(penEraseMode({ pointerType: 'pen', button: 2, buttons: 2 }), 'barrel');
  // A right mouse button is never an eraser.
  assert.equal(penEraseMode({ pointerType: 'mouse', button: 2, buttons: 2 }), null);
  assert.equal(penEraseMode({ pointerType: 'touch', button: 0, buttons: 32 }), null);
});

test('palm rejection: touch is ignored while the pen is down and shortly after', () => {
  const g = createPalmGuard();
  assert.equal(g.blocksTouch(1000), false);
  g.pen('down', 1000);
  assert.equal(g.blocksTouch(5000), true, 'pen down blocks however long');
  g.pen('up', 5000);
  assert.equal(g.blocksTouch(5000 + PALM_GRACE_MS - 1), true);
  g.pen('leave', 5000);
  assert.equal(g.blocksTouch(5000 + PALM_GRACE_MS + 1), false);
});

test('palm rejection: a hovering pen blocks touch until it leaves', () => {
  const g = createPalmGuard();
  g.pen('hover', 0);
  assert.equal(g.blocksTouch(800), true);
  g.pen('leave', 900);
  assert.equal(g.blocksTouch(900 + PALM_GRACE_MS + 1), false);
  // A pen that stops sending hover events is let go after the hold time.
  g.pen('hover', 2000);
  assert.equal(g.blocksTouch(2000 + 5000), false);
});

function rig(opts = {}) {
  const actions = [];
  const timers = [];
  const g = createTouchGestures({
    onAction: (a) => actions.push(a),
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.live = false; },
    ...opts,
  });
  const fire = () => { for (const t of timers.splice(0)) if (t.live) t.fn(); };
  const types = () => actions.map((a) => a.type);
  return { g, actions, types, fire };
}

test('one finger: a still short touch is a tap', () => {
  const { g, actions, types } = rig();
  g.down(1, 100, 100, 0);
  g.move(1, 103, 101);
  g.up(1, 103, 101, 120);
  assert.deepEqual(types(), ['tap']);
  assert.equal(actions[0].x, 103);
});

test('one finger: a quick touch that rolls 15 px is still a tap (the page follows it by those pixels)', () => {
  const { g, actions, types } = rig();
  g.down(1, 100, 100, 0);
  g.move(1, 108, 104);
  g.move(1, 112, 109);
  g.up(1, 112, 109, 130);
  assert.deepEqual(types(), ['pan-start', 'pan', 'pan', 'pan-end', 'tap']);
  assert.equal(actions.at(-1).x, 112);
  assert.ok(TAP_SLOP_PX >= 16 && TAP_SLOP_PX <= 24, 'a finger tap slop of 16-24 dp');
});

test('one finger: a slow, still tap (450 ms) is still a tap', () => {
  const { g, types } = rig();
  g.down(1, 100, 100, 0);
  g.up(1, 101, 100, 450);
  assert.deepEqual(types(), ['tap']);
});

test('one finger: a slow short drag is a pan, not a tap', () => {
  const { g, types } = rig();
  g.down(1, 100, 100, 0);
  g.move(1, 110, 100);
  g.up(1, 110, 100, 600);
  assert.ok(!types().includes('tap'));
});

test('one finger: a drag pans with incremental deltas', () => {
  const { g, actions, types } = rig();
  g.down(1, 100, 100, 0);
  g.move(1, 130, 100);
  g.move(1, 150, 120);
  g.up(1, 150, 120, 300);
  assert.deepEqual(types(), ['pan-start', 'pan', 'pan', 'pan-end']);
  assert.deepEqual([actions[1].dx, actions[1].dy], [30, 0]);
  assert.deepEqual([actions[2].dx, actions[2].dy], [20, 20]);
});

test('one finger held still opens the context menu, and no tap follows', () => {
  const { g, actions, types, fire } = rig();
  g.down(1, 50, 60, 0);
  fire();
  g.up(1, 50, 60, LONG_PRESS_MS + 100);
  assert.deepEqual(types(), ['long-press']);
  assert.deepEqual([actions[0].x, actions[0].y], [50, 60]);
});

test('a moving finger never long-presses', () => {
  const { g, types, fire } = rig();
  g.down(1, 50, 60, 0);
  g.move(1, 90, 60);
  fire();
  g.up(1, 90, 60, 700);
  assert.ok(!types().includes('long-press'));
});

test('two-finger tap undoes, three-finger tap redoes', () => {
  let r = rig();
  r.g.down(1, 100, 100, 0);
  r.g.down(2, 200, 100, 30);
  r.g.up(1, 100, 100, 120);
  r.g.up(2, 200, 100, 140);
  assert.deepEqual(r.types(), ['undo']);

  r = rig();
  r.g.down(1, 100, 100, 0);
  r.g.down(2, 200, 100, 20);
  r.g.down(3, 300, 100, 40);
  r.g.up(2, 200, 100, 150);
  r.g.up(1, 100, 100, 160);
  r.g.up(3, 300, 100, 170);
  assert.deepEqual(r.types(), ['redo']);
});

test('a slow two-finger touch is not an undo', () => {
  const { g, types } = rig();
  g.down(1, 100, 100, 0);
  g.down(2, 200, 100, 10);
  g.up(1, 100, 100, MULTI_TAP_MAX_MS + 50);
  g.up(2, 200, 100, MULTI_TAP_MAX_MS + 60);
  assert.deepEqual(types(), []);
});

test('the undo gesture can be turned off', () => {
  const { g, types } = rig({ multiTap: () => false });
  g.down(1, 100, 100, 0);
  g.down(2, 200, 100, 10);
  g.up(1, 100, 100, 100);
  g.up(2, 200, 100, 110);
  assert.deepEqual(types(), []);
});

test('pinch: two fingers spreading zoom, and never undo', () => {
  const { g, actions, types } = rig();
  g.down(1, 100, 100, 0);
  g.down(2, 200, 100, 10);
  g.move(1, 100 - TAP_SLOP_PX, 100);
  g.move(2, 250, 100);
  g.up(1, 100 - TAP_SLOP_PX, 100, 150);
  g.up(2, 250, 100, 160);
  assert.deepEqual(types(), ['pinch-start', 'pinch', 'pinch', 'pinch-end']);
  const last = actions.filter((a) => a.type === 'pinch').pop();
  assert.ok(Math.abs(last.scale - (150 + TAP_SLOP_PX) / 100) < 1e-9, `scale ${last.scale}`);
  assert.ok(!types().includes('undo'));
});

test('a second finger during a pan turns it into a pinch', () => {
  const { g, types } = rig();
  g.down(1, 100, 100, 0);
  g.move(1, 140, 100);
  g.down(2, 300, 100, 100);
  g.move(2, 340, 100);
  g.up(2, 340, 100, 200);
  g.up(1, 140, 100, 210);
  assert.deepEqual(types(), ['pan-start', 'pan', 'pan-end', 'pinch-start', 'pinch', 'pinch-end']);
});

test('a cancelled finger ends the gesture without a tap', () => {
  const { g, types } = rig();
  g.down(1, 100, 100, 0);
  g.move(1, 150, 100);
  g.cancel(1);
  assert.deepEqual(types(), ['pan-start', 'pan', 'pan-end', 'abort']);
  g.down(2, 10, 10, 500);
  g.up(2, 10, 10, 550);
  assert.deepEqual(types().slice(-1), ['tap']);
});

test('reset (the pen came down) ends a running pinch', () => {
  const { g, types } = rig();
  g.down(1, 100, 100, 0);
  g.down(2, 200, 100, 10);
  g.move(2, 260, 100);
  g.reset();
  assert.deepEqual(types(), ['pinch-start', 'pinch', 'pinch-end']);
  assert.equal(g.count, 0);
});

test('a still press that ends after the long-press time is a long press even if its timer never ran', () => {
  const { g, types } = rig();
  g.down(1, 50, 60, 0);
  g.up(1, 50, 60, LONG_PRESS_MS + 50);
  assert.deepEqual(types(), ['long-press']);
});

test('a pen whose up event was lost stops blocking touch after a while', () => {
  const g = createPalmGuard({ staleMs: 8000 });
  g.pen('down', 0);
  assert.equal(g.blocksTouch(5000), true);
  assert.equal(g.blocksTouch(9000), false);
});

test('finger draw: Auto draws on a tablet until a pen is seen; never on the desktop', async () => {
  const { fingerDraws, fingerDrawMode } = await import('./pointer-policy.js');
  assert.equal(fingerDrawMode({}), 'auto');
  assert.equal(fingerDrawMode({ drawWithFinger: true }), 'always', 'old true migrates to Always');
  assert.equal(fingerDrawMode({ drawWithFinger: false }), 'auto', 'old false migrates to Auto');
  assert.equal(fingerDrawMode({ fingerDraw: 'never', drawWithFinger: true }), 'never');
  assert.equal(fingerDrawMode({ fingerDraw: 'bogus' }), 'auto');
  assert.equal(fingerDraws({ fingerDraw: 'auto' }, { tablet: true }), true);
  assert.equal(fingerDraws({ fingerDraw: 'auto', penSeen: true }, { tablet: true }), false);
  assert.equal(fingerDraws({ fingerDraw: 'auto' }, { tablet: false }), false, 'the desktop keeps fingers panning');
  assert.equal(fingerDraws({ fingerDraw: 'always', penSeen: true }, { tablet: true }), true);
  assert.equal(fingerDraws({ fingerDraw: 'never' }, { tablet: true }), false);
});

test('Select and Hand: a finger navigates in every mode', () => {
  for (const tool of ['select', 'hand']) {
    assert.equal(pointerRole({ pointerType: 'touch' }, { fingerDraw: 'always' }, { tool, tablet: true }), 'touch-navigate');
  }
  assert.equal(pointerRole({ pointerType: 'touch' }, { fingerDraw: 'auto' }, { tool: 'line', tablet: true }), 'touch-draw');
  assert.equal(pointerRole({ pointerType: 'pen' }, { fingerDraw: 'never' }, { tool: 'hand' }), 'pen');
});

test('a two-finger tap does not undo with a palm-sized contact, or just after the pen', async () => {
  const { createTouchGestures, MULTI_TAP_AFTER_PEN_MS, PALM_CONTACT_PX, createPalmGuard } = await import('./pointer-policy.js');
  const run = (sizes, multiTap = () => true) => {
    const acts = [];
    const g = createTouchGestures({ onAction: (a) => acts.push(a.type), setTimer: () => 0, clearTimer: () => {}, multiTap });
    g.down(1, 100, 100, 0, sizes[0]); g.down(2, 200, 100, 10, sizes[1]);
    g.up(1, 100, 100, 120); g.up(2, 200, 100, 130);
    return acts;
  };
  assert.deepEqual(run([10, 10]), ['undo'], 'two fingertips: undo');
  assert.deepEqual(run([10, PALM_CONTACT_PX + 20]), [], 'a palm and a finger: nothing');
  const guard = createPalmGuard();
  guard.pen('up', 1000);
  const afterPen = (at) => guard.sincePen(at) > MULTI_TAP_AFTER_PEN_MS;
  assert.equal(afterPen(1000 + MULTI_TAP_AFTER_PEN_MS - 1), false, 'the writing hand settling after the pen');
  assert.equal(afterPen(1000 + MULTI_TAP_AFTER_PEN_MS + 1), true);
  assert.deepEqual(run([10, 10], () => afterPen(1200)), [], 'just after the pen: nothing');
});

// A note being typed on a tablet: the drawing stays live under it.
test('while a note is typed a finger navigates and a pen or mouse press ends the note', () => {
  assert.equal(noteTypingRole({ pointerType: 'touch' }), 'navigate');
  assert.equal(noteTypingRole({ pointerType: 'pen' }), 'close');
  assert.equal(noteTypingRole({ pointerType: 'mouse' }), 'close');
  assert.equal(noteTypingRole({}), 'close');
});

test('while a note is typed pan and pinch move the drawing, a tap ends the note, nothing else happens', () => {
  for (const type of ['pan-start', 'pan', 'pan-end', 'pinch-start', 'pinch', 'pinch-end']) assert.equal(noteTypingGesture(type), 'do', type);
  assert.equal(noteTypingGesture('tap'), 'close');
  for (const type of ['long-press', 'undo', 'redo']) assert.equal(noteTypingGesture(type), 'ignore', type);
});

test('a drag and a pinch with a note open reach the recognizer as pan and pinch, never as a tap', () => {
  const actions = [];
  const g = createTouchGestures({ onAction: (a) => actions.push(a.type), setTimer: () => 0, clearTimer: () => {} });
  g.down(1, 100, 100, 0);
  g.move(1, 160, 140);
  g.up(1, 160, 140, 300);
  g.down(1, 100, 100, 1000);
  g.down(2, 200, 100, 1010);
  g.move(2, 300, 100);
  g.up(2, 300, 100, 1300);
  g.up(1, 100, 100, 1310);
  assert.ok(actions.includes('pan') && actions.includes('pinch'));
  assert.ok(!actions.includes('tap'), 'neither ends the note');
  assert.ok(actions.every((type) => noteTypingGesture(type) === 'do'), JSON.stringify(actions));
});

test('the input layer asks these rules before any tool, and only on a tablet', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./pen-touch-input.js', import.meta.url), 'utf8');
  const down = src.slice(src.indexOf('function onPointerDown(e) {'), src.indexOf('function onPointerMove(e) {'));
  assert.match(down, /const noteTyped = tablet && typingNote\(\) != null && onDrawingSurface\(e\.target\);/);
  // Before the mouse leaves to the tools, and before a finger may draw or move the selection.
  assert.ok(down.indexOf("noteTypingRole(e) === 'close'") < down.indexOf("if (role === 'mouse') {"));
  assert.ok(down.indexOf('if (noteTyped) {') < down.indexOf("role === 'touch-navigate' && gestures.count === 0"));
  assert.ok(down.indexOf('if (noteTyped) {') < down.indexOf("role === 'touch-draw' && gestures.count === 0"));
  const gesture = src.slice(src.indexOf('function onGesture(a) {'), src.indexOf('const gestures = createTouchGestures'));
  assert.match(gesture, /if \(tablet && typingNote\(\) != null\) \{\s*const what = noteTypingGesture\(a\.type\);/);
  assert.ok(gesture.indexOf('noteTypingGesture(a.type)') < gesture.indexOf('switch (a.type)'));
});
