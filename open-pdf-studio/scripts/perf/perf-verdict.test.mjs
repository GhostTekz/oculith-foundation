// The perf-run verdict: a run passes only when every workload measured
// every budget measure as a finite number within budget.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS, EXIT, judgeRun, judgeWorkload } from './perf-verdict.mjs';

const complete = () => ({
  'open.command': 120, 'open.firstPaint': 318, 'redraw.frame.p95': 1, 'redraw.full.p95': 5, 'list.build.p95': 2,
  save: 107, 'stall.longest': 0, 'rss.totalMB': 971,
});
const run = (workloads) => ({ workloads });

test('the budgets and their thresholds are unchanged', () => {
  assert.deepEqual(BUDGETS, {
    'open.firstPaint': 3000, 'redraw.frame.p95': 16.7, 'redraw.full.p95': 50, 'list.build.p95': 300,
    save: 2000, 'stall.longest': 200, 'rss.totalMB': 1536,
  });
});

test('a complete workload within budget passes with exit 0', () => {
  const v = judgeRun(run({ 'w.pdf': complete() }), null, ['w.pdf']);
  assert.equal(v.status, 'pass');
  assert.equal(v.exitCode, EXIT.pass);
  assert.equal(v.rows.length, 7);
  assert.ok(v.rows.every((r) => r.result === 'ok'));
});

test('a failed open with only its memory recorded fails, it does not pass', () => {
  const v = judgeRun(run({ 'w.pdf': { error: 'open failed', 'rss.totalMB': 256 } }), null, ['w.pdf']);
  assert.equal(v.status, 'failed');
  assert.equal(v.exitCode, 1);
  assert.match(v.workloads['w.pdf'].problems[0], /^error: open failed/);
  assert.equal(v.rows.filter((r) => r.result === 'MISSING').length, 6, 'the six absent measures are listed');
});

test('a scenario error fails even when every measure is within budget', () => {
  const v = judgeRun(run({ 'w.pdf': { ...complete(), error: 'zoom timed out' } }), null);
  assert.equal(v.status, 'failed');
  assert.equal(v.exitCode, 1);
});

test('an absent required measure leaves the run incomplete (exit 4), not passed', () => {
  const r = complete();
  delete r['redraw.full.p95'];
  const v = judgeRun(run({ 'w.pdf': r }), null);
  assert.equal(v.status, 'incomplete');
  assert.equal(v.exitCode, EXIT.incomplete);
  assert.deepEqual(v.workloads['w.pdf'].problems, ['redraw.full.p95: missing']);
});

test('a value that is not a finite number fails', () => {
  for (const bad of [NaN, Infinity, '5', null]) {
    const r = { ...complete(), 'redraw.frame.p95': bad };
    const v = judgeWorkload(r);
    if (bad === null) {
      assert.equal(v.status, 'incomplete', 'null is an absent figure');
    } else {
      assert.equal(v.status, 'failed', String(bad));
      assert.equal(v.rows.find((x) => x.measure === 'redraw.frame.p95').result, 'INVALID');
    }
  }
});

test('a counter the platform cannot read is unsupported and leaves the run incomplete', () => {
  const r = { ...complete(), 'rss.totalMB': null, unsupported: { 'rss.totalMB': 'no /proc on darwin' } };
  const v = judgeRun(run({ 'w.pdf': r }), null);
  assert.equal(v.status, 'incomplete');
  assert.equal(v.rows.find((x) => x.measure === 'rss.totalMB').result, 'UNSUPPORTED');
  assert.match(v.workloads['w.pdf'].problems[0], /not measured \(no \/proc on darwin\)/);
});

test('a measured zero is a measurement: it passes', () => {
  const v = judgeWorkload({ ...complete(), 'stall.longest': 0, 'list.build.p95': 0 });
  assert.equal(v.status, 'pass');
});

test('an inapplicable measure needs a reason; with one the workload can pass', () => {
  const r = complete();
  delete r['list.build.p95'];
  assert.equal(judgeWorkload({ ...r, inapplicable: { 'list.build.p95': '' } }).status, 'incomplete', 'no reason');
  const v = judgeWorkload({ ...r, inapplicable: { 'list.build.p95': 'no markups' } });
  assert.equal(v.status, 'pass');
  const row = v.rows.find((x) => x.measure === 'list.build.p95');
  assert.equal(row.result, 'n/a');
  assert.equal(row.reason, 'no markups');
});

test('over budget and regressed fail with exit 1, as before', () => {
  const over = judgeRun(run({ 'w.pdf': { ...complete(), save: 2500 } }), null);
  assert.equal(over.status, 'failed');
  assert.equal(over.exitCode, 1);
  assert.equal(over.failedMeasures, 1);
  const previous = run({ 'w.pdf': { ...complete(), 'open.firstPaint': 200 } });
  const worse = judgeRun(run({ 'w.pdf': { ...complete(), 'open.firstPaint': 260 } }), previous);
  assert.equal(worse.rows.find((x) => x.measure === 'open.firstPaint').result, 'REGRESSED');
  assert.equal(worse.exitCode, 1);
  const same = judgeRun(run({ 'w.pdf': { ...complete(), 'open.firstPaint': 250 } }), previous);
  assert.equal(same.status, 'pass', 'exactly 25 % worse is allowed');
});

test('a workload the run never reached, or a run with none, is incomplete', () => {
  const v = judgeRun(run({ 'a.pdf': complete() }), null, ['a.pdf', 'b.pdf']);
  assert.equal(v.status, 'incomplete');
  assert.equal(v.workloads['b.pdf'].status, 'incomplete');
  assert.equal(judgeRun(run({}), null).status, 'incomplete');
});

test('a failure outweighs an incomplete workload', () => {
  const r = complete();
  delete r.save;
  const v = judgeRun(run({ 'a.pdf': r, 'b.pdf': { ...complete(), 'rss.totalMB': 2000 } }), null);
  assert.equal(v.status, 'failed');
  assert.equal(v.workloads['a.pdf'].status, 'incomplete');
});

test('first paint is not compared with a run that timed the open command as first paint', () => {
  // An older run: open.firstPaint held the command's return (no open.command).
  const older = { ...complete(), 'open.firstPaint': 540, save: 100 };
  delete older['open.command'];
  const now = { ...complete(), 'open.firstPaint': 2900, save: 200 };
  const v = judgeWorkload(now, older);
  assert.equal(v.rows.find((x) => x.measure === 'open.firstPaint').result, 'ok');
  assert.equal(v.rows.find((x) => x.measure === 'save').result, 'REGRESSED', 'the other measures are still compared');
  // Against a run with open.command, first paint is compared again.
  const same = judgeWorkload(now, { ...complete(), 'open.firstPaint': 540 });
  assert.equal(same.rows.find((x) => x.measure === 'open.firstPaint').result, 'REGRESSED');
});
