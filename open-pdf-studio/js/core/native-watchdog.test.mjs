// An overdue native answer gets a wake call; every call is timed
// (native-watchdog.js).

import assert from 'node:assert/strict';
import test from 'node:test';

import { createNativeWatchdog, FIRST_CHECK_MS, MAX_GAP_MS } from './native-watchdog.js';

// A clock and timers the test moves by hand.
function rig(extra = {}) {
  let t = 0;
  let nextId = 1;
  const timers = new Map();
  const pokes = [];
  const reports = [];
  const dog = createNativeWatchdog({
    poke: (note) => { pokes.push({ at: t, note }); },
    now: () => t,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    visible: () => rig.visible,
    report: (e) => reports.push(e),
    ...extra,
  });
  rig.visible = true;
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = due[1].at;
      due[1].fn();
    }
    t = end;
  };
  return { dog, pokes, reports, timers, advance, at: () => t };
}

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('an answer on time: no wake call, the call is timed, its timer is cleared', async () => {
  const r = rig();
  const d = deferred();
  const p = r.dog.watch('writeBegin', () => d.promise);
  r.advance(40);
  d.resolve({ token: 't' });
  assert.deepEqual(await p, { token: 't' });
  r.advance(60_000);
  assert.equal(r.pokes.length, 0);
  assert.equal(r.timers.size, 0);
  assert.deepEqual(r.dog.recent(), [{ name: 'writeBegin', id: 1, ms: 40, pokes: 0, ok: true }]);
  assert.deepEqual(r.dog.totals(), { calls: 1, overdue: 0, pokes: 0, slowestMs: 40 });
});

test('an overdue answer gets a wake call after about a second', async () => {
  const r = rig();
  const d = deferred();
  const p = r.dog.watch('writeBegin', () => d.promise);
  r.advance(FIRST_CHECK_MS - 1);
  assert.equal(r.pokes.length, 0);
  r.advance(1);
  assert.equal(r.pokes.length, 1);
  assert.equal(r.pokes[0].at, FIRST_CHECK_MS);
  assert.match(r.pokes[0].note, /writeBegin #1: no answer after 1000 ms, wake call 1/);
  assert.deepEqual(r.reports[0], { kind: 'overdue', name: 'writeBegin', id: 1, ms: 1000, pokes: 1 });
  // The wake call let the answer through.
  r.advance(20);
  d.resolve('ok');
  assert.equal(await p, 'ok');
  assert.deepEqual(r.reports[1], { kind: 'late', name: 'writeBegin', id: 1, ms: 1020, pokes: 1 });
  // The late answer's timing goes to the native log too.
  assert.match(r.pokes[1].note, /writeBegin #1: answer reached the page after 1020 ms, 1 wake call\(s\)/);
  r.advance(60_000);
  assert.equal(r.pokes.length, 2, 'nothing more once the answer is in');
  assert.equal(r.dog.totals().overdue, 1);
});

test('the wake calls go on at doubling gaps, capped, while the answer is out', async () => {
  const r = rig();
  const d = deferred();
  const p = r.dog.watch('appendCommit', () => d.promise);
  r.advance(40_000);
  const at = r.pokes.map((x) => x.at);
  assert.deepEqual(at.slice(0, 5), [1000, 3000, 7000, 15000, 23000]);
  assert.ok(at.every((v, i) => i === 0 || v - at[i - 1] <= MAX_GAP_MS));
  d.resolve(1);
  await p;
});

test('a refusal comes through as it is, timed, and ends the watch', async () => {
  const r = rig();
  const d = deferred();
  const p = r.dog.watch('writeCommit', () => d.promise);
  r.advance(1500);
  d.reject(new Error('this document is read-only here'));
  await assert.rejects(p, /read-only/);
  assert.equal(r.timers.size, 0);
  assert.equal(r.dog.recent()[0].ok, false);
  assert.match(r.pokes.at(-1).note, /writeCommit #1: refusal reached the page after 1500 ms/);
});

test('a call that throws at once is a refusal, not a crash', async () => {
  const r = rig();
  await assert.rejects(r.dog.watch('writeBegin', () => { throw new Error('no shell'); }), /no shell/);
  assert.equal(r.timers.size, 0);
});

test('a picker is not poked while the page is behind it, and is once the page is back', async () => {
  const r = rig();
  const d = deferred();
  rig.visible = false;
  const p = r.dog.watch('pick', () => d.promise, { whileHidden: false });
  r.advance(30_000);
  assert.equal(r.pokes.length, 0, 'the user is still choosing');
  rig.visible = true;
  r.advance(FIRST_CHECK_MS);
  assert.equal(r.pokes.length, 1, 'in front again and still no answer: woken');
  d.resolve({ document: null });
  await p;
});

test('calls are told apart by their numbers; only the last ones are kept', async () => {
  const r = rig();
  for (let i = 0; i < 205; i++) await r.dog.watch('writeChunk', async () => i);
  const recent = r.dog.recent();
  assert.equal(recent.length, 200);
  assert.equal(recent[0].id, 6);
  assert.equal(recent.at(-1).id, 205);
  assert.equal(r.dog.totals().calls, 205);
});

test('a poke that fails does not disturb the call it is for', async () => {
  const r = rig({ poke: () => { throw new Error('bridge gone'); } });
  const d = deferred();
  const p = r.dog.watch('readBegin', () => d.promise);
  r.advance(5000);
  d.resolve('late');
  assert.equal(await p, 'late');
});
