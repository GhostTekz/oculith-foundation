// Progress of long work, shown one way everywhere: a task reports what it is
// doing (`startTask`), and the progress card (TaskProgress.jsx) shows it.
//
// The rules the card follows (the reasons are in the pull request that
// added it: response-time limits, progress-bar studies, the WAI-ARIA range
// properties):
//   - Nothing shows for the first SHOW_AFTER_MS: a task that ends sooner
//     never flashes a card.
//   - Once shown, a card stays at least MIN_SHOWN_MS, so it never flickers.
//   - Bars are determinate whenever a total is known; the overall bar joins
//     the step reached and the step's own share, so each step weighs the
//     same and each item (sheet) within it the same. A bar never moves
//     back, and it does not read 100% before the work is done.
//   - The time left shows only once it is steady (estimateOf), and its
//     forecast changes at most every ESTIMATE_EVERY_MS (it counts down in
//     between).
//   - Work the user waits on that passes LONG_MS can go on in the
//     background (the card moves to the corner), and a task that long stays
//     on screen for NOTICE_MS when it ends, saying how it ended.
//   - The button reads Stop when what was done is kept, Cancel when nothing
//     is (the caller says which: cancelLabel).
//
// Where the card goes: `place: 'center'` for work the user must wait on (a
// centred card over the app), `place: 'panel'` with `panel: <panel id>` for
// work a panel started (at the foot of that panel while it is shown), and
// otherwise in the corner of the drawing area, which stays usable.

import { createSignal } from 'solid-js';

/** A task that ends within this long never shows. */
export const SHOW_AFTER_MS = 500;
/** A card once shown stays at least this long. */
export const MIN_SHOWN_MS = 300;
/** The time left shows only after this much work and this share of it. */
export const ESTIMATE_AFTER_MS = 3000;
export const ESTIMATE_AFTER_SHARE = 0.1;
/** ...and while the last forecasts of the finish agree within this share. */
export const ESTIMATE_SPREAD = 0.25;
/** The forecast of the time left changes at most this often. */
export const ESTIMATE_EVERY_MS = 5000;
/** Past this, waited-on work can go to the background, and its end is announced. */
export const LONG_MS = 120_000;
/** How long the card of a long task stays once it ends (or until closed). */
export const NOTICE_MS = 8000;

let clock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };

/** Tests only: a clock of their own (`{ now, setTimeout, clearTimeout }`). */
export function _setTaskClock(next) {
  clock = next || { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
}

// The cards shown: plain snapshots, replaced on each change.
const [shown, setShown] = createSignal([]);
// The panels whose foot is on screen now (the card of a panel's task goes there).
const [anchors, setAnchors] = createSignal(new Map());
let counter = 0;
// Tasks started and not ended (shown or not yet).
const live = new Set();

/** The tasks whose card shows, oldest first. */
export function shownTasks() { return shown(); }

/**
 * Where `task`'s card goes now: 'center', 'panel' (its panel is on screen)
 * or 'canvas'.
 */
export function placeOf(task) {
  if (task.place === 'center') return 'center';
  if (task.place === 'panel' && task.panel && (anchors().get(task.panel) || 0) > 0) return 'panel';
  return 'canvas';
}

/** A panel's foot is on screen; returns the call that says it is gone. */
export function anchorPanel(panel) {
  const add = (n) => setAnchors((m) => { const next = new Map(m); const v = (next.get(panel) || 0) + n; if (v > 0) next.set(panel, v); else next.delete(panel); return next; });
  add(1);
  let gone = false;
  return () => { if (!gone) { gone = true; add(-1); } };
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const count = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : null);

/**
 * The share of the work done, 0..1, or null when no total is known:
 * the steps done and the share of the step running.
 */
export function overallShare(t) {
  const inner = t.total > 0 && t.done != null ? clamp01(t.done / t.total) : null;
  const raw = t.steps > 0 && t.stepIndex != null ? clamp01((t.stepIndex + (inner ?? 0)) / t.steps) : inner;
  // Never back: the furthest it has been.
  return raw == null ? null : Math.max(raw, t.peak || 0);
}

/** The share of the running step, 0..1, or null when it has no total. */
export function stepShare(t) {
  const raw = t.total > 0 && t.done != null ? clamp01(t.done / t.total) : null;
  return raw == null ? null : Math.max(raw, t.stepPeak || 0);
}

/** The whole percent shown: 100 only once the work is done. */
export function percentOf(share, ended = null) {
  if (share == null) return null;
  const p = Math.floor(share * 100);
  return ended === 'done' ? p : Math.min(99, p);
}

/** "Sheet 3 of 38 · Tray": where the step is (the item being worked on) and the step's name. */
export function captionOf(t) {
  const parts = [];
  if (t.total > 0 && t.done != null) parts.push(`${t.unit || 'Item'} ${Math.min(t.total, Math.floor(t.done) + 1)} of ${t.total}`);
  if (t.stepLabel) parts.push(t.stepLabel);
  return parts.join(' · ');
}

/** "Step 2 of 6", or '' for work of one step. */
export function stepLineOf(t) {
  return t.steps > 1 && t.stepIndex != null ? `Step ${Math.min(t.steps, t.stepIndex + 1)} of ${t.steps}` : '';
}

/** "0:07", "12:40", "1:02:03". */
export function clockText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

/** "About 40 s left", "About 3 min left": rounded so it does not twitch. */
export function leftText(ms) {
  const s = Math.max(0, ms / 1000);
  if (s < 10) return 'A few seconds left';
  if (s < 60) return `About ${Math.round(s / 5) * 5} s left`;
  if (s < 3600) return `About ${Math.round(s / 60)} min left`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return `About ${h} h${m ? ` ${m} min` : ''} left`;
}

/**
 * The time left, in ms, or null while a forecast would mislead: before
 * ESTIMATE_AFTER_MS of work and ESTIMATE_AFTER_SHARE of it, without a total,
 * or while the last forecasts of the finish (`t.forecasts`) disagree by more
 * than ESTIMATE_SPREAD.
 */
export function estimateOf(t, now = clock.now()) {
  const share = overallShare(t);
  const elapsed = now - t.startedAt;
  if (share == null || share >= 1 || share < ESTIMATE_AFTER_SHARE || elapsed < ESTIMATE_AFTER_MS) return null;
  const f = t.forecasts || [];
  if (f.length < 3) return null;
  const last = f.slice(-3);
  const lo = Math.min(...last), hi = Math.max(...last);
  if (hi <= 0 || (hi - lo) / hi > ESTIMATE_SPREAD) return null;
  const total = last.reduce((a, b) => a + b, 0) / last.length;
  return Math.max(0, t.startedAt + total - now);
}

// The forecast shown per task: `{ at, end }`, renewed at most every ESTIMATE_EVERY_MS.
const held = new Map();

/** The time left as shown: a steady forecast, renewed at most every ESTIMATE_EVERY_MS, counting down between. */
export function shownEstimate(t, now = clock.now()) {
  const left = t.ended ? null : estimateOf(t, now);
  if (left == null) { held.delete(t.id); return null; }
  let h = held.get(t.id);
  if (!h || now - h.at >= ESTIMATE_EVERY_MS) { h = { at: now, end: now + left }; held.set(t.id, h); }
  return Math.max(0, h.end - now);
}

/** What the card says under the bars: elapsed, and the time left once it is steady. */
export function timeLineOf(t, now = clock.now()) {
  const end = t.endedAt ?? now;
  if (t.ended) return `${t.ended === 'done' ? 'Done in' : 'Stopped after'} ${clockText(end - t.startedAt)}`;
  const left = shownEstimate(t, now);
  return `${clockText(now - t.startedAt)} elapsed${left != null ? ` · ${leftText(left)}` : ''}`;
}

/** Whether `t` has run past LONG_MS. */
export const isLong = (t, now = clock.now()) => (t.endedAt ?? now) - t.startedAt >= LONG_MS;

/**
 * Start reporting a long task. Options:
 *   title        what the work is ("Exporting 38 pages…").
 *   steps        how many steps it has, when it has several.
 *   unit         what the step counts ("Sheet"): "Sheet 3 of 38".
 *   cancellable  whether it can be stopped; `onCancel()` stops it (the
 *                handle's `signal` aborts too). The work still ends with
 *                done() or fail().
 *   cancelLabel  the button ("Cancel"), cancelTitle its tooltip.
 *   place        'canvas' (default), 'panel' (with `panel`, a panel id) or
 *                'center' (the user waits on it).
 *   join         part of whatever task runs already: while one does, this
 *                one shows no card of its own (a tool that also runs alone
 *                inside a larger run, which reports for it).
 * Returns `{ step(label, index, total), detail(text, done, total), done(),
 * fail(error), signal, cancelled }`. step: step `index` (0-based) of `total`
 * starts; detail: what the step is doing, and how far it is when known.
 */
export function startTask(options = {}) {
  const controller = new AbortController();
  if (options.join && live.size) return quietTask(controller);
  const t = {
    id: `task-${++counter}`,
    title: String(options.title || 'Working'),
    unit: options.unit || '',
    steps: count(options.steps) || 0,
    stepIndex: count(options.steps) ? 0 : null,
    stepLabel: '',
    detail: '',
    done: null,
    total: null,
    cancellable: !!(options.cancellable || options.onCancel),
    cancelLabel: options.cancelLabel || 'Cancel',
    cancelTitle: options.cancelTitle || '',
    place: options.place || 'canvas',
    panel: options.panel || null,
    startedAt: clock.now(),
    shownAt: null,
    endedAt: null,
    peak: 0,
    stepPeak: 0,
    forecasts: [],
    cancelling: false,
    ended: null,
    error: '',
  };
  const onCancel = typeof options.onCancel === 'function' ? options.onCancel : null;
  let visible = false, finished = false, showTimer = 0, hideTimer = 0;

  const publish = () => {
    t.peak = overallShare(t) ?? t.peak;
    t.stepPeak = stepShare(t) ?? t.stepPeak;
    if (visible) setShown((list) => list.map((x) => (x.id === t.id ? { ...t, ...actions } : x)));
  };
  const forecast = () => {
    const share = overallShare(t);
    const elapsed = clock.now() - t.startedAt;
    if (share != null && share > 0 && share < 1) {
      t.forecasts = [...t.forecasts, elapsed / share].slice(-5);
    }
  };
  const show = () => {
    showTimer = 0;
    if (visible || finished) return;
    visible = true;
    t.shownAt = clock.now();
    setShown((list) => [...list, { ...t, ...actions }]);
  };
  const remove = () => {
    hideTimer = 0;
    if (!visible) return;
    visible = false;
    held.delete(t.id);
    setShown((list) => list.filter((x) => x.id !== t.id));
  };
  const end = (how, error = '') => {
    if (finished) return;
    finished = true;
    live.delete(t.id);
    if (showTimer) { clock.clearTimeout(showTimer); showTimer = 0; }
    if (!visible) return;
    t.ended = how === 'done' && t.cancelling ? 'stopped' : how;
    t.endedAt = clock.now();
    t.error = error;
    if (t.ended === 'done' && t.total > 0) t.done = t.total;
    if (t.ended === 'done' && t.steps > 0) { t.stepIndex = t.steps; t.done = null; t.total = null; }
    // The notice may outlive the task, even for a quick load that has
    // just shown its card. Drop the backdrop before the first stroke.
    const long = isLong(t, t.endedAt);
    if (t.place === 'center') t.place = 'canvas';
    publish();
    // A long task says how it ended for a while (or until closed); else the card goes after its minimum.
    const wait = long ? NOTICE_MS : Math.max(0, t.shownAt + MIN_SHOWN_MS - clock.now());
    if (wait > 0) hideTimer = clock.setTimeout(remove, wait);
    else remove();
  };
  function cancel() {
    if (!t.cancellable || t.cancelling || finished) return;
    t.cancelling = true;
    publish();
    controller.abort();
    try { onCancel?.(); } catch (error) { console.warn('[task] cancel failed:', error); }
  }
  // Waited-on work goes on in the corner; the app is usable again.
  function background() {
    if (finished || t.place !== 'center') return;
    t.place = 'canvas';
    publish();
  }
  // An ended card goes now.
  function close() {
    if (!finished) return;
    if (hideTimer) { clock.clearTimeout(hideTimer); hideTimer = 0; }
    remove();
  }
  const actions = { cancel, background, close };

  live.add(t.id);
  showTimer = clock.setTimeout(show, Math.max(0, Number(options.showAfterMs ?? SHOW_AFTER_MS)));

  return {
    id: t.id,
    signal: controller.signal,
    get cancelled() { return t.cancelling; },
    cancel,
    background,
    step(label, index = null, total = null) {
      if (finished) return;
      t.stepLabel = String(label || '');
      if (count(total)) t.steps = count(total);
      if (count(index) != null) t.stepIndex = count(index);
      t.done = null;
      t.total = null;
      t.stepPeak = 0;
      t.detail = '';
      forecast();
      publish();
    },
    detail(text, done = null, total = null) {
      if (finished) return;
      if (text != null) t.detail = String(text);
      if (count(total)) { t.total = count(total); t.done = count(done) ?? 0; }
      forecast();
      publish();
    },
    done() { end('done'); },
    fail(error) { end('failed', String(error?.message || error || '')); },
  };
}

/** A task inside another: it reports nothing, and only its own signal stops. */
function quietTask(controller) {
  let cancelled = false;
  const cancel = () => { if (!cancelled) { cancelled = true; controller.abort(); } };
  return { id: null, signal: controller.signal, get cancelled() { return cancelled; }, cancel, background() {},
    step() {}, detail() {}, done() {}, fail() {} };
}

/** Whether any task runs now (shown or not yet). */
export function taskRunning() { return live.size > 0; }

/**
 * Run `work(task)` as a task (startTask options), ending it however the work
 * ends. Resolves or rejects as the work does.
 */
export async function withTask(options, work) {
  const task = startTask(options);
  try {
    const out = await work(task);
    task.done();
    return out;
  } catch (error) {
    task.fail(error);
    throw error;
  }
}

/** Tests only: forget every card. */
export function _resetTasks() { setShown([]); setAnchors(new Map()); live.clear(); }
