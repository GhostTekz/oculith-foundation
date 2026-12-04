// Keep the screen on (keep-awake.js): the rule, and the controller with a
// fake window, document, clock and plugin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldKeepAwake, keepAwakeMinutes, startKeepAwake } from './keep-awake.js';

const base = { enabled: true, hasDocument: true, visible: true, lastActivity: 0, now: 60_000, idleMinutes: 10 };

test('awake only with the preference on, a drawing open, the app in front and recent activity', () => {
  assert.equal(shouldKeepAwake(base), true);
  assert.equal(shouldKeepAwake({ ...base, enabled: false }), false);
  assert.equal(shouldKeepAwake({ ...base, hasDocument: false }), false);
  assert.equal(shouldKeepAwake({ ...base, visible: false }), false);
  assert.equal(shouldKeepAwake({ ...base, now: 10 * 60_000 }), false, 'idle for the whole limit');
  assert.equal(shouldKeepAwake({ ...base, now: 10 * 60_000 - 1 }), true);
  assert.equal(shouldKeepAwake({ ...base, now: 99 * 60_000, idleMinutes: 0 }), true, '0 = no idle limit');
});

test('the idle limit preference is clamped, with 10 minutes as the default', () => {
  assert.equal(keepAwakeMinutes({}), 10);
  assert.equal(keepAwakeMinutes({ keepScreenAwakeMinutes: -3 }), 10);
  assert.equal(keepAwakeMinutes({ keepScreenAwakeMinutes: 0 }), 0);
  assert.equal(keepAwakeMinutes({ keepScreenAwakeMinutes: 1000 }), 240);
});

function fakeTarget() {
  const handlers = new Map();
  return {
    visibilityState: 'visible',
    addEventListener: (t, h) => { if (!handlers.has(t)) handlers.set(t, new Set()); handlers.get(t).add(h); },
    removeEventListener: (t, h) => handlers.get(t)?.delete(h),
    fire: (t) => [...(handlers.get(t) || [])].forEach((h) => h()),
    count: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
  };
}

test('the controller turns the flag on, lets it go when idle, and wakes on a touch', () => {
  const win = fakeTarget();
  const doc = fakeTarget();
  let t = 0;
  const calls = [];
  const prefs = { keepScreenAwake: true, keepScreenAwakeMinutes: 1 };
  let open = true;
  const stop = startKeepAwake({ win, doc, now: () => t, getPrefs: () => prefs, hasDocument: () => open, setAwake: (on) => calls.push(on) });
  assert.deepEqual(calls, [true]);
  t = 61_000; win.fire('ocudraw:keep-awake-changed');
  assert.deepEqual(calls, [true, false], 'idle past the limit');
  win.fire('pointerdown');
  assert.deepEqual(calls, [true, false, true], 'a touch wakes it at once');
  doc.visibilityState = 'hidden'; doc.fire('visibilitychange');
  assert.deepEqual(calls.at(-1), false, 'in the background');
  doc.visibilityState = 'visible'; open = false; doc.fire('visibilitychange');
  assert.equal(calls.at(-1), false, 'no drawing open');
  stop();
  assert.equal(win.count() + doc.count(), 0, 'every listener removed');
  assert.equal(calls.at(-1), false);
});

test('repeated activity does not call the plugin again while nothing changes', () => {
  const win = fakeTarget();
  const doc = fakeTarget();
  let t = 0;
  const calls = [];
  const stop = startKeepAwake({ win, doc, now: () => t, getPrefs: () => ({}), hasDocument: () => true, setAwake: (on) => calls.push(on) });
  for (let i = 0; i < 50; i++) { t += 100; win.fire('pointerdown'); }
  assert.deepEqual(calls, [true]);
  stop();
});
