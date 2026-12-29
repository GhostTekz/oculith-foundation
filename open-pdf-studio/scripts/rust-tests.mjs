// Runs the Rust tests of the workspace crates, one crate at a time, and makes
// the cases that used to pass without checking anything fail or show up:
//
// - the PDFium library the worker and CAD tests load must be present (without
//   it those tests print "Skipping" and pass);
// - open-pdf-geos runs against the GEOS in GEOS_PREFIX; without one the run
//   fails unless --geos=skip is given, and then it says so;
// - every test file under <crate>/tests/ either runs or is listed in
//   rust-test-exceptions.txt with a reason;
// - a listed known-failing test is run on its own and must still fail.
//
// Usage: node scripts/rust-tests.mjs [--app] [--geos=require|skip] [--only=<package>,...]
//   --app   also test the desktop shell crate (needs the GUI build libraries,
//           a built dist/ and takes much longer to compile)
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const EXCEPTIONS = path.join(here, 'rust-test-exceptions.txt');

// Package name -> directory, in the order they run (cheapest first).
export const CRATES = [
  ['ocg-render-copy', 'ocg-render-copy'],
  ['open-pdf-geos', 'open-pdf-geos'],
  ['open-pdf-render', 'open-pdf-render'],
  ['open-pdf-cad', 'open-pdf-cad'],
  ['pdfium-worker', 'pdfium-worker'],
];
export const APP_CRATE = ['open-pdf-studio', 'open-pdf-studio/src-tauri'];

export function platformName(platform = process.platform) {
  return platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux';
}

export function parseExceptions(text, platform = platformName()) {
  const entries = [];
  text.split(/\r?\n/u).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const [kind, os, pkg, test, ...reason] = line.split(/\s+/u);
    const where = `rust-test-exceptions.txt:${index + 1}`;
    if (!['known-failing', 'private-input'].includes(kind)) throw new Error(`${where}: unknown kind "${kind}"`);
    if (!['linux', 'windows', 'macos', 'all'].includes(os)) throw new Error(`${where}: unknown platform "${os}"`);
    if (!pkg || !test) throw new Error(`${where}: package and test are required`);
    if (!reason.length) throw new Error(`${where}: a reason is required`);
    if (os === 'all' || os === platform) entries.push({ kind, pkg, test, reason: reason.join(' ') });
  });
  return entries;
}

// The test files of a crate split into the ones to run and the ones listed as
// needing an input that is not in the repository. A listed file that does not
// exist is an error, so the list cannot go stale.
export function splitTestTargets(files, privateInput) {
  const names = files.filter((f) => f.endsWith('.rs')).map((f) => f.slice(0, -3)).sort();
  const stale = privateInput.filter((name) => !names.includes(name));
  if (stale.length) throw new Error(`rust-test-exceptions.txt lists test files that do not exist: ${stale.join(', ')}`);
  return { run: names.filter((n) => !privateInput.includes(n)), held: names.filter((n) => privateInput.includes(n)) };
}

function pdfiumLibrary() {
  if (process.env.OPDS_PDFIUM_LIB) return process.env.OPDS_PDFIUM_LIB;
  const [dir, file] = process.platform === 'win32'
    ? [process.arch === 'arm64' ? 'win-arm64' : 'win-x64', 'pdfium.dll']
    : process.platform === 'darwin' ? ['macos-universal', 'libpdfium.dylib'] : ['linux-x64', 'libpdfium.so'];
  return path.join(repo, 'open-pdf-studio/src-tauri/binaries', dir, file);
}

const annotate = (level, message) => console.log(process.env.GITHUB_ACTIONS ? `::${level}::${message}` : `${level.toUpperCase()}: ${message}`);

function cargo(args, env = {}) {
  console.log(`\n$ cargo ${args.join(' ')}`);
  const started = Date.now();
  const result = spawnSync('cargo', args, { cwd: repo, stdio: 'inherit', env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  console.log(`(${Math.round((Date.now() - started) / 1000)} s)`);
  return result.status === 0;
}

function main() {
  const args = process.argv.slice(2);
  const withApp = args.includes('--app');
  const geosMode = (args.find((a) => a.startsWith('--geos=')) || '--geos=require').slice(7);
  const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
  const exceptions = parseExceptions(readFileSync(EXCEPTIONS, 'utf8'));
  const failures = [];
  const notes = [];

  const pdfium = pdfiumLibrary();
  if (!existsSync(pdfium)) {
    console.error(`The PDFium library is missing: ${pdfium}\nWithout it the worker and CAD tests pass without checking anything. Set OPDS_PDFIUM_LIB or run npm run prepare:native-runtime.`);
    process.exit(1);
  }
  // open-pdf-cad: a missing PDFium is an error, not a printed line.
  const env = { OPDS_PDFIUM_VERPLICHT: '1' };

  let crates = withApp ? [...CRATES, APP_CRATE] : [...CRATES];
  if (only.length) crates = crates.filter(([pkg]) => only.includes(pkg));
  if (crates.some(([pkg]) => pkg === 'open-pdf-geos') && !process.env.GEOS_PREFIX) {
    if (geosMode !== 'skip') {
      console.error('GEOS_PREFIX is not set, so the page-geometry tests (open-pdf-geos) cannot run. Build the library with node scripts/geos-runtime.mjs --prefix DIR, or pass --geos=skip to leave them out.');
      process.exit(1);
    }
    crates = crates.filter(([pkg]) => pkg !== 'open-pdf-geos');
    notes.push('open-pdf-geos: NOT RUN (--geos=skip, no GEOS_PREFIX); the page-geometry tests checked nothing');
  }

  for (const [pkg, dir] of crates) {
    const mine = exceptions.filter((e) => e.pkg === pkg);
    const knownFailing = mine.filter((e) => e.kind === 'known-failing');
    const privateInput = mine.filter((e) => e.kind === 'private-input').map((e) => e.test);
    const testsDir = path.join(repo, dir, 'tests');
    const files = existsSync(testsDir) ? readdirSync(testsDir) : [];
    const { run, held } = splitTestTargets(files, privateInput);

    // Everything compiles, the held files included: a test that no longer
    // builds is a fault whether or not it can run here.
    if (!cargo(['test', '--locked', '--no-run', '-p', pkg], env)) {
      failures.push(`${pkg}: the tests do not compile`);
      continue;
    }
    const selection = held.length ? ['--lib', '--bins', ...run.flatMap((name) => ['--test', name])] : [];
    const skips = knownFailing.flatMap((e) => ['--skip', e.test]);
    if (!cargo(['test', '--locked', '--no-fail-fast', '-p', pkg, ...selection, '--', ...skips], env)) {
      failures.push(`${pkg}: tests failed`);
    }
    if (held.length) notes.push(`${pkg}: ${held.length} test files NOT RUN, they need an input that is not in the repository (${held.join(', ')})`);
    for (const entry of knownFailing) {
      if (cargo(['test', '--locked', '-p', pkg, ...selection, '--', '--exact', entry.test], env)) {
        failures.push(`${pkg}: ${entry.test} is listed as known-failing but passes or no longer exists; remove it from rust-test-exceptions.txt`);
      } else {
        notes.push(`${pkg}: KNOWN FAILING ${entry.test} (${entry.reason})`);
      }
    }
  }

  console.log('\nRust tests: summary');
  for (const note of notes) annotate('warning', note);
  for (const failure of failures) annotate('error', failure);
  if (!failures.length) console.log(`All ${crates.length} crates passed${notes.length ? ', with the exceptions above' : ''}.`);
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
