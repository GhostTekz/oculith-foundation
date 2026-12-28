// Inspect installed/extracted Foundation files, not just Tauri's resource map.
// Usage: node scripts/verify-foundation-package.mjs --root DIR [--artifact FILE] [--output JSON]
//        node scripts/verify-foundation-package.mjs --apk FILE [--debug-build]
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readlink, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFoundationSourceRoute } from '../js/core/foundation-source.js';
import { foundationBuildVersion } from './build-community.mjs';
import { geosFiles } from './geos-runtime.mjs';
import { fileTraces, hasBundleMarker, productDirectory, zipMembers } from './community-export-verify.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = path.resolve(project, '..');
const tauri = path.join(project, 'src-tauri');
const licenseMarker = 'notices/Oculith-Draw-LICENSE.md';
const unlistedBinary = /^ocudraw-(?!(?:community(?:-pdfium-worker)?(?:\.exe)?|community\.(?:png|svg|ico))$)/i;
// The reserved product folder name is known by its fingerprint only
// (community-export-verify.mjs), so this file names nothing it guards.
const privateExecutable = /^(?:ocudraw|oculith)-[^/]*(?:helper|engine)(?:\.exe)?$/i;

async function filesBelow(root) {
  const files = [];
  const symlinks = [];
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile()) files.push(full);
      else if (entry.isSymbolicLink()) symlinks.push(full);
      // Ordinary platform library links may be present. Do not follow them.
    }
  }
  return { files, symlinks };
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function relativeUnix(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function requireOne(files, predicate, description) {
  const matches = files.filter(predicate);
  if (matches.length !== 1) throw new Error(`Expected one ${description}; found ${matches.length}.`);
  return matches[0];
}

// An add-on's files: its program and styles, and the package folder the
// editor loads from its own resources (lib.rs bundled_edition_package_dir).
const addonFile = /^plugin\.(?:js|css|mjs)$/;

function privateAddonPath(name) {
  const parts = name.toLowerCase().split('/');
  return parts.some(productDirectory)
    || parts.includes('edition') || parts.includes('edition-package') || parts.includes('addons')
    || addonFile.test(parts.at(-1))
    || parts.some((part) => unlistedBinary.test(part) || privateExecutable.test(part));
}

// Native code: an executable or library, mostly other people's.
const nativeCode = (bytes) => bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  || bytes.subarray(0, 2).toString('latin1') === 'MZ'
  || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(bytes.length >= 4 ? bytes.readUInt32BE(0) : 0);

/**
 * Private traces in the package's file contents. Any file: a string only
 * private code holds or a machine name. The editor's own files (its
 * executables, its resource texts): a home folder or a credential (a
 * library may carry its own test keys). The editor's
 * resources other than native code and notices: a product name (libraries
 * and notices carry their own words; a compression library's symbols spell
 * one of them).
 */
export async function packageContentProblems(packageRoot, files, resources) {
  const problems = [];
  const notices = path.join(resources, 'notices') + path.sep;
  for (const file of files) {
    const name = relativeUnix(packageRoot, file);
    const bytes = await readFile(file);
    if (hasBundleMarker(bytes.toString('latin1'))) problems.push(`${name}: private marker`);
    const native = nativeCode(bytes);
    const resource = file.startsWith(resources + path.sep) && !file.startsWith(notices);
    const editor = /^ocudraw-community/i.test(path.basename(file));
    const found = fileTraces(name, bytes, {
      exempt: !resource || native, builtCode: true, homeFolders: !native || editor, secrets: !native || editor,
    });
    problems.push(...found.personal, ...found.secret, ...found.product.map((where) => `${where}: product name`));
  }
  return problems;
}

/**
 * Every reason an Android package (APK) is not a Foundation package: an
 * add-on file or folder, a source map, a string only private code holds,
 * and the content rules of packageContentProblems (the app's own native
 * library is lib/<abi>/libapp_lib.so; its resources are assets/).
 */
export function apkProblems(bytes, { debugBuild = false } = {}) {
  const problems = [];
  const members = zipMembers(bytes);
  if (!members.some(([name]) => name === 'AndroidManifest.xml')) problems.push('not an Android package');
  for (const [name, data] of members) {
    if (privateAddonPath(name)) problems.push(`${name}: private add-on file`);
    if (/\.map$/i.test(name)) problems.push(`${name}: source map`);
    if (hasBundleMarker(data.toString('latin1'))) problems.push(`${name}: private marker`);
    const native = nativeCode(data) || /\.(?:so|dex)$/i.test(name);
    const editor = /^lib\/[^/]+\/libapp_lib\.so$/.test(name);
    // The web view's debugging switch compiled into the app's library (the
    // inspector feature): a shipped build would let anything attached to
    // the device read the open drawing. A debug build has it by design.
    if (editor && !debugBuild && data.includes('setWebContentsDebuggingEnabled')) {
      problems.push(`${name}: web view debugging compiled in`);
    }
    const found = fileTraces(name, data, {
      exempt: !name.startsWith('assets/') || native, builtCode: true,
      homeFolders: !native || editor, secrets: !native || editor,
    });
    problems.push(...found.personal, ...found.secret, ...found.product.map((where) => `${where}: product name`));
  }
  return problems;
}

async function rejectResourceSymlink(resources, target, packageName) {
  let current = resources;
  for (const part of path.relative(resources, target).split(path.sep)) {
    current = path.join(current, part);
    const info = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT') throw new Error(`Missing packaged resource: ${packageName}`);
      throw error;
    });
    if (info.isSymbolicLink()) throw new Error(`Symlink in packaged resource path: ${packageName}`);
  }
}

export async function verifyFoundationPackage(root, { artifact, env = process.env, platform = process.platform } = {}) {
  const packageRoot = path.resolve(root);
  if (!(await lstat(packageRoot)).isDirectory()) throw new Error('Package root must be a directory.');
  const { files: packageFiles, symlinks } = await filesBelow(packageRoot);
  const names = [...packageFiles, ...symlinks].map((file) => relativeUnix(packageRoot, file));
  const marker = requireOne(packageFiles,
    (file) => relativeUnix(packageRoot, file).endsWith(`/${licenseMarker}`)
      || relativeUnix(packageRoot, file) === licenseMarker,
    'Foundation license in the installed resources');
  const resources = path.dirname(path.dirname(marker));
  const resourcesRelative = relativeUnix(packageRoot, resources);

  for (const name of names) {
    if (privateAddonPath(name)) {
      throw new Error(`Private add-on file in Foundation package: ${name}`);
    }
  }
  for (const link of symlinks) {
    const name = relativeUnix(packageRoot, link);
    const target = (await readlink(link)).split(path.sep).join('/');
    if (/(?:^|\/)notices(?:\/|$)/.test(name) || /(?:^|\/)plugin\.(?:js|css)$/.test(name)
        || privateAddonPath(target)) {
      throw new Error(`Suspicious symlink in Foundation package: ${name}`);
    }
  }
  const content = await packageContentProblems(packageRoot, packageFiles, resources);
  if (content.length) throw new Error(`Private trace in Foundation package:\n${content.slice(0, 50).join('\n')}`);
  requireOne(packageFiles, (file) => /^(?:ocudraw-community(?:\.exe)?)$/i.test(path.basename(file)),
    'Foundation executable');
  requireOne(packageFiles, (file) => /^(?:ocudraw-community-pdfium-worker(?:\.exe)?)$/i.test(path.basename(file)),
    'Foundation PDFium worker');

  // GEOS is LGPL: its own files, in their folder, where a user can replace them.
  for (const name of ['README.md', ...geosFiles(platform).names]) {
    const packageName = `geos/${name}`;
    const target = path.join(resources, 'geos', name);
    await rejectResourceSymlink(resources, target, packageName);
    if (!(await lstat(target)).isFile()) throw new Error(`Invalid packaged GEOS file: ${packageName}`);
  }

  const routeName = 'source/foundation-source.json';
  const routeFile = path.join(resources, ...routeName.split('/'));
  await rejectResourceSymlink(resources, routeFile, routeName);
  const route = parseFoundationSourceRoute(JSON.parse(await readFile(routeFile, 'utf8')));
  if (!route) throw new Error('Installed Foundation source route is invalid.');
  // A release's packages carry its own version (OCUDRAW_RELEASE_VERSION).
  const version = foundationBuildVersion(JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8')).version, env);
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
  const sourceTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'],
    { cwd: repository, encoding: 'utf8' }).trim();
  if (route.version !== version || route.commit !== sourceCommit || route.tree !== sourceTree) {
    throw new Error('Installed Foundation source route differs from the auditing checkout.');
  }

  const config = JSON.parse(await readFile(path.join(tauri, 'tauri.conf.json'), 'utf8'));
  let notices = 0;
  for (const [source, destination] of Object.entries(config.bundle.resources)) {
    if (!destination.startsWith('notices/')) continue;
    const sourcePath = path.resolve(tauri, source);
    const sourceInfo = await lstat(sourcePath);
    const sourceFiles = sourceInfo.isDirectory() ? (await filesBelow(sourcePath)).files : [sourcePath];
    for (const sourceFile of sourceFiles) {
      const relative = sourceInfo.isDirectory() ? relativeUnix(sourcePath, sourceFile) : '';
      const packageName = relative ? `${destination}/${relative}` : destination;
      const target = path.join(resources, ...packageName.split('/'));
      await rejectResourceSymlink(resources, target, packageName);
      const targetInfo = await lstat(target).catch((error) => {
        if (error.code === 'ENOENT') throw new Error(`Missing packaged notice: ${packageName}`);
        throw error;
      });
      if (!targetInfo.isFile() || targetInfo.isSymbolicLink()) {
        throw new Error(`Invalid packaged notice: ${packageName}`);
      }
      if (await sha256(sourceFile) !== await sha256(target)) {
        throw new Error(`Packaged notice differs from source: ${packageName}`);
      }
      notices += 1;
    }
  }
  if (!notices) throw new Error('No Foundation notice resources were checked.');

  return {
    product: 'Oculith Draw Foundation', version, sourceCommit, sourceTree,
    sourceArchiveUrl: route.sourceArchive,
    resources: resourcesRelative, noticeFilesChecked: notices,
    ...(artifact ? { artifactSha256: await sha256(path.resolve(artifact)) } : {}),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    let root;
    let artifact;
    let output;
    if (args[0] === '--apk') {
      const debugBuild = args[2] === '--debug-build';
      if (args.length !== 2 && !(args.length === 3 && debugBuild)) throw new Error('Usage: node scripts/verify-foundation-package.mjs --apk FILE [--debug-build]');
      const problems = apkProblems(await readFile(path.resolve(args[1])), { debugBuild });
      if (problems.length) throw new Error(`Not a Foundation package: ${args[1]}\n${problems.slice(0, 50).join('\n')}`);
      process.stdout.write(`Verified the Android package ${args[1]}.\n`);
      process.exit(0);
    }
    for (let index = 0; index < args.length; index += 2) {
      if (args[index] === '--root') root = args[index + 1];
      else if (args[index] === '--artifact') artifact = args[index + 1];
      else if (args[index] === '--output') output = args[index + 1];
      else throw new Error(`Unknown option: ${args[index]}`);
      if (!args[index + 1]) throw new Error(`Missing value for ${args[index]}`);
    }
    if (!root) throw new Error('--root is required.');
    const receipt = `${JSON.stringify(await verifyFoundationPackage(root, { artifact }), null, 2)}\n`;
    if (output) await writeFile(path.resolve(output), receipt, { flag: 'wx' });
    process.stdout.write(receipt);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
