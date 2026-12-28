import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GEOS_RUNTIME, downloadSource, geosCmakeOptions, geosFiles, isGeosReady } from './geos-runtime.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFile(path.join(project, name), 'utf8');

test('the source is accepted only with the pinned checksum, from any of the addresses', async () => {
  const good = Buffer.from('source');
  const sha256 = createHash('sha256').update(good).digest('hex');
  const answer = (bytes, ok = true) => ({ ok, status: ok ? 200 : 503, arrayBuffer: async () => bytes });
  const asked = [];
  const get = async (url) => { asked.push(url); return url === 'b' ? answer(good) : answer(good, false); };
  assert.deepEqual(await downloadSource(['a', 'b'], sha256, get), good);
  assert.deepEqual(asked, ['a', 'b']);
  await assert.rejects(downloadSource(['a'], sha256, async () => answer(Buffer.from('changed'))), /checksum mismatch/);
  await assert.rejects(downloadSource(['a'], sha256, async () => { throw new Error('offline'); }), /offline/);
  for (const url of GEOS_RUNTIME.urls) assert.match(url, /^https:/);
});

test('a kept build is reused only for the same release, options and platform, with both files present', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'geos-ready-'));
  try {
    const linux = { platform: 'linux', arch: 'x64' };
    const { version, sha256, recipe } = GEOS_RUNTIME;
    const stamp = { version, sha256, recipe, platform: 'linux', arch: 'x64' };
    assert.equal(await isGeosReady(folder, linux), false);
    await writeFile(path.join(folder, 'geos-build.json'), `${JSON.stringify(stamp)}\n`);
    assert.equal(await isGeosReady(folder, linux), false, 'no libraries');
    for (const name of geosFiles('linux').names) await writeFile(path.join(folder, name), 'library');
    assert.equal(await isGeosReady(folder, linux), true);
    assert.equal(await isGeosReady(folder, { platform: 'linux', arch: 'arm64' }), false);
    await writeFile(path.join(folder, 'geos-build.json'), JSON.stringify({ ...stamp, recipe: 0 }));
    assert.equal(await isGeosReady(folder, linux), false);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('GEOS is always built as shared libraries that find each other in their own folder', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    assert.ok(geosCmakeOptions(platform, 'x64', {}).includes('-DBUILD_SHARED_LIBS=ON'), platform);
    assert.equal(geosFiles(platform).names.length, 2);
  }
  assert.ok(geosCmakeOptions('linux').includes('-DCMAKE_INSTALL_RPATH=$ORIGIN'));
  assert.ok(geosCmakeOptions('darwin').includes('-DCMAKE_INSTALL_RPATH=@loader_path'));
  assert.ok(geosCmakeOptions('win32', 'arm64', {}).join(' ').includes('-A ARM64'));
  assert.ok(!geosCmakeOptions('win32', 'x64', { CMAKE_GENERATOR: 'Ninja' }).includes('-A'));
});

test('the desktop app is built with GEOS, carries it in its own folder, and the tablet app does not', async () => {
  const cargo = await read('src-tauri/Cargo.toml');
  assert.match(cargo, /^default = \["geos"\]$/m);
  assert.match(cargo, /^geos = \["dep:open-pdf-geos"\]$/m);
  const base = JSON.parse(await read('src-tauri/tauri.conf.json'));
  assert.equal(base.bundle.resources['binaries/geos'], 'geos');
  for (const platform of ['linux', 'windows', 'macos', 'community']) {
    const resources = JSON.parse(await read(`src-tauri/tauri.${platform}.conf.json`)).bundle.resources;
    assert.equal(resources['binaries/geos'], undefined, `${platform} keeps the base entry`);
  }
  assert.equal(JSON.parse(await read('src-tauri/tauri.android.conf.json')).bundle.resources['binaries/geos'], null);
  const { scripts } = JSON.parse(await read('package.json'));
  assert.equal(scripts['prepare:geos'], 'node scripts/geos-runtime.mjs');
  assert.match(scripts.prebuild, /npm run prepare:geos &&/, 'an installer build stops when GEOS cannot be built');
  // It compiles for minutes, longer than `tauri dev` waits for the page.
  assert.doesNotMatch(scripts.predev, /geos/);
  // Loaded at run time, so nothing of GEOS is linked into the program.
  const crate = await readFile(path.join(project, '../open-pdf-geos/src/lib.rs'), 'utf8');
  assert.doesNotMatch(crate, /#\[link|extern "C" \{/);
  for (const name of geosFiles().names) {
    const readme = await read('src-tauri/binaries/geos/README.md');
    assert.ok(readme.includes(name), name);
  }
});
