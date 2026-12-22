import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = path.resolve(projectDir, '..');
const installer = path.join(projectDir, 'scripts', 'install-rust-toolchain.sh');

// Every workflow this repository runs, and the Foundation ones it publishes.
async function workflowFiles() {
  const own = (await readdir(path.join(repoDir, '.github', 'workflows')))
    .filter((name) => name.endsWith('.yml'))
    .map((name) => path.join('.github', 'workflows', name));
  const published = (await readdir(path.join(repoDir, 'docs')))
    .filter((name) => /^foundation-.*\.yml$/.test(name))
    .map((name) => path.join('docs', name));
  return [...own, ...published];
}

test('no workflow holds a password or key as a literal value', async () => {
  for (const file of await workflowFiles()) {
    const text = await readFile(path.join(repoDir, file), 'utf8');
    for (const [line, key, value] of text.matchAll(/^\s*([A-Z0-9_]*(?:PASSWORD|PRIVATE_KEY|SECRET)[A-Z0-9_]*):\s*(.+)$/gm)) {
      assert.match(value.trim(), /^\$\{\{.*secrets\.[A-Z0-9_]+.*\}\}$/, `${file}: ${key} must come from a secret: ${line.trim()}`);
    }
  }
});

test('every Rust install in CI goes through the retrying installer', async () => {
  for (const file of await workflowFiles()) {
    const text = await readFile(path.join(repoDir, file), 'utf8');
    assert.doesNotMatch(text, /dtolnay\/rust-toolchain/, `${file} still installs Rust with an action that retries checksum errors only`);
    assert.doesNotMatch(text, /run:\s*rustup (target add|toolchain install)/, `${file} runs rustup without the retry`);
  }
});

async function fakeRustup(dir, failures, message) {
  const bin = path.join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  const rustup = path.join(bin, 'rustup');
  await writeFile(rustup, `#!/bin/sh
echo "$*" >> "${dir}/calls"
if [ "$1" = toolchain ]; then
  n=$(cat "${dir}/count" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${dir}/count"
  if [ $n -le ${failures} ]; then echo "${message}" >&2; exit 1; fi
fi
exit 0
`);
  const rustc = path.join(bin, 'rustc');
  await writeFile(rustc, '#!/bin/sh\necho "rustc 1.99.0 (fake)"\n');
  await chmod(rustup, 0o755);
  await chmod(rustc, 0o755);
  return bin;
}

async function runInstaller(failures, message, delays = '0 0 0') {
  const dir = await mkdtemp(path.join(tmpdir(), 'rust-install-'));
  try {
    const bin = await fakeRustup(dir, failures, message);
    const githubEnv = path.join(dir, 'github-env');
    await writeFile(githubEnv, '');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUST_INSTALL_DELAYS: delays,
      GITHUB_ENV: githubEnv, RUNNER_TEMP: dir, RUNNER_OS: 'Linux' };
    delete env.CARGO_INCREMENTAL;
    delete env.CARGO_TERM_COLOR;
    const result = spawnSync('bash', [installer, 'stable', '--target', 'aarch64-linux-android'], { env, encoding: 'utf8' });
    const calls = (await readFile(path.join(dir, 'calls'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
    return { status: result.status, stderr: result.stderr, calls, githubEnv: await readFile(githubEnv, 'utf8') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const unix = { skip: process.platform === 'win32' ? 'the fake rustup is a POSIX shell script' : false };
const dnsError = "error: could not download file from 'https://static.rust-lang.org/dist/channel-rust-stable.toml.sha256': error sending request: dns error";

test('a channel download failure is retried until the install succeeds', unix, async () => {
  const run = await runInstaller(2, dnsError);
  assert.equal(run.status, 0, run.stderr);
  const installs = run.calls.filter((call) => call.startsWith('toolchain install'));
  assert.equal(installs.length, 3);
  assert.equal(installs[0], 'toolchain install stable --target aarch64-linux-android --profile minimal --no-self-update');
  assert.ok(run.calls.includes('default stable'));
  assert.match(run.stderr, /retrying in 0 s/);
  assert.match(run.githubEnv, /^CARGO_INCREMENTAL=0$/m);
  assert.match(run.githubEnv, /^CARGO_TERM_COLOR=always$/m);
});

test('the download retry is bounded', unix, async () => {
  const run = await runInstaller(99, dnsError, '0 0');
  assert.equal(run.status, 1);
  assert.equal(run.calls.filter((call) => call.startsWith('toolchain install')).length, 3);
  assert.ok(!run.calls.includes('default stable'));
  assert.match(run.stderr, /after 3 attempts/);
});

test('a failure that is not a download is not retried', unix, async () => {
  const run = await runInstaller(99, "error: invalid toolchain name: 'stabel'");
  assert.equal(run.status, 1);
  assert.equal(run.calls.filter((call) => call.startsWith('toolchain install')).length, 1);
  assert.match(run.stderr, /not a download failure/);
});

test('the default waits back off and stay under eight minutes', async () => {
  const text = await readFile(installer, 'utf8');
  const delays = text.match(/RUST_INSTALL_DELAYS:-([0-9 ]+)\}/)[1].trim().split(/\s+/).map(Number);
  for (let i = 1; i < delays.length; i += 1) assert.ok(delays[i] > delays[i - 1]);
  assert.ok(delays.reduce((sum, value) => sum + value, 0) < 8 * 60);
});
