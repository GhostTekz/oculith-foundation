// A measured run of the installed app on the machine it is installed on:
// starts the app with its MCP bridge and isolated settings, opens each
// workload PDF, and times open, zoom, page changes and save. Collects the
// app's own per-operation timings (app_perf_snapshot) and both processes'
// memory, checks them against the budgets, and compares them with the
// previous run in the results folder.
//
// Usage: node scripts/perf/perf-run.mjs <app-binary> <workload-dir> <results-dir> [--label name] [--log file] [--force]
// Make workloads with scripts/perf/make-workload.mjs. Refuses to run while
// the app is already open (a second launch would hand over to it), unless
// --force.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { judgeRun } from './perf-verdict.mjs';

const args = process.argv.slice(2);
const positional = args.filter((a, i) => !a.startsWith('--') && !['--label', '--log'].includes(args[i - 1]));
const [binaryArg, workloadArg, resultsArg] = positional;
if (!binaryArg || !workloadArg || !resultsArg) {
  console.error('Usage: node scripts/perf/perf-run.mjs <app-binary> <workload-dir> <results-dir> [--label name] [--force]');
  process.exit(2);
}
const binary = resolve(binaryArg), workloads = resolve(workloadArg), results = resolve(resultsArg);
const logFile = args.includes('--log') ? resolve(args[args.indexOf('--log') + 1]) : null;
const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

// Budgets and the verdict: perf-verdict.mjs.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// How long after the open command returns the sheet may take to show.
const CONTENT_LIMIT_MS = 60_000;

async function unusedPort() {
  const server = createServer();
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const port = server.address().port;
  await new Promise((ok) => server.close(ok));
  return port;
}

let endpoint = '';
let requestId = 0;
async function call(name, params = {}, timeoutMs = 120_000) {
  let response;
  try {
    response = await fetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method: 'tools/call', params: { name, arguments: params } }),
    });
  } catch (error) {
    throw new Error(`${name}: ${error.cause?.message || error.message}`);
  }
  const body = await response.json();
  if (body.error) throw new Error(`${name}: ${JSON.stringify(body.error)}`);
  if (body.result?.isError) throw new Error(`${name}: ${JSON.stringify(body.result.content)}`);
  const text = body.result?.content?.find((c) => c.type === 'text')?.text;
  const result = text ? JSON.parse(text) : {};
  if (result.ok === false) throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result;
}

// Watch the app's own timings while an open runs: page.preview (the cold-open
// preview painted) or page.bitmap (the sheet's bitmap drawn) is the first
// content on screen, page.bitmap the settled sheet. Times are from `t0`, to
// within the 50 ms polling. `until(ms)` waits at most ms after it is called.
function watchContent(t0) {
  const seen = {};
  let stopAt = Infinity;
  const loop = (async () => {
    while (seen.settled === undefined && Date.now() < stopAt) {
      try {
        const ops = (await call('app_perf_snapshot', {}, 2000)).ops || {};
        const now = Date.now() - t0;
        if (seen.firstContent === undefined && (ops['page.preview']?.count || ops['page.bitmap']?.count)) seen.firstContent = now;
        if (ops['page.bitmap']?.count) seen.settled = now;
      } catch { /* busy opening */ }
      await sleep(50);
    }
    return seen;
  })();
  return { until: (ms) => { stopAt = Date.now() + ms; return loop; } };
}

// Resident memory (MB) of a process and its descendants, by process name.
function rssByName(pid) {
  const out = {};
  const visit = (p) => {
    try {
      const status = execFileSync('cat', [`/proc/${p}/status`]).toString();
      const name = /Name:\s+(\S+)/.exec(status)?.[1] || 'unknown';
      out[name] = (out[name] || 0) + Math.round(Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] || 0) / 1024);
      const kids = execFileSync('pgrep', ['-P', String(p)]).toString().trim().split('\n').filter(Boolean);
      for (const k of kids) visit(k);
    } catch { /* gone, or no children */ }
  };
  visit(pid);
  return out;
}

// Resident memory (MB) of a process and its children (the web process).
// Null where /proc cannot be read (not Linux): unsupported, never 0.
function rssMB(pid) {
  if (process.platform !== 'linux') return null;
  let total = 0;
  const visit = (p) => {
    try {
      const status = execFileSync('cat', [`/proc/${p}/status`]).toString();
      const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] || 0);
      total += kb / 1024;
      const kids = execFileSync('pgrep', ['-P', String(p)]).toString().trim().split('\n').filter(Boolean);
      for (const k of kids) visit(k);
    } catch { /* gone, or no children */ }
  };
  visit(pid);
  return Math.round(total);
}

async function main() {
  await stat(binary);
  if (!args.includes('--force')) {
    // A second launch would hand over to the open app. The kernel keeps 15
    // characters of a process name.
    const names = [...new Set([basename(binary), 'ocudraw-community', 'open-pdf-studio'].map((n) => n.slice(0, 15)))];
    const running = names.some((n) => { try { execFileSync('pgrep', ['-x', n]); return true; } catch { return false; } });
    if (running) {
      console.error('The app is open. Close it first (or pass --force).');
      process.exit(3);
    }
  }
  const files = (await readdir(workloads)).filter((f) => f.toLowerCase().endsWith('.pdf')).sort();
  if (!files.length) throw new Error(`No PDF workloads in ${workloads}`);
  await mkdir(results, { recursive: true });
  const temp = await mkdtemp(join(tmpdir(), 'oculith-perf-'));
  for (const d of ['config', 'data', 'cache']) await mkdir(join(temp, d));
  const port = await unusedPort();
  endpoint = `http://127.0.0.1:${port}/mcp`;
  const env = {
    ...process.env, XDG_CONFIG_HOME: join(temp, 'config'), XDG_DATA_HOME: join(temp, 'data'), XDG_CACHE_HOME: join(temp, 'cache'),
    OPDS_LOG: process.env.OPDS_LOG || 'info',
    // A release build starts its MCP bridge only when asked to.
    OPS_ENABLE_MCP: '1',
  };
  const app = spawn(binary, ['--mcp-server', '--mcp-port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let ready = false;
  const tail = [];
  const { createWriteStream } = await import('node:fs');
  const log = logFile ? createWriteStream(logFile) : null;
  const watch = (s) => s.on('data', (c) => {
    const text = String(c);
    log?.write(text);
    if (text.includes('[mcp-bridge] WebView ready')) ready = true;
    for (const line of text.split('\n')) if (line.trim()) { tail.push(line); if (tail.length > 40) tail.shift(); }
  });
  watch(app.stdout); watch(app.stderr);
  const stop = () => { try { process.kill(-app.pid, 'SIGTERM'); } catch { /* gone */ } };
  process.on('SIGINT', () => { stop(); process.exit(130); });
  try {
    const t0 = Date.now();
    // Ready when the bridge says so on its output, or answers a call (a
    // release build may not print the line).
    while (!ready) {
      if (app.exitCode !== null) throw new Error(`The app exited (${app.exitCode}) before its bridge was ready.`);
      if (Date.now() - t0 > 90_000) throw new Error('The app bridge was not ready within 90 s.');
      await sleep(1000);
      try { await call('app_perf_snapshot', {}, 2000); ready = true; } catch { /* not yet */ }
    }
    await call('app_set_window_size', { width: 1600, height: 1000 }).catch(() => {});
    const run = { label, at: new Date().toISOString(), binary: basename(binary), workloads: {} };
    for (const file of files) {
      const path = join(workloads, file);
      const r = {};
      try {
      await call('app_perf_snapshot', { reset: true });
      let t = Date.now();
      const content = watchContent(t);
      let opened;
      try {
        opened = await call('app_open_pdf', { path }, 300_000);
      } catch (error) {
        // The bridge gives up after 60 s, while the app goes on opening:
        // wait until it answers again (up to 10 minutes) and time that.
        if (!/timed out/.test(String(error.message))) throw error;
        r.openTimedOut = true;
        const until = Date.now() + 600_000;
        for (;;) {
          if (Date.now() > until) throw new Error('The app did not finish opening within 10 minutes.');
          try { await call('app_perf_snapshot', {}, 15_000); break; } catch { await sleep(5000); }
        }
        opened = await call('app_get_page_count', {}).catch(() => ({}));
      }
      const openMs = Date.now() - t;
      r.pages = opened.page_count ?? opened.count ?? opened.pages;
      // An open that returns without a document is a failed open, not a fast one.
      if (!(r.pages > 0)) throw new Error(`the open returned without a document (${JSON.stringify(opened).slice(0, 120)})`);
      r['open.command'] = openMs;
      // The command can return seconds before the sheet shows anything (a
      // dense sheet: 0.5 s, white until 3.4 s). First paint is the first
      // content on screen; settled is the sheet's full bitmap drawn.
      const seen = await content.until(CONTENT_LIMIT_MS);
      if (seen.firstContent === undefined) throw new Error(`no page content on screen within ${CONTENT_LIMIT_MS / 1000} s of the open`);
      if (seen.settled === undefined) throw new Error(`the sheet's bitmap was not drawn within ${CONTENT_LIMIT_MS / 1000} s of the open`);
      r['open.firstPaint'] = seen.firstContent;
      r['open.settled'] = seen.settled;
      await sleep(3000); // background loading after first paint
      // Zoom in and out around the middle of the view, then page through.
      // Spins of the wheel, one notch a frame, as the OS delivers them.
      for (let k = 0; k < 3; k++) {
        await call('app_wheel_zoom', { x: 800, y: 500, deltaY: -120, steps: 8 });
        await sleep(400);
        await call('app_wheel_zoom', { x: 800, y: 500, deltaY: 120, steps: 8 });
        await sleep(400);
      }
      for (let p = 2; p <= Math.min(6, r.pages || 1); p++) { await call('app_go_to_page', { page: p }); await sleep(400); }
      await call('app_go_to_page', { page: 1 });
      await sleep(1000);
      const saved = join(temp, `saved-${file}`);
      t = Date.now();
      await call('app_save_pdf', { path: saved }, 600_000);
      r.save = Date.now() - t;
      const snap = await call('app_perf_snapshot', {});
      r.markups = snap.markups;
      for (const [name, s] of Object.entries(snap.ops || {})) { r[`${name}.p95`] = s.p95; r[`${name}.count`] = s.count; }
      r.visible = snap.visible;
      r.hiddenMs = snap.hiddenMs;
      if (snap.hiddenMs > 1000) console.warn(`${file}: the window was out of view for ${Math.round(snap.hiddenMs / 1000)} s; its timers were throttled, so these timings overstate waits.`);
      r['stall.longest'] = Math.round(snap.stalls?.longest || 0);
      r['stall.count'] = snap.stalls?.count || 0;
      r['rss.totalMB'] = rssMB(app.pid);
      if (r['rss.totalMB'] === null) r.unsupported = { 'rss.totalMB': `no /proc on ${process.platform}` };
      r.rssByProcess = rssByName(app.pid);
      } catch (error) {
        // A step that fails or times out is a result too: record it, keep
        // what was measured, and go on with the next workload.
        r.error = String(error.message || error).slice(0, 300);
        const snap = await call('app_perf_snapshot', {}).catch(() => null);
        for (const [name, s] of Object.entries(snap?.ops || {})) { r[`${name}.p95`] = s.p95; r[`${name}.count`] = s.count; }
        r['rss.totalMB'] = rssMB(app.pid);
      }
      // Nothing in the Markups List to build: the measure does not apply.
      if (r['list.build.p95'] === undefined && r.markups === 0) r.inapplicable = { ...r.inapplicable, 'list.build.p95': 'no markups' };
      // Each workload in its own tab, closed after it: memory is per workload.
      // A close that fails leaves the drawing open under the next ones, and
      // their memory figures would add up: stop then.
      const tc = Date.now();
      let closed = true;
      try {
        await call('app_close_tab', { index: 0, force: true });
        r.close = Date.now() - tc;
      } catch (error) {
        r.error = [r.error, `close: ${String(error.message || error).slice(0, 200)}`].filter(Boolean).join('; ');
        // No tab left (the open never made one): nothing adds up, go on.
        const tabs = await call('app_list_tabs', {}).catch(() => null);
        closed = Array.isArray(tabs?.tabs) && tabs.tabs.length === 0;
      }
      await sleep(1000);
      run.workloads[file] = r;
      console.log(`${file}: open ${r['open.command'] ?? '-'} ms, first paint ${r['open.firstPaint'] ?? '-'} ms, settled ${r['open.settled'] ?? '-'} ms, save ${r.save ?? '-'} ms, close ${r.close ?? '-'} ms, ${r.markups ?? '-'} markups, ${r['rss.totalMB'] ?? '-'} MB${r.error ? ` (${r.error})` : ''}`);
      if (!closed) { console.error('A tab is still open; the next workloads are not measured.'); break; }
    }
    await call('app_perf_snapshot', { flush: true }).catch(() => {});
    // Compare with the previous run and the budgets.
    const earlier = (await readdir(results)).filter((f) => f.endsWith('.json')).sort();
    const previous = earlier.length ? JSON.parse(await readFile(join(results, earlier[earlier.length - 1]), 'utf8')) : null;
    const verdict = judgeRun(run, previous, files);
    run.verdict = { status: verdict.status, workloads: verdict.workloads };
    console.table(verdict.rows);
    for (const [file, w] of Object.entries(verdict.workloads)) {
      if (w.status !== 'pass') console.log(`${file}: ${w.status.toUpperCase()}: ${w.problems.join('; ')}`);
    }
    const out = join(results, `${run.at.replace(/[:.]/g, '-')}-${label}.json`);
    await writeFile(out, `${JSON.stringify(run, null, 2)}\n`);
    const failed = verdict.failedMeasures;
    console.log(`Results: ${out}${failed ? ` (${failed} measures over budget or regressed)` : ''}`);
    console.log(`Verdict: ${verdict.status.toUpperCase()} (exit ${verdict.exitCode})`);
    process.exitCode = verdict.exitCode;
  } catch (error) {
    if (app.exitCode !== null || app.signalCode) console.error(`The app ended (${app.exitCode ?? app.signalCode}).`);
    console.error('Last app output:\n' + tail.join('\n'));
    throw error;
  } finally {
    stop();
    // The saved copies of every workload are in here; in a RAM-backed /tmp
    // they would hold memory until a reboot.
    await sleep(2000);
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => { console.error(error.message || error); process.exitCode = 2; });
