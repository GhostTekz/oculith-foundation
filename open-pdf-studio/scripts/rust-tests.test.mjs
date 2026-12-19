import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { CRATES, APP_CRATE, parseExceptions, splitTestTargets } from './rust-tests.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));

test('an exception needs a known kind, a platform, a test and a reason', () => {
  assert.deepEqual(parseExceptions('# note\n\nknown-failing linux a-crate some::test  it is broken\n', 'linux'),
    [{ kind: 'known-failing', pkg: 'a-crate', test: 'some::test', reason: 'it is broken' }]);
  assert.deepEqual(parseExceptions('known-failing linux a-crate some::test broken\n', 'windows'), [], 'another platform');
  assert.equal(parseExceptions('private-input all a-crate file_name no fixture\n', 'macos').length, 1);
  assert.throws(() => parseExceptions('ignored linux a-crate some::test broken\n'), /unknown kind/);
  assert.throws(() => parseExceptions('known-failing bsd a-crate some::test broken\n'), /unknown platform/);
  assert.throws(() => parseExceptions('known-failing linux a-crate some::test\n'), /reason is required/);
});

test('a test file runs unless it is listed, and a listed file must exist', () => {
  assert.deepEqual(splitTestTargets(['b.rs', 'a.rs', 'support', 'held.rs'], ['held']), { run: ['a', 'b'], held: ['held'] });
  assert.throws(() => splitTestTargets(['a.rs'], ['gone']), /do not exist: gone/);
});

test('the exception list names crates and test files of this workspace', async () => {
  const dirs = new Map([...CRATES, APP_CRATE]);
  for (const platform of ['linux', 'windows', 'macos']) {
    const entries = parseExceptions(await readFile(new URL('./rust-test-exceptions.txt', import.meta.url), 'utf8'), platform);
    for (const entry of entries) assert.ok(dirs.has(entry.pkg), `${entry.pkg} is a workspace crate`);
    for (const [pkg, dir] of dirs) {
      const held = entries.filter((e) => e.pkg === pkg && e.kind === 'private-input').map((e) => e.test);
      if (held.length) splitTestTargets(await readdir(path.join(repo, dir, 'tests')), held);
    }
  }
});

test('every workspace member is tested', async () => {
  const manifest = await readFile(path.join(repo, 'Cargo.toml'), 'utf8');
  const members = [...manifest.match(/members\s*=\s*\[([^\]]*)\]/u)[1].matchAll(/"([^"]+)"/gu)].map((m) => m[1]).sort();
  assert.deepEqual([...CRATES, APP_CRATE].map(([, dir]) => dir).sort(), members);
});
