// retry-bundle.sh: a bundling download that fails is tried again; anything
// else ends at once with its own exit code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./retry-bundle.sh', import.meta.url));

/** Runs the script on a build that prints `output` and exits with `code` until its `failures` are used up. */
function run({ output, code = 1, failures = Infinity }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'retry-bundle-'));
  try {
    const count = path.join(dir, 'count');
    const build = path.join(dir, 'build.mjs');
    writeFileSync(count, '0');
    writeFileSync(build, `import { readFileSync, writeFileSync } from 'node:fs';
const n = Number(readFileSync(${JSON.stringify(count)}, 'utf8')) + 1;
writeFileSync(${JSON.stringify(count)}, String(n));
if (n > ${failures === Infinity ? 1e9 : failures}) { console.log('built'); process.exit(0); }
console.error(${JSON.stringify(output)});
process.exit(${code});
`);
    const result = spawnSync('bash', [script, process.execPath, build], { encoding: 'utf8', env: { ...process.env, RETRY_BUNDLE_WAIT: '0' } });
    return { status: result.status, runs: Number(readFileSync(count, 'utf8')), output: result.stdout };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const skip = process.platform === 'win32' ? 'the runner\'s own bash is not a test dependency on Windows' : false;

test('a bundling tool that could not be downloaded is tried again', { skip }, () => {
  for (const reason of ['http status: 503', 'io: Connection reset by peer (os error 104)', 'https://x: Dns Failed: failed to lookup address information']) {
    const r = run({ output: `failed to bundle project \`${reason}\``, failures: 1 });
    assert.deepEqual([r.status, r.runs], [0, 2], reason);
    assert.match(r.output, /::warning::Bundling failed on a download \(attempt 1 of 3\)/);
  }
});

test('it stops after three attempts, with the build\'s own exit code', { skip }, () => {
  const r = run({ output: 'failed to bundle project `http status: 503`', code: 7 });
  assert.deepEqual([r.status, r.runs], [7, 3]);
});

test('a compile error, a refused file or another bundling fault is not tried again', { skip }, () => {
  for (const output of ['error[E0308]: mismatched types', 'http status: 503', 'failed to bundle project `http status: 404`', 'failed to bundle project: No such file or directory']) {
    const r = run({ output, code: 101 });
    assert.deepEqual([r.status, r.runs], [101, 1], output);
  }
});
