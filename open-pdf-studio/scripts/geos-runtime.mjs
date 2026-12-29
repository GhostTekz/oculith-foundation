// The GEOS shared library the desktop app loads (docs/BUILDING.md, "GEOS
// geometry"): the pinned release, built from its unmodified source into
// src-tauri/binaries/geos/, which the installers carry as the folder geos/.
//
// Usage: node scripts/geos-runtime.mjs                  build what the app ships
//        node scripts/geos-runtime.mjs --prefix DIR     install into DIR (GEOS_PREFIX for the Rust tests)
// Does nothing when the folder already holds this build.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const GEOS_RUNTIME = Object.freeze({
  version: '3.14.1',
  sha256: '3c20919cda9a505db07b5216baa980bacdaa0702da715b43f176fb07eff7e716',
  urls: Object.freeze([
    'https://github.com/libgeos/geos/releases/download/3.14.1/geos-3.14.1.tar.bz2',
    'https://download.osgeo.org/geos/geos-3.14.1.tar.bz2',
  ]),
  // Raise it when the build options below change, so a kept build is redone.
  recipe: 1,
});

export const GEOS_FOLDER = path.join(project, 'src-tauri', 'binaries', 'geos');

/** The files the app needs, C interface first, and the prefix folder they are installed in. */
export function geosFiles(platform = process.platform) {
  if (platform === 'win32') return { folder: 'bin', names: ['geos_c.dll', 'geos.dll'] };
  if (platform === 'darwin') return { folder: 'lib', names: ['libgeos_c.1.dylib', 'libgeos.3.14.1.dylib'] };
  return { folder: 'lib', names: ['libgeos_c.so.1', 'libgeos.so.3.14.1'] };
}

/** The CMake options for one platform. Each library finds the other beside itself. */
export function geosCmakeOptions(platform = process.platform, arch = process.arch, env = process.env) {
  const options = ['-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_LIBDIR=lib', '-DBUILD_SHARED_LIBS=ON',
    '-DBUILD_TESTING=OFF', '-DBUILD_DOCUMENTATION=OFF', '-DBUILD_GEOSOP=OFF'];
  if (platform === 'win32') {
    // The C runtime inside the two files, so the app needs no redistributable.
    options.push('-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded');
    if (!env.CMAKE_GENERATOR) options.push('-A', arch === 'arm64' ? 'ARM64' : 'x64');
  } else if (platform === 'darwin') {
    options.push('-DCMAKE_INSTALL_RPATH=@loader_path', '-DCMAKE_OSX_ARCHITECTURES=arm64;x86_64',
      '-DCMAKE_OSX_DEPLOYMENT_TARGET=10.15');
  } else {
    options.push('-DCMAKE_INSTALL_RPATH=$ORIGIN');
  }
  return options;
}

function stampOf(platform, arch) {
  const { version, sha256, recipe } = GEOS_RUNTIME;
  return JSON.stringify({ version, sha256, recipe, platform, arch: platform === 'darwin' ? 'universal' : arch });
}

/** Whether `folder` holds this build: its stamp and both libraries. */
export async function isGeosReady(folder, { platform = process.platform, arch = process.arch, stampFolder = folder } = {}) {
  try {
    if ((await readFile(path.join(stampFolder, 'geos-build.json'), 'utf8')).trim() !== stampOf(platform, arch)) return false;
    for (const name of geosFiles(platform).names) await readFile(path.join(folder, name));
    return true;
  } catch {
    return false;
  }
}

/** The source archive, from the first address that gives the pinned file. */
export async function downloadSource(urls = GEOS_RUNTIME.urls, sha256 = GEOS_RUNTIME.sha256, get = fetch) {
  const problems = [];
  for (const url of [...urls, ...urls]) {
    try {
      const response = await get(url, { redirect: 'follow' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const actual = createHash('sha256').update(bytes).digest('hex');
      if (actual !== sha256) throw new Error(`checksum mismatch: expected ${sha256}, received ${actual}`);
      return bytes;
    } catch (error) {
      problems.push(`${url}: ${error.cause?.message || error.message}`);
    }
  }
  throw new Error(`GEOS source not downloaded.\n${problems.join('\n')}`);
}

function cmake(args, cwd) {
  const result = spawnSync('cmake', args, { cwd, stdio: 'inherit' });
  if (result.error) throw new Error(`cmake could not be started (${result.error.message}). Install CMake and a C++ compiler.`);
  if (result.status !== 0) throw new Error(`cmake ${args[0]} failed (${result.status ?? result.signal}).`);
}

/** Builds GEOS and installs it into `prefix`. */
async function buildInto(prefix) {
  const work = await mkdtemp(path.join(os.tmpdir(), 'geos-build-'));
  try {
    console.log(`GEOS ${GEOS_RUNTIME.version}: building from source...`);
    await writeFile(path.join(work, 'geos.tar.bz2'), await downloadSource());
    // CMake unpacks bzip2 on every platform; Windows' own tar may not.
    cmake(['-E', 'tar', 'xjf', 'geos.tar.bz2'], work);
    cmake(['-S', `geos-${GEOS_RUNTIME.version}`, '-B', 'build', `-DCMAKE_INSTALL_PREFIX=${prefix}`, ...geosCmakeOptions()], work);
    cmake(['--build', 'build', '--config', 'Release', '--parallel', String(os.availableParallelism())], work);
    cmake(['--install', 'build', '--config', 'Release', '--strip'], work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function prepareGeos({ prefix = null } = {}) {
  const files = geosFiles();
  const stamp = `${stampOf(process.platform, process.arch)}\n`;
  if (prefix) {
    const target = path.resolve(prefix);
    if (await isGeosReady(path.join(target, files.folder), { stampFolder: target })) {
      console.log(`GEOS ${GEOS_RUNTIME.version} is already in ${target}`);
      return;
    }
    await mkdir(target, { recursive: true });
    await buildInto(target);
    for (const name of files.names) await readFile(path.join(target, files.folder, name));
    await writeFile(path.join(target, 'geos-build.json'), stamp);
    return;
  }
  if (await isGeosReady(GEOS_FOLDER)) {
    console.log(`GEOS ${GEOS_RUNTIME.version} is ready.`);
    return;
  }
  const staging = await mkdtemp(path.join(os.tmpdir(), 'geos-install-'));
  try {
    await buildInto(staging);
    await mkdir(GEOS_FOLDER, { recursive: true });
    await rm(path.join(GEOS_FOLDER, 'geos-build.json'), { force: true });
    // Only the two libraries: no headers, no links.
    for (const name of files.names) await copyFile(path.join(staging, files.folder, name), path.join(GEOS_FOLDER, name));
    await writeFile(path.join(GEOS_FOLDER, 'geos-build.json'), stamp);
    console.log(`GEOS ${GEOS_RUNTIME.version}: installed in ${path.relative(project, GEOS_FOLDER)}`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--prefix');
  const prefix = at === -1 ? null : args[at + 1];
  if (at !== -1 && !prefix) {
    console.error('--prefix needs a folder.');
    process.exitCode = 1;
  } else {
    await prepareGeos({ prefix }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}
