// The verdict of a perf run (perf-run.mjs): which workloads passed, failed
// or are incomplete, and the exit status that says so.
//
// A run passes only when every workload has every budget measure as a
// finite number within its budget and not more than 25 % worse than the
// previous run. A workload that recorded an error fails, whatever it did
// measure. A measure that is absent makes the workload incomplete, unless
// the workload states why it does not apply (`inapplicable`). A counter the
// platform cannot read is recorded under `unsupported` and also leaves the
// workload incomplete: a missing figure is never read as a pass. Zero is a
// measurement like any other.

// Budgets (ms unless noted).
export const BUDGETS = {
  'open.firstPaint': 3000,
  'redraw.frame.p95': 16.7,
  'redraw.full.p95': 50,
  'list.build.p95': 300,
  'save': 2000,
  'stall.longest': 200,
  'rss.totalMB': 1536,
};
export const REGRESSION = 1.25;

// Exit status: 0 pass, 1 a failed workload (error, over budget, regressed or
// a value that is not a finite number), 4 incomplete (no failure, but a
// required measure is absent or a workload is missing). 2 and 3 stay the
// harness's own (bad arguments or a harness error; the app already open).
export const EXIT = { pass: 0, failed: 1, incomplete: 4 };

const reden = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');

/**
 * Judge one workload's record against the budgets and its previous record.
 * @param {Record<string, any>} r  the workload's record from perf-run
 * @param {Record<string, any>|undefined} before  the same workload in the previous run
 * @returns {{ status: 'pass'|'failed'|'incomplete', rows: object[], problems: string[] }}
 */
export function judgeWorkload(r, before) {
  const rows = [];
  const problems = [];
  let failed = false;
  let incomplete = false;
  if (r?.error) {
    failed = true;
    problems.push(`error: ${r.error}`);
  }
  for (const [measure, budget] of Object.entries(BUDGETS)) {
    const value = r?.[measure];
    const previous = before?.[measure];
    let result;
    if (value === undefined || value === null) {
      const nietVanToepassing = reden(r?.inapplicable?.[measure]);
      const nietLeesbaar = reden(r?.unsupported?.[measure]);
      if (nietVanToepassing) result = 'n/a';
      else {
        incomplete = true;
        result = nietLeesbaar ? 'UNSUPPORTED' : 'MISSING';
        problems.push(`${measure}: ${nietLeesbaar ? `not measured (${nietLeesbaar})` : 'missing'}`);
      }
      rows.push({ measure, value: '', budget, previous: previous ?? '', result, ...(nietVanToepassing ? { reason: nietVanToepassing } : {}) });
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      failed = true;
      result = 'INVALID';
      problems.push(`${measure}: not a finite number (${String(value)})`);
    } else {
      const over = value > budget;
      // Before open.command was recorded, open.firstPaint held the open
      // command's return, not the first content on screen: not comparable.
      const zelfdeMaat = measure !== 'open.firstPaint' || before?.['open.command'] !== undefined;
      const worse = zelfdeMaat && typeof previous === 'number' && Number.isFinite(previous) && previous > 0 && value > previous * REGRESSION;
      if (over || worse) {
        failed = true;
        problems.push(`${measure}: ${over ? `over budget (${value} > ${budget})` : `regressed (${value} vs ${previous})`}`);
      }
      result = over ? 'OVER BUDGET' : worse ? 'REGRESSED' : 'ok';
    }
    rows.push({ measure, value, budget, previous: previous ?? '', result });
  }
  const status = failed ? 'failed' : incomplete ? 'incomplete' : 'pass';
  return { status, rows, problems };
}

/**
 * Judge a whole run.
 * @param {{ workloads: Record<string, object> }} run
 * @param {{ workloads?: Record<string, object> }|null} previous  the previous run, if any
 * @param {string[]} [expected]  the workload files the run was given; one without a record is missing
 */
export function judgeRun(run, previous, expected = []) {
  const workloads = {};
  const rows = [];
  for (const [file, r] of Object.entries(run?.workloads || {})) {
    const v = judgeWorkload(r, previous?.workloads?.[file]);
    workloads[file] = { status: v.status, problems: v.problems };
    for (const row of v.rows) rows.push({ workload: file, ...row });
  }
  for (const file of expected) {
    if (!workloads[file]) workloads[file] = { status: 'incomplete', problems: ['not measured: the run stopped before it'] };
  }
  const statuses = Object.values(workloads).map((w) => w.status);
  const status = !statuses.length ? 'incomplete'
    : statuses.includes('failed') ? 'failed'
      : statuses.includes('incomplete') ? 'incomplete' : 'pass';
  // Legacy count: measures over budget or regressed.
  const failedMeasures = rows.filter((row) => row.result === 'OVER BUDGET' || row.result === 'REGRESSED').length;
  return { status, exitCode: EXIT[status], workloads, rows, failedMeasures };
}
