// The window listener with which a press ends a waiting hover repeat
// (tool-dispatcher.js) is passive and leaves every press as it is: a pen or
// finger press reaches the pen and touch input (js/input/pen-touch-input.js)
// with the same events, in the same order, with the same default and
// propagation as without the listener.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.document.getElementsByClassName ??= () => [];
globalThis.document.elementFromPoint ??= () => null;
globalThis.requestAnimationFrame ??= (fn) => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

// The window is a real EventTarget, and it is the drawing surface the
// presses land on. Every listener added to it is kept with the module that
// added it, wrapped so each call is logged.
const bus = new EventTarget();
bus.closest = (sel) => (sel === '#pdf-container' ? bus : null);
const added = []; // { owner, type, options, fn, wrapped }
let owner = 'other';
const log = [];
globalThis.addEventListener = (type, fn, options) => {
  const entry = { owner, type, options, fn };
  entry.wrapped = (e) => {
    const rec = { owner: entry.owner, type: e.type, pointerType: e.pointerType, pointerId: e.pointerId, preventedBefore: e.defaultPrevented };
    log.push(rec);
    try { fn(e); } catch (err) { rec.threw = String(err?.message || err); }
    rec.preventedAfter = e.defaultPrevented;
  };
  added.push(entry);
  bus.addEventListener(type, entry.wrapped, options);
};
globalThis.removeEventListener = (type, fn, options) => {
  const entry = added.find((a) => a.type === type && a.fn === fn);
  if (entry) bus.removeEventListener(type, entry.wrapped, options);
};
globalThis.dispatchEvent = (e) => bus.dispatchEvent(e);

const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
state.preferences = { ...DEFAULT_PREFERENCES };
owner = 'dispatcher';
await import('./tool-dispatcher.js');
owner = 'pen-touch';
const { installPenTouchInput } = await import('../input/pen-touch-input.js');
installPenTouchInput();
owner = 'after';
// Last on the window, capture and bubble: whether a press got past the input.
globalThis.addEventListener('pointerdown', () => {}, { capture: true });
globalThis.addEventListener('pointerdown', () => {});
globalThis.addEventListener('pointerup', () => {}, { capture: true });
owner = 'other';

const press = added.filter((a) => a.owner === 'dispatcher' && a.type === 'pointerdown');

function pointer(type, pointerType, pointerId, x, y, buttons) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(e, { pointerType, pointerId, isPrimary: true, clientX: x, clientY: y, button: 0, buttons, width: 1, height: 1, pressure: buttons ? 0.5 : 0 });
  return e;
}

/** A finger press and lift, then a pen press and lift; what each listener saw, and each event's end state. */
async function presses() {
  log.length = 0;
  const ends = [];
  for (const [kind, id] of [['touch', 11], ['pen', 12]]) {
    for (const [type, buttons] of [['pointerdown', 1], ['pointerup', 0]]) {
      const e = pointer(type, kind, id, 300, 200, buttons);
      const notCancelled = bus.dispatchEvent(e);
      ends.push({ type, kind, notCancelled, defaultPrevented: e.defaultPrevented });
    }
  }
  const seen = log.filter((r) => r.owner !== 'dispatcher');
  const ours = log.filter((r) => r.owner === 'dispatcher');
  // The pen keeps a finger out for a while after it lifts (palm guard): let
  // that pass so the next run starts as this one did.
  await new Promise((r) => setTimeout(r, 1700));
  return { seen, ours, ends };
}

test('the press listener is passive capture, added once, before the pen and touch input', () => {
  assert.equal(press.length, 1);
  assert.deepEqual(press[0].options, { capture: true, passive: true });
  const first = added.findIndex((a) => a === press[0]);
  const input = added.findIndex((a) => a.owner === 'pen-touch' && a.type === 'pointerdown');
  assert.ok(input > first, 'the dispatcher listens first, so it sees presses the input holds back');
});

test('a pen press and a finger press reach the pen and touch input unchanged by the listener', async () => {
  state.currentTool = 'measureArea';
  const withIt = await presses();
  assert.equal(withIt.ours.filter((r) => r.type === 'pointerdown').length, 2, 'the listener saw both presses');
  assert.ok(withIt.ours.every((r) => !r.preventedAfter && !r.threw));
  assert.ok(withIt.seen.some((r) => r.owner === 'pen-touch' && r.type === 'pointerdown' && r.pointerType === 'pen'));
  assert.ok(withIt.seen.some((r) => r.owner === 'pen-touch' && r.type === 'pointerdown' && r.pointerType === 'touch'));

  bus.removeEventListener('pointerdown', press[0].wrapped, press[0].options);
  const without = await presses();
  bus.addEventListener('pointerdown', press[0].wrapped, press[0].options);
  assert.equal(without.ours.length, 0);

  assert.deepEqual(withIt.seen, without.seen, 'the same calls, in the same order, with the same default state');
  assert.deepEqual(withIt.ends, without.ends);
  assert.ok(withIt.seen.every((r) => !r.threw), JSON.stringify(withIt.seen.filter((r) => r.threw)));
  console.log(`[press] ${JSON.stringify(withIt.seen.map((r) => `${r.owner} ${r.type} ${r.pointerType} ${r.preventedBefore}->${r.preventedAfter}`))}; `
    + `ends ${JSON.stringify(withIt.ends.map((x) => `${x.kind} ${x.type}: prevented ${x.defaultPrevented}`))}`);
});

test('moves add no window listeners', async () => {
  const before = added.length;
  const target = { closest: () => null, addEventListener() {}, removeEventListener() {} };
  const { handlePointerMove } = await import('./tool-dispatcher.js');
  for (let i = 0; i < 5; i++) {
    handlePointerMove({ clientX: 10 + i, clientY: 10, target, pointerType: 'mouse', buttons: 0 });
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(added.length, before);
});
