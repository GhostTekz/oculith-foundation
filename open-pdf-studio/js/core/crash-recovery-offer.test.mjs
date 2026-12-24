// The question after a start that kept unsaved markups (crash-recovery-runtime.js
// offerCrashRecovery): only the Discard button gives them up. A question closed
// without a button (a tap beside it or Back on a tablet, Escape on the desktop)
// keeps them for the next start.
//
// The dialog is a stand-in for the dialog plugin as it behaves on Android: its
// page side turns `ask` and `message` into one message box with buttons (as the
// plugin's guest code does), and the box answers a button with that button's
// label and a close without a button with its cancel button's label, "Cancel"
// when it has none (as the plugin's DialogPlugin.kt does in its cancel listener).

import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('./app-test-hooks.mjs');
installeerBrowserStubs();

const PATH = '/drawings/set.pdf';
const kept = JSON.stringify({
  version: 1,
  savedAt: 1,
  documents: [{ filePath: PATH, numPages: 2, currentPage: 1, pages: [1], annotations: [{ id: 'a', type: 'box', page: 1, x: 1, y: 2, width: 3, height: 4 }] }],
});

/** The fake app: native commands answered here, the message box answered by `next`. */
function fakeApp(next) {
  const calls = [];
  const saved = [];
  const boxes = [];
  const box = (message, buttons) => {
    // The plugin's labels for the box (its mobile payload): positive, neutral, negative.
    const labels = typeof buttons === 'object' && buttons
      ? ('ok' in buttons ? { ok: buttons.ok, no: null, cancel: buttons.cancel ?? null } : { ok: buttons.yes, no: buttons.no, cancel: buttons.cancel })
      : { ok: 'Ok', no: null, cancel: null };
    boxes.push({ message, labels });
    if (next.close) return labels.cancel ?? 'Cancel';
    if (next.fail) throw new Error('App is finishing');
    return next.press;
  };
  globalThis.window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        calls.push(cmd);
        if (cmd === 'crash_recovery_load') return next.file ?? kept;
        if (cmd === 'crash_recovery_save') saved.push(JSON.parse(args.data));
        if (cmd === 'file_exists') return next.exists ?? true;
        return null;
      },
    },
    dialog: {
      message: async (message, options) => box(message, options?.buttons),
      ask: async (message, options) => {
        const ok = options?.okLabel ?? 'Yes';
        return (await box(message, { ok, cancel: options?.cancelLabel ?? 'No' })) === ok;
      },
    },
  };
  const opened = [];
  return { calls, boxes, saved, opened, openFiles: async (paths) => { opened.push(...paths); } };
}

const { endCrashRecovery, offerCrashRecovery, recoveryChoice, startCrashRecoveryAutosave } = await import('./crash-recovery-runtime.js');

test('a recovery question closed without a button keeps the markups for the next start', async () => {
  const app = fakeApp({ close: true });
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  assert.equal(app.boxes.length, 1, 'the question was asked');
  assert.ok(!app.calls.includes('crash_recovery_clear'), 'the recovery file is not removed');
  assert.deepEqual(app.opened, [], 'nothing is restored');
  assert.equal(offer.kept, true, 'the file stays as it is until something new is written');
  assert.deepEqual(offer.carried.map((e) => e.filePath), [PATH], 'later writes of the file keep the drawing');
});

test('the question has Restore, Discard and Keep for later; closing it is Keep for later', async () => {
  const app = fakeApp({ close: true });
  await offerCrashRecovery({ openFiles: app.openFiles });
  assert.deepEqual(app.boxes[0].labels, { ok: 'Restore', no: 'Discard', cancel: 'Keep for later' });
});

test('Keep for later keeps the markups', async () => {
  const app = fakeApp({ press: 'Keep for later' });
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  assert.ok(!app.calls.includes('crash_recovery_clear'));
  assert.equal(offer.kept, true);
  assert.deepEqual(offer.carried.map((e) => e.filePath), [PATH]);
});

test('a question that could not be shown keeps the markups', async () => {
  const app = fakeApp({ fail: true });
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  assert.ok(!app.calls.includes('crash_recovery_clear'));
  assert.equal(offer.kept, true);
});

test('Discard gives the markups up: the recovery file is removed', async () => {
  const app = fakeApp({ press: 'Discard' });
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  assert.equal(app.calls.filter((c) => c === 'crash_recovery_clear').length, 1);
  assert.deepEqual(app.opened, []);
  assert.ok(!offer.kept);
});

test('the answers: the Restore and Discard buttons (or a box\'s standard Yes and No for them), anything else is later', () => {
  const labels = { restore: 'Restore', discard: 'Discard' };
  assert.equal(recoveryChoice('Restore', labels), 'restore');
  assert.equal(recoveryChoice('Yes', labels), 'restore');
  assert.equal(recoveryChoice('Discard', labels), 'discard');
  assert.equal(recoveryChoice('No', labels), 'discard');
  for (const other of ['Keep for later', 'Cancel', '', undefined, null]) assert.equal(recoveryChoice(other, labels), 'later');
});

test('markups kept for later survive a normal close of the app', async () => {
  const app = fakeApp({ press: 'Keep for later' });
  // Closed while the question still stood: the file stays as it is.
  await endCrashRecovery();
  assert.ok(!app.calls.includes('crash_recovery_clear') && app.saved.length === 0);
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  const targets = [window, document].map((t) => [t, t.addEventListener, t.removeEventListener]);
  for (const [target] of targets) { target.addEventListener = () => {}; target.removeEventListener = () => {}; }
  try {
    startCrashRecoveryAutosave({ keepExisting: true, carried: offer.carried })();
    await endCrashRecovery();
    assert.ok(!app.calls.includes('crash_recovery_clear'), 'the recovery file is not removed');
    assert.deepEqual(app.saved.at(-1).documents.map((e) => e.annotations.length), [1]);
    startCrashRecoveryAutosave({ carried: [] })();
    await endCrashRecovery();
    assert.equal(app.calls.at(-1), 'crash_recovery_clear', 'nothing kept: the file goes');
  } finally {
    for (const [target, add, remove] of targets) Object.assign(target, { addEventListener: add, removeEventListener: remove });
  }
});

test('a drawing that could not be opened again keeps its unsaved markups, and the user is told', async () => {
  const app = fakeApp({ press: 'Restore' });
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  assert.deepEqual(app.opened, [PATH]);
  assert.equal(offer.restored, 0);
  assert.equal(offer.kept, true);
  assert.deepEqual(offer.carried.map((e) => e.filePath), [PATH]);
  assert.equal(app.boxes.length, 2);
  assert.match(app.boxes[1].message, /set\.pdf/);
  assert.ok(!app.calls.includes('crash_recovery_clear'));
});

test('a drawing on a drive that is not connected keeps its markups, for a month', async () => {
  const app = fakeApp({ exists: false });
  const offer = await offerCrashRecovery({ openFiles: app.openFiles });
  assert.equal(app.boxes.length, 0, 'nothing to restore yet');
  assert.equal(offer.kept, true);
  assert.equal(offer.carried[0].annotations.length, 1);
  assert.ok(!app.calls.includes('crash_recovery_clear'));
  // Next start, still missing: the count goes on from the first time.
  const aged = (days) => JSON.stringify({ version: 1, savedAt: 1,
    documents: [{ ...offer.carried[0], missingSince: Date.now() - days * 24 * 3600 * 1000 }] });
  const again = await offerCrashRecovery({ openFiles: fakeApp({ exists: false, file: aged(29) }).openFiles });
  assert.equal(again.carried.length, 1);
  const late = fakeApp({ exists: false, file: aged(31) });
  assert.ok(!(await offerCrashRecovery({ openFiles: late.openFiles })).kept);
  assert.ok(late.calls.includes('crash_recovery_clear'));
  // Connected again: it is offered.
  const back = fakeApp({ press: 'Keep for later', file: aged(5) });
  const offered = await offerCrashRecovery({ openFiles: back.openFiles });
  assert.equal(offered.offered, 1);
  assert.equal(offered.carried[0].missingSince, undefined);
});

test('periodic recovery gives drawing a short head start, keeps its deadline and retries failed writes', async (t) => {
  const { state } = await import('./state.js');
  const { startCrashRecoveryAutosave, AUTOSAVE_INTERVAL_MS } = await import('./crash-recovery-runtime.js');
  const { recoverySnapshot } = await import('./crash-recovery.js');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const events = new Map();
  const previousApp = window.__TAURI__;
  const previousDocuments = state.documents;
  t.after(() => { window.__TAURI__ = previousApp; state.documents = previousDocuments; });
  for (const target of [window, document]) {
    const { addEventListener, removeEventListener } = target;
    t.after(() => Object.assign(target, { addEventListener, removeEventListener }));
    target.addEventListener = (name, fn) => events.set(name, fn);
    target.removeEventListener = name => events.delete(name);
  }
  const writes = [];
  let fail = false;
  window.__TAURI__ = { core: { invoke: async (command, args) => {
    if (command === 'crash_recovery_save') {
      writes.push(JSON.parse(args.data));
      if (fail) throw new Error('disk unavailable');
    }
  } } };
  state.documents = [{ filePath: PATH, modified: true, currentPage: 1, pdfDoc: { numPages: 2 },
    pageScales: { 1: { unit: 'ft', pixelsPerUnit: 10 } }, _annotationPagesReady: new Set([1]),
    annotations: [{ id: 'a', page: 1, type: 'polyline', points: [{ x: 1.25, y: 3.5 }, { x: 4, y: 7 }] }] }];
  const step = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  const stop = startCrashRecoveryAutosave();
  try {
    state.isDrawing = true;
    await step(AUTOSAVE_INTERVAL_MS - 400);
    assert.equal(writes.length, 0);
    state.documents[0].annotations[0].points[1].y = 9;
    await step(400);
    assert.equal(writes.length, 1, 'an ongoing gesture cannot starve recovery');
    assert.deepEqual(writes[0], recoverySnapshot(state.documents, writes[0].savedAt));
    state.documents[0].annotations[0].points[1].y = 10;
    assert.equal(writes[0].documents[0].annotations[0].points[1].y, 9);
    await step(AUTOSAVE_INTERVAL_MS - 800);
    events.get('pagehide')();
    assert.equal(writes.length, 2, 'leaving flushes even during a drag');
    await step(400);
    assert.equal(writes.length, 2, 'no stale delayed write');
    state.isDrawing = false;
    state.documents[0].annotations.push({ id: 'b', page: 1, type: 'box' });
    fail = true;
    await step(AUTOSAVE_INTERVAL_MS - 800);
    assert.equal(writes.length, 3);
    fail = false;
    await step(AUTOSAVE_INTERVAL_MS - 400);
    assert.equal(writes.length, 4, 'same edit retried at the next check');
    state.isRubberBanding = true;
    state.documents[0].annotations.push({ id: 'c', page: 1, type: 'box' });
    await step(AUTOSAVE_INTERVAL_MS - 400);
    assert.equal(writes.length, 4);
  } finally {
    stop();
    state.isDrawing = state.isRubberBanding = false;
  }
  await step(AUTOSAVE_INTERVAL_MS);
  assert.equal(writes.length, 4, 'stop cancels the delayed check');
  assert.equal(events.size, 0);
});
