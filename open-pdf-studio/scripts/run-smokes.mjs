// Runs browser smokes side by side and reports every one, so that one
// failure does not hide the next.
//
//   node open-pdf-studio/scripts/run-smokes.mjs [--jobs N] [--import module] <smoke or folder>...
//
// A folder stands for its *-smoke.mjs files, except those that drive the
// desktop app at the port they are given. Each smoke gets its own temporary folder
// and module cache. It has 10 minutes; one that fails is tried once more alone,
// and is reported as unsteady when it passes then.
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LIMIT_MS = 10 * 60_000;
const TAIL = 4000;
const targets = [];
// A smoke keeps two cores busy. With more side by side, its waits run out.
let jobs = Math.max(1, Math.floor(availableParallelism() / 2));
const preload = ['--import', new URL('./smoke-patience.mjs', import.meta.url).href];
const args = process.argv.slice(2);
while (args.length) {
  const arg = args.shift();
  if (arg === '--jobs') jobs = Number(args.shift());
  else if (arg === '--import') preload.push('--import', pathToFileURL(path.resolve(args.shift())).href);
  else targets.push(path.resolve(arg));
}
if (!targets.length || !Number.isInteger(jobs) || jobs < 1) {
  console.error('Usage: run-smokes.mjs [--jobs N] [--import module] <smoke or folder>...');
  process.exit(2);
}

const smokes = [];
for (const target of targets) {
  if (!(await stat(target)).isDirectory()) smokes.push(target);
  else for (const name of (await readdir(target)).sort()) {
    if (!name.endsWith('-smoke.mjs')) continue;
    const file = path.join(target, name);
    if (!/process\.argv\[2\]/.test(await readFile(file, 'utf8'))) smokes.push(file);
  }
}

async function run(file) {
  const temp = await mkdtemp(path.join(tmpdir(), 'smoke-'));
  const started = Date.now();
  let output = '';
  const child = spawn(process.execPath, [...preload, file], {
    cwd: path.dirname(path.dirname(file)),
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, OCUDRAW_VITE_CACHE_DIR: path.join(temp, 'vite') },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own group, so that a browser it left open ends with it.
    detached: process.platform !== 'win32',
  });
  const keep = (data) => { output = (output + data).slice(-TAIL); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const stop = () => {
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* already ended */ }
  };
  let late = false;
  const timer = setTimeout(() => { late = true; stop(); }, LIMIT_MS);
  const code = await new Promise((resolve) => {
    child.on('error', (error) => { keep(String(error)); resolve(-1); });
    child.on('exit', resolve);
  });
  clearTimeout(timer);
  stop();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  if (late) keep(`\nStopped after ${LIMIT_MS / 60_000} minutes.`);
  return { file, ok: code === 0 && !late, seconds: Math.round((Date.now() - started) / 1000), output };
}

const name = (file) => path.relative(process.cwd(), file);
const failed = [];
const queue = [...smokes];
await Promise.all(Array.from({ length: jobs }, async () => {
  while (queue.length) {
    const result = await run(queue.shift());
    console.log(`${result.ok ? 'ok    ' : 'FAILED'} ${String(result.seconds).padStart(4)} s  ${name(result.file)}`);
    if (!result.ok) failed.push(result);
  }
}));

const broken = [];
for (const first of failed) {
  const again = await run(first.file);
  if (again.ok) console.log(`\nUnsteady: ${name(first.file)} failed, then passed alone. The first run said:\n${first.output}`);
  else {
    broken.push(again);
    console.log(`\nFailed twice: ${name(first.file)}\n${again.output}`);
  }
}
console.log(`\n${smokes.length - broken.length} of ${smokes.length} smokes pass, ${failed.length - broken.length} of them on the second try.`);
process.exit(broken.length || !smokes.length ? 1 : 0);
