// When the workflow tool row is fitted and shown (createRowFit,
// workflow-fit.js): on a tablet the row is measured in the task that reset
// it and a new row stays hidden until then, so no frame paints its tools
// anywhere but where they settle; the desktop keeps measuring in the next
// frame. Frames and timers are fakes, so the order is exact.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createRowFit, ROW_SHOW_FALLBACK_MS } from './workflow-fit.js';

function harness({ immediate, width = 900 }) {
  const log = [];
  const frames = new Map();
  const timers = new Map();
  let next = 1;
  const row = { width, shown: true, layout: 'none' };
  const fitter = createRowFit({
    immediate,
    reset: () => { row.layout = 'labels'; log.push('reset'); },
    measure: () => { row.layout = row.width > 0 ? 'fitted' : 'labels'; log.push('measure'); return row.width > 0; },
    setShown: (on) => { row.shown = on; log.push(on ? 'show' : 'hide'); },
    requestFrame: (fn) => { const id = next++; frames.set(id, fn); return id; },
    cancelFrame: (id) => frames.delete(id),
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id; },
    clearTimer: (id) => timers.delete(id),
  });
  // A painted frame: run the frame callbacks, then record what shows.
  const paint = () => {
    const due = [...frames.values()];
    frames.clear();
    for (const fn of due) fn();
    return row.shown ? row.layout : 'hidden';
  };
  const fireTimers = () => { const due = [...timers.values()]; timers.clear(); for (const t of due) t.fn(); };
  return { fitter, row, log, frames, timers, paint, fireTimers };
}

test('tablet: a new row is measured in the same task and painted fitted in its first frame', () => {
  const h = harness({ immediate: true });
  h.fitter.mounted();
  assert.equal(h.row.shown, false, 'hidden from mount');
  h.fitter.fit();
  assert.deepEqual(h.log, ['hide', 'reset', 'measure', 'show']);
  assert.equal(h.frames.size, 0, 'no measure left for a later frame');
  assert.equal(h.timers.size, 0, 'the fallback is cancelled once fitted');
  assert.equal(h.paint(), 'fitted', 'the first painted frame shows the fitted row');
});

test('tablet: a re-fit of a shown row (resize, text size) never hides it and is fitted before the next frame', () => {
  const h = harness({ immediate: true });
  h.fitter.mounted();
  h.fitter.fit();
  h.log.length = 0;
  h.row.width = 600;
  h.fitter.fit();
  assert.deepEqual(h.log, ['reset', 'measure', 'show']);
  assert.ok(!h.log.includes('hide'));
  assert.equal(h.paint(), 'fitted');
});

test('tablet: a row with no width stays hidden, is fitted once it has one, and shows after the fallback at the latest', () => {
  const h = harness({ immediate: true, width: 0 });
  h.fitter.mounted();
  h.fitter.fit();
  assert.equal(h.paint(), 'hidden', 'nothing unfitted is painted');
  const [fallback] = [...h.timers.values()];
  assert.equal(fallback.ms, ROW_SHOW_FALLBACK_MS);
  assert.ok(ROW_SHOW_FALLBACK_MS > 0 && ROW_SHOW_FALLBACK_MS <= 500, 'bounded');
  // It gets a width (the resize observer fits again): shown, fitted.
  h.row.width = 900;
  h.fitter.fit();
  assert.equal(h.paint(), 'fitted');
  assert.equal(h.timers.size, 0);

  // A row that never gets a width is shown when the fallback fires.
  const never = harness({ immediate: true, width: 0 });
  never.fitter.mounted();
  never.fitter.fit();
  assert.equal(never.paint(), 'hidden');
  never.fireTimers();
  assert.equal(never.row.shown, true);
});

test('tablet: dispose cancels the fallback', () => {
  const h = harness({ immediate: true, width: 0 });
  h.fitter.mounted();
  h.fitter.dispose();
  assert.equal(h.timers.size, 0);
});

test('desktop: as before, reset now and measure in the next frame; the row is never hidden', () => {
  const h = harness({ immediate: false });
  h.fitter.mounted();
  h.fitter.fit();
  assert.deepEqual(h.log, ['reset']);
  assert.equal(h.frames.size, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.paint(), 'fitted');
  assert.deepEqual(h.log, ['reset', 'measure']);
  // A second fit before the frame replaces the first.
  h.fitter.fit();
  h.fitter.fit();
  assert.equal(h.frames.size, 1);
  h.fitter.dispose();
  assert.equal(h.frames.size, 0);
  assert.equal(h.row.shown, true);
});
