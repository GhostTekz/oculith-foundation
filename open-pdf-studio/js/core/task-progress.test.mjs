// The progress card's timing rules (task-progress.js), on a clock of the
// test's own: a short task never shows, a shown card stays its minimum, the
// bars and caption follow the steps, and the time left waits until steady.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ESTIMATE_EVERY_MS, LONG_MS, MIN_SHOWN_MS, NOTICE_MS, SHOW_AFTER_MS, _resetTasks, _setTaskClock, anchorPanel, captionOf, clockText,
  estimateOf, isLong, leftText, overallShare, percentOf, placeOf, shownEstimate, shownTasks, startTask, stepLineOf, stepShare, timeLineOf, withTask,
} from './task-progress.js';

function fakeClock() {
  let now = 1_000_000;
  const timers = new Map();
  let next = 1;
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}

function setup() {
  const clock = fakeClock();
  _setTaskClock(clock);
  _resetTasks();
  return clock;
}

test('a task that ends before the delay never shows', () => {
  const clock = setup();
  const task = startTask({ title: 'Quick' });
  clock.advance(SHOW_AFTER_MS - 1);
  assert.equal(shownTasks().length, 0);
  task.done();
  clock.advance(5000);
  assert.equal(shownTasks().length, 0);
});

test('a longer task shows after the delay and its card stays at least the minimum', () => {
  const clock = setup();
  const task = startTask({ title: 'Slow' });
  clock.advance(SHOW_AFTER_MS);
  assert.equal(shownTasks().length, 1);
  assert.equal(shownTasks()[0].title, 'Slow');
  clock.advance(50);
  task.done();
  assert.equal(shownTasks().length, 1, 'still shown right after it ends');
  assert.equal(shownTasks()[0].ended, 'done');
  clock.advance(MIN_SHOWN_MS - 51);
  assert.equal(shownTasks().length, 1);
  clock.advance(1);
  assert.equal(shownTasks().length, 0);
});

test('a finished foreground load releases the drawing during the minimum display interval', () => {
  const clock = setup();
  const task = startTask({ title: 'Read drawing', place: 'center' });
  clock.advance(SHOW_AFTER_MS + 1);
  assert.equal(placeOf(shownTasks()[0]), 'center');
  task.done();
  assert.equal(placeOf(shownTasks()[0]), 'canvas');
  clock.advance(MIN_SHOWN_MS - 2);
  assert.equal(shownTasks().length, 1);
  clock.advance(1);
  assert.equal(shownTasks().length, 0);
});

test('a card shown longer than the minimum goes as the task ends', () => {
  const clock = setup();
  const task = startTask({ title: 'Long' });
  clock.advance(SHOW_AFTER_MS + MIN_SHOWN_MS + 10);
  task.fail(new Error('Disk full'));
  assert.equal(shownTasks().length, 0);
});

test('steps and the sheets inside a step make the bars and the caption', () => {
  const clock = setup();
  const task = startTask({ title: 'Exporting', steps: 4, unit: 'Sheet' });
  clock.advance(SHOW_AFTER_MS);
  task.step('Tray', 1, 4);
  let t = shownTasks()[0];
  assert.equal(overallShare(t), 0.25);
  assert.equal(stepShare(t), null, 'no total in the step yet: its bar is indeterminate');
  assert.equal(stepLineOf(t), 'Step 2 of 4');
  task.detail('Reading', 2, 38);
  t = shownTasks()[0];
  assert.equal(captionOf(t), 'Sheet 3 of 38 · Tray');
  assert.equal(stepShare(t), 2 / 38);
  assert.equal(overallShare(t), (1 + 2 / 38) / 4);
  assert.equal(t.detail, 'Reading');
  task.step('Ground', 2, 4);
  t = shownTasks()[0];
  assert.equal(captionOf(t), 'Ground', 'a new step starts with no sheet count');
  task.done();
  assert.equal(overallShare(shownTasks()[0]), 1, 'a finished task fills its bar');
});

test('work with no total at all keeps an indeterminate bar', () => {
  const clock = setup();
  startTask({ title: 'Starting the helper' });
  clock.advance(SHOW_AFTER_MS);
  const t = shownTasks()[0];
  assert.equal(overallShare(t), null);
  assert.equal(captionOf(t), '');
  assert.equal(stepLineOf(t), '');
});

test('the time left hides until the work is long enough and steady', () => {
  const clock = setup();
  const task = startTask({ title: 'Count', unit: 'Sheet' });
  clock.advance(SHOW_AFTER_MS);
  // Steady: one sheet a second.
  for (let i = 1; i <= 2; i++) { clock.advance(1000 - (i === 1 ? SHOW_AFTER_MS : 0)); task.detail('', i, 20); }
  assert.equal(estimateOf(shownTasks()[0]), null, 'under the minimum time and share');
  for (let i = 3; i <= 6; i++) { clock.advance(1000); task.detail('', i, 20); }
  const left = estimateOf(shownTasks()[0]);
  assert.ok(left != null && Math.abs(left - 14_000) < 1500, `about 14 s left, got ${left}`);
  assert.match(timeLineOf(shownTasks()[0]), /^0:06 elapsed · About 15 s left$/);
  // A sheet that takes much longer: the forecast is unsteady, so it hides.
  clock.advance(12_000);
  task.detail('', 7, 20);
  assert.equal(estimateOf(shownTasks()[0]), null);
  task.done();
});

test('Cancel calls the task\'s own stop once, aborts its signal, and leaves ending to the work', () => {
  const clock = setup();
  let stops = 0;
  const task = startTask({ title: 'Stop me', onCancel: () => { stops += 1; } });
  clock.advance(SHOW_AFTER_MS);
  shownTasks()[0].cancel();
  shownTasks()[0].cancel();
  assert.equal(stops, 1);
  assert.equal(task.signal.aborted, true);
  assert.equal(task.cancelled, true);
  assert.equal(shownTasks()[0].cancelling, true);
  assert.equal(shownTasks().length, 1, 'shown until the work ends');
  task.done();
  clock.advance(MIN_SHOWN_MS);
  assert.equal(shownTasks().length, 0);
});

test('a task that cannot be cancelled ignores Cancel', () => {
  const clock = setup();
  startTask({ title: 'Fixed' });
  clock.advance(SHOW_AFTER_MS);
  shownTasks()[0].cancel();
  assert.equal(shownTasks()[0].cancelling, false);
});

test('a panel task sits in its panel only while the panel is on screen', () => {
  const clock = setup();
  startTask({ title: 'In a panel', place: 'panel', panel: 'p1' });
  clock.advance(SHOW_AFTER_MS);
  assert.equal(placeOf(shownTasks()[0]), 'canvas');
  const gone = anchorPanel('p1');
  assert.equal(placeOf(shownTasks()[0]), 'panel');
  gone();
  gone();
  assert.equal(placeOf(shownTasks()[0]), 'canvas');
  assert.equal(placeOf({ place: 'center' }), 'center');
});

test('withTask ends the task as the work ends', async () => {
  setup();
  assert.equal(await withTask({ title: 'Fine' }, async (task) => { task.detail('x', 1, 2); return 7; }), 7);
  await assert.rejects(withTask({ title: 'Bad' }, async () => { throw new Error('broke'); }), /broke/);
});

test('the delay and the minimum are the researched ones', () => {
  assert.equal(SHOW_AFTER_MS, 500);
  assert.equal(MIN_SHOWN_MS, 300);
});

test('the bars never move back, and read 100% only when done', () => {
  const clock = setup();
  const task = startTask({ title: 'Back', unit: 'Sheet', steps: 2 });
  clock.advance(SHOW_AFTER_MS);
  task.step('A', 0, 2);
  task.detail('', 30, 40);
  assert.equal(overallShare(shownTasks()[0]), 30 / 80);
  task.detail('', 10, 40); // a tool that counts again from the start
  assert.equal(overallShare(shownTasks()[0]), 30 / 80, 'overall holds');
  assert.equal(stepShare(shownTasks()[0]), 30 / 40, 'the step bar holds within its step');
  task.step('B', 1, 2);
  assert.equal(stepShare(shownTasks()[0]), null, 'a new step starts its own bar');
  assert.equal(overallShare(shownTasks()[0]), 0.5);
  task.detail('', 399, 400);
  assert.equal(percentOf(overallShare(shownTasks()[0])), 99);
  task.detail('', 400, 400);
  assert.equal(percentOf(overallShare(shownTasks()[0]), shownTasks()[0].ended), 99, 'not 100 before the work ends');
  task.done();
  assert.equal(percentOf(overallShare(shownTasks()[0]), shownTasks()[0].ended), 100);
});

test('the time left is renewed at most every 5 s and counts down between', () => {
  const clock = setup();
  const task = startTask({ title: 'Count', unit: 'Sheet' });
  for (let i = 1; i <= 6; i++) { clock.advance(1000); task.detail('', i, 20); }
  const first = shownEstimate(shownTasks()[0]);
  assert.ok(first != null);
  // A little faster: the forecast would change, but it is held, counting down.
  clock.advance(800); task.detail('', 7, 20);
  clock.advance(800); task.detail('', 8, 20);
  const fresh = estimateOf(shownTasks()[0]);
  const held = shownEstimate(shownTasks()[0]);
  assert.equal(Math.round(held), Math.round(first - 1600), 'counts down from the held forecast');
  assert.notEqual(Math.round(fresh), Math.round(held), 'the newer forecast differs');
  clock.advance(ESTIMATE_EVERY_MS - 1600);
  task.detail('', 9, 20);
  assert.ok(estimateOf(shownTasks()[0]) != null);
  assert.equal(Math.round(shownEstimate(shownTasks()[0])), Math.round(estimateOf(shownTasks()[0])), 'renewed after 5 s');
  task.done();
});

test('a long task can go to the background and says how it ended', () => {
  const clock = setup();
  const task = startTask({ title: 'Big', place: 'center', cancellable: true, cancelLabel: 'Stop' });
  clock.advance(SHOW_AFTER_MS);
  assert.equal(placeOf(shownTasks()[0]), 'center');
  clock.advance(LONG_MS);
  assert.equal(isLong(shownTasks()[0]), true);
  shownTasks()[0].background();
  assert.equal(placeOf(shownTasks()[0]), 'canvas', 'the app is usable again');
  shownTasks()[0].cancel();
  task.done();
  assert.equal(shownTasks()[0].ended, 'stopped', 'stopped by the user: it says so');
  assert.match(timeLineOf(shownTasks()[0]), /^Stopped after 2:00$/);
  clock.advance(NOTICE_MS - 1);
  assert.equal(shownTasks().length, 1, 'stays to be seen');
  shownTasks()[0].close();
  assert.equal(shownTasks().length, 0);
});

test('the notice for long foreground work leaves the centre usable as soon as it ends', () => {
  for (const outcome of ['done', 'failed', 'stopped']) {
    const clock = setup();
    const task = startTask({ title: 'Read pages', place: 'center', cancellable: true });
    clock.advance(LONG_MS);
    assert.equal(placeOf(shownTasks()[0]), 'center');
    if (outcome === 'stopped') shownTasks()[0].cancel();
    if (outcome === 'failed') task.fail(new Error('Read failed'));
    else task.done();
    const [notice] = shownTasks();
    assert.equal(placeOf(notice), 'canvas');
    assert.equal(notice.ended, outcome);
    if (outcome === 'failed') assert.equal(notice.error, 'Read failed');
    clock.advance(NOTICE_MS - 1);
    assert.equal(shownTasks().length, 1);
    clock.advance(1);
    assert.equal(shownTasks().length, 0);
  }
});

test('a task joining one under way shows no card of its own', () => {
  const clock = setup();
  const outer = startTask({ title: 'Export' });
  const inner = startTask({ title: 'Read every sheet', join: true });
  inner.detail('x', 1, 4);
  clock.advance(SHOW_AFTER_MS);
  assert.deepEqual(shownTasks().map((t) => t.title), ['Export']);
  inner.done();
  outer.done();
  clock.advance(MIN_SHOWN_MS);
  const alone = startTask({ title: 'Read every sheet', join: true });
  clock.advance(SHOW_AFTER_MS);
  assert.deepEqual(shownTasks().map((t) => t.title), ['Read every sheet'], 'alone, it shows');
  alone.done();
});

test('times read the way people say them', () => {
  assert.equal(clockText(7_400), '0:07');
  assert.equal(clockText(760_000), '12:40');
  assert.equal(clockText(3_723_000), '1:02:03');
  assert.equal(leftText(4000), 'A few seconds left');
  assert.equal(leftText(42_000), 'About 40 s left');
  assert.equal(leftText(170_000), 'About 3 min left');
  assert.equal(leftText(3_900_000), 'About 1 h 5 min left');
});
