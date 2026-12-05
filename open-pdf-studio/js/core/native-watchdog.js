// A watch on the answers of native calls (Android).
//
// The page asks the native side (pick a document, begin a write, send a
// chunk, commit) and waits for the answer. An answer has been seen to wait on
// its way back: given by the plugin on time, it reached the page only when
// the next native call was made, whatever that call was: 13 s later in one
// export, never (until the user tapped something) for a picked document.
// From the source of the runtime under the app, the likely cause: the answer
// is queued for the shell's event loop, and the wake-up that should make the
// loop take it can be used up by a lifecycle event that arrives at the same
// moment (the app coming back in front after a picker, a cold start). The
// loop then sleeps on a non-empty queue until anything wakes it again.
//
// So when an answer is overdue, the page makes a call that costs nothing
// (`poke`, DocumentPlugin.ping): that wakes the loop, which takes everything
// that is waiting. The first check comes after FIRST_CHECK_MS, then at
// doubling gaps up to MAX_GAP_MS, for as long as the answer is out: a commit
// of a large set takes its time, and a poke changes nothing when nothing is
// waiting. The watch never gives up on a call and never answers for it.
//
// A picker's answer comes when the user is done with it; while the app is
// behind the picker (the page hidden) nothing is poked (`whileHidden: false`).
//
// Every watched call is timed. The last KEEP of them stay in `recent()`; a
// call that needed a poke is reported (`report`), and its timing goes to the
// native log with the poke itself, so a release build shows it too.

export const FIRST_CHECK_MS = 1000;
export const MAX_GAP_MS = 8000;
const KEEP = 200;

/**
 * @param {object} o
 * @param {(note: string) => any} o.poke  a cheap native call; its note goes to the native log
 * @param {() => number} [o.now]
 * @param {(fn: () => void, ms: number) => any} [o.setTimer]
 * @param {(id: any) => void} [o.clearTimer]
 * @param {() => boolean} [o.visible]  whether the page is in front
 * @param {(event: {kind: 'overdue'|'late', name: string, id: number, ms: number, pokes: number}) => void} [o.report]
 * @param {number} [o.firstMs]
 * @param {number} [o.maxGapMs]
 */
export function createNativeWatchdog({
  poke,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  visible = () => (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
  report = () => {},
  firstMs = FIRST_CHECK_MS,
  maxGapMs = MAX_GAP_MS,
} = {}) {
  let seq = 0;
  const recent = [];
  const totals = { calls: 0, overdue: 0, pokes: 0, slowestMs: 0 };

  const sendPoke = (note) => {
    totals.pokes += 1;
    try {
      const p = poke?.(note);
      if (p && typeof p.then === 'function') p.then(() => {}, () => {});
    } catch { /* the poke is best effort */ }
  };

  /**
   * Runs `start` (the native call) and resolves or rejects as it does.
   * @template T
   * @param {string} name
   * @param {() => Promise<T>} start
   * @param {{whileHidden?: boolean}} [opts]
   * @returns {Promise<T>}
   */
  function watch(name, start, { whileHidden = true } = {}) {
    const id = ++seq;
    const t0 = now();
    let settled = false;
    let pokes = 0;
    let gap = firstMs;
    let timer = null;

    const check = () => {
      timer = null;
      if (settled) return;
      if (!whileHidden && !visible()) {
        // Behind a picker: looked at again once the page may be in front.
        gap = firstMs;
        timer = setTimer(check, gap);
        return;
      }
      pokes += 1;
      const ms = Math.round(now() - t0);
      if (pokes === 1) totals.overdue += 1;
      report({ kind: 'overdue', name, id, ms, pokes });
      sendPoke(`${name} #${id}: no answer after ${ms} ms, wake call ${pokes}`);
      gap = Math.min(gap * 2, maxGapMs);
      timer = setTimer(check, gap);
    };

    const finish = (ok) => {
      settled = true;
      if (timer != null) { clearTimer(timer); timer = null; }
      const ms = Math.round(now() - t0);
      totals.calls += 1;
      if (ms > totals.slowestMs) totals.slowestMs = ms;
      recent.push({ name, id, ms, pokes, ok });
      if (recent.length > KEEP) recent.shift();
      if (pokes > 0) {
        report({ kind: 'late', name, id, ms, pokes });
        sendPoke(`${name} #${id}: ${ok ? 'answer' : 'refusal'} reached the page after ${ms} ms, ${pokes} wake call(s)`);
      }
    };

    let call;
    try {
      call = Promise.resolve(start());
    } catch (e) {
      call = Promise.reject(e);
    }
    timer = setTimer(check, gap);
    return call.then(
      (value) => { finish(true); return value; },
      (error) => { finish(false); throw error; },
    );
  }

  return {
    watch,
    /** The last calls, oldest first: { name, id, ms, pokes, ok }. */
    recent: () => recent.slice(),
    /** { calls, overdue, pokes, slowestMs } since the start. */
    totals: () => ({ ...totals }),
  };
}
