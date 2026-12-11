import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { waitUntil } from './wait-until.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));

// A stand-in for a Playwright Page: evaluate() runs the predicate here and
// resolves with its (awaited) result, as the real one does.
function fakePage() {
  return { calls: 0, evaluate(fn, arg) { this.calls += 1; return Promise.resolve().then(() => fn(arg)); } };
}

test('waitUntil awaits an async predicate and polls until it holds', async () => {
  const page = fakePage();
  let ready = false;
  setTimeout(() => { ready = true; }, 120);
  const started = Date.now();
  const value = await waitUntil(page, async (want) => ready && want, 'done', { interval: 10 });
  assert.equal(value, 'done');
  assert.ok(Date.now() - started >= 100, 'resolved before the condition held');
  assert.ok(page.calls > 1, 'polled once only');
});

test('waitUntil times out naming the predicate, its argument and the last value', async () => {
  const page = fakePage();
  await assert.rejects(
    waitUntil(page, async (n) => n > 99 && 'never', 3, { timeout: 80, interval: 10 }),
    /timed out after 80 ms waiting for async \(n\) => n > 99 && 'never' with 3; last value: false/,
  );
  await assert.rejects(
    waitUntil(page, async () => 0, undefined, { timeout: 30, what: 'the table to fill' }),
    /waiting for the table to fill; last value: 0/,
  );
});

test('waitUntil gives up on a predicate that never settles', async () => {
  const page = { evaluate: () => new Promise(() => {}) };
  const started = Date.now();
  await assert.rejects(waitUntil(page, async () => true, null, { timeout: 60 }), /timed out after 60 ms/);
  assert.ok(Date.now() - started < 1000);
});

test('waitUntil fails on a predicate error but rides out a navigation', async () => {
  await assert.rejects(
    waitUntil(fakePage(), async () => { throw new TypeError('doc is undefined'); }),
    /predicate threw while waiting for .*doc is undefined/,
  );
  let polls = 0;
  const navigating = {
    async evaluate() {
      polls += 1;
      if (polls < 3) throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation');
      return 'loaded';
    },
  };
  assert.equal(await waitUntil(navigating, async () => true, null, { interval: 5 }), 'loaded');
});

async function sourcesUnder(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await sourcesUnder(full));
    else if (/\.(mjs|cjs|js|ts)$/.test(entry.name)) found.push(full);
  }
  return found;
}

// waitForFunction never awaits an async predicate (see wait-until.mjs), so
// such a wait checks nothing. Use waitUntil instead.
test('no script waits with an async waitForFunction predicate', async () => {
  const offenders = [];
  for (const file of await sourcesUnder(scripts)) {
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/\bwaitForFunction\(\s*async\b/g)) {
      offenders.push(`${path.relative(scripts, file)}:${text.slice(0, match.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, [], 'replace these with waitUntil() from scripts/wait-until.mjs');
});
