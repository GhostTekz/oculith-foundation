// A Solid computation (memo, effect) made outside any root is never
// disposed, and Solid's development build says so in the console on every
// start ("computations created outside a `createRoot` or `render` will never
// be disposed"). The stores that keep one for the life of the app make it
// inside a createRoot of their own. Two checks: modules that had one load
// (and the cursor starts) without the warning, under Solid's development
// build in a separate process; and no module of js/ declares a computation
// at its top level outside a root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const js = path.resolve(here, '../..');
const app = path.resolve(js, '..');

// symbolStore.js reads its pictures through the bundler (import.meta.glob): the scan below covers it.
const MODULES = ['solid/stores/visualSearchStore.js', 'solid/stores/quantitiesStore.js', 'ui/cursor.js'];

test('the stores and the cursor make no computation outside a root (Solid development build)', () => {
  const hooks = pathToFileURL(path.join(js, 'core/app-test-hooks.mjs')).href;
  const code = `
    import { register } from 'node:module';
    register(${JSON.stringify(hooks)});
    const { installeerBrowserStubs } = await import(${JSON.stringify(hooks)});
    installeerBrowserStubs();
    // The cursor's effect marks the page body: a bare one is enough here.
    if (!document.body) document.body = { classList: { toggle() {} } };
    const warned = [];
    const warn = console.warn;
    console.warn = (...args) => { const text = args.map(String).join(' '); if (/createRoot/.test(text)) warned.push(text); else warn(...args); };
    const loaded = [];
    for (const m of ${JSON.stringify(MODULES)}) {
      const before = warned.length;
      const mod = await import(${JSON.stringify(pathToFileURL(js).href + '/')} + m);
      if (typeof mod.initCursor === 'function') mod.initCursor();
      loaded.push([m, warned.length - before]);
    }
    process.stdout.write(JSON.stringify(loaded));
  `;
  const run = spawnSync(process.execPath, ['--conditions=development', '--no-warnings', '--input-type=module', '-e', code], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const loaded = JSON.parse(run.stdout.trim().split('\n').at(-1));
  assert.deepEqual(loaded, MODULES.map((m) => [m, 0]));
});

const COMPUTATION = /^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*create(?:Memo|Effect|Computed|RenderEffect|Selector|Resource|Deferred)\s*\(|^create(?:Memo|Effect|Computed|RenderEffect)\s*\(/;

test('no module of js/ declares a computation at its top level outside a root', () => {
  const offenders = [];
  for (const file of readdirSync(js, { recursive: true })) {
    if (!/\.(js|ts|jsx|tsx)$/.test(file) || /\.test\./.test(file)) continue;
    const lines = readFileSync(path.join(js, file), 'utf8').split('\n');
    lines.forEach((line, k) => { if (COMPUTATION.test(line)) offenders.push(`${file.split(path.sep).join('/')}:${k + 1}`); });
  }
  assert.deepEqual(offenders, []);
});

// A component prop given as an expression (`a && b()`, `a ? b : c`) is compiled to a getter that makes a new
// computation each time the prop is read. Panels read `panelVisible` after an await and in timers, outside any
// root, so the host hands it a memo's value: a plain call, made once.
test('panels get panelVisible as a plain value or call, never as an expression read anew each time', () => {
  const offenders = [];
  for (const file of readdirSync(js, { recursive: true })) {
    if (!/\.(jsx|tsx)$/.test(file)) continue;
    const text = readFileSync(path.join(js, file), 'utf8');
    for (const m of text.matchAll(/panelVisible=\{([^}]*)\}/g)) {
      if (!/^\s*(?:true|false|[\w$.]+\(\))\s*$/.test(m[1])) offenders.push(`${file.split(path.sep).join('/')}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});
