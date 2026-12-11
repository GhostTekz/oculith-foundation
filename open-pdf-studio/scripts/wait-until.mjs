// Wait in a browser smoke until a page predicate holds, awaiting async ones.
//
// Playwright's page.waitForFunction() tests what the predicate returns for
// truthiness without awaiting it. An async predicate returns a promise, which
// is always truthy, so the wait ends on the first poll and resolves with
// whatever that promise settles to, even false: the condition is never waited
// for. waitUntil() evaluates the predicate, awaits its result and polls until
// the result is truthy, so a predicate may await (a dynamic import, say).
//
//   await waitUntil(page, async (name) => (await import('/js/core/state.ts'))
//     .state.currentTool === name, 'select', { timeout: 15_000 });
//
// target is a Playwright Page or Frame. Options: timeout in ms (default
// 30 000, 0 waits without limit), interval between polls in ms (default 50;
// `polling` is accepted as an alias) and `what`, a label for the timeout
// message (the predicate's source is used without one). Resolves with the
// truthy value. A predicate that throws fails the wait, as with
// waitForFunction; a navigation that replaces the page between polls does not.

const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_INTERVAL = 50;
const NAVIGATED = /Execution context was destroyed|Cannot find context with specified id|Frame was detached|because of a navigation/i;
const TIMED_OUT = Symbol('timed out');

export async function waitUntil(target, predicate, arg, options = {}) {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  const interval = options.interval ?? (typeof options.polling === 'number' ? options.polling : DEFAULT_INTERVAL);
  const deadline = timeout > 0 ? Date.now() + timeout : Infinity;
  const what = options.what || describe(predicate, arg);
  let last;
  for (;;) {
    try {
      last = await beforeDeadline(target.evaluate(predicate, arg), deadline);
      if (last) return last;
    } catch (error) {
      if (error === TIMED_OUT) break;
      if (!NAVIGATED.test(error?.message || '')) {
        throw new Error(`waitUntil: the predicate threw while waiting for ${what}: ${error?.message || error}`, { cause: error });
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(interval, remaining)));
  }
  throw new Error(`waitUntil: timed out after ${timeout} ms waiting for ${what}; last value: ${show(last)}`);
}

function beforeDeadline(promise, deadline) {
  if (deadline === Infinity) return promise;
  let timer;
  const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(TIMED_OUT), Math.max(0, deadline - Date.now())); });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

function describe(predicate, arg) {
  const source = clip(String(predicate).replace(/\s+/g, ' '), 200);
  return arg === undefined || arg === null ? source : `${source} with ${show(arg)}`;
}

function show(value) {
  if (value === undefined) return 'undefined';
  try { return clip(JSON.stringify(value) ?? String(value), 200); } catch { return String(value); }
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
