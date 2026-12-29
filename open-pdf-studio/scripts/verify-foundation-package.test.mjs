import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { geosFiles } from './geos-runtime.mjs';
import { verifyFoundationPackage } from './verify-foundation-package.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauri = path.join(project, 'src-tauri');

test('extracted Foundation package carries exact notices and no private add-on files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'foundation-package-audit-'));
  const resources = path.join(root, 'usr', 'lib', 'ocudraw-community');
  try {
    const config = (await import('../src-tauri/tauri.conf.json', { with: { type: 'json' } })).default;
    for (const [source, destination] of Object.entries(config.bundle.resources)) {
      if (!destination.startsWith('notices/')) continue;
      const target = path.join(resources, destination);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(path.resolve(tauri, source), target, { recursive: true });
    }
    const bin = path.join(root, 'usr', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, 'ocudraw-community'), 'editor');
    await writeFile(path.join(bin, 'ocudraw-community-pdfium-worker'), 'worker');
    const sourceRouteFile = path.join(resources, 'source', 'foundation-source.json');
    await mkdir(path.dirname(sourceRouteFile), { recursive: true });
    const repository = path.resolve(project, '..');
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repository, encoding: 'utf8' }).trim();
    const version = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8')).version;
    const sourceRepository = 'https://github.com/GhostTekz/oculith-foundation';
    const sourceRoute = {
      schemaVersion: 1, version, repository: sourceRepository, commit, tree,
      sourceArchive: `${sourceRepository}/archive/${commit}.tar.gz`,
      buildInstructions: `${sourceRepository}/blob/${commit}/docs/BUILDING.md`,
    };
    await writeFile(sourceRouteFile, JSON.stringify(sourceRoute));
    const geos = path.join(resources, 'geos');
    await mkdir(geos, { recursive: true });
    for (const name of ['README.md', ...geosFiles().names]) await writeFile(path.join(geos, name), 'geometry');
    const icons = path.join(root, 'usr', 'share', 'icons', 'hicolor', '32x32', 'apps');
    await mkdir(icons, { recursive: true });
    await writeFile(path.join(icons, 'ocudraw-community.png'), 'public icon');

    const artifact = path.join(root, 'foundation-installer.bin');
    await writeFile(artifact, 'package bytes');
    const result = await verifyFoundationPackage(root, { artifact });
    assert.equal(result.product, 'Oculith Draw Foundation');
    assert.match(result.sourceCommit, /^[0-9a-f]{40}$/);
    assert.equal(result.sourceTree,
      execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: path.resolve(project, '..'), encoding: 'utf8' }).trim());
    assert.equal(result.sourceArchiveUrl,
      `https://github.com/GhostTekz/oculith-foundation/archive/${result.sourceCommit}.tar.gz`);
    assert.ok(result.noticeFilesChecked > 50);
    assert.equal(result.artifactSha256, createHash('sha256').update('package bytes').digest('hex'));
    const receipt = path.join(root, 'package-audit.json');
    execFileSync(process.execPath, [path.join(project, 'scripts/verify-foundation-package.mjs'),
      '--root', root, '--artifact', artifact, '--output', receipt]);
    assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), result);

    // A release's package records the release's own version.
    const release = `${version.split('.').slice(0, 2).join('.')}.59`;
    await writeFile(sourceRouteFile, JSON.stringify({ ...sourceRoute, version: release }));
    assert.equal((await verifyFoundationPackage(root, { env: { OCUDRAW_RELEASE_VERSION: release } })).version, release);
    await assert.rejects(verifyFoundationPackage(root, { env: {} }), /source route differs from the auditing checkout/);
    await writeFile(sourceRouteFile, JSON.stringify(sourceRoute));
    await assert.rejects(verifyFoundationPackage(root, { env: { OCUDRAW_RELEASE_VERSION: release } }), /source route differs from the auditing checkout/);

    await writeFile(sourceRouteFile, JSON.stringify({ ...sourceRoute, commit: '0'.repeat(40),
      sourceArchive: `${sourceRepository}/archive/${'0'.repeat(40)}.tar.gz`,
      buildInstructions: `${sourceRepository}/blob/${'0'.repeat(40)}/docs/BUILDING.md` }));
    await assert.rejects(verifyFoundationPackage(root), /source route differs from the auditing checkout/);
    await writeFile(sourceRouteFile, JSON.stringify({ ...sourceRoute, version: '0.0.0' }));
    await assert.rejects(verifyFoundationPackage(root), /source route differs from the auditing checkout/);
    await rm(sourceRouteFile);
    await assert.rejects(verifyFoundationPackage(root), /Missing packaged resource/);
    await symlink('../notices/Oculith-Draw-LICENSE.md', sourceRouteFile);
    await assert.rejects(verifyFoundationPackage(root), /Symlink in packaged resource path/);
    await rm(sourceRouteFile);
    await writeFile(sourceRouteFile, JSON.stringify(sourceRoute));

    // The geometry library ships as its own replaceable files, never missing.
    for (const name of ['README.md', ...geosFiles().names]) {
      await rm(path.join(geos, name));
      await assert.rejects(verifyFoundationPackage(root), new RegExp(`Missing packaged resource: geos/${name.replaceAll('.', '\\.')}`));
      await writeFile(path.join(geos, name), 'geometry');
    }
    await verifyFoundationPackage(root);

    const license = path.join(resources, 'notices', 'Oculith-Draw-LICENSE.md');
    await writeFile(license, 'incomplete license');
    await assert.rejects(verifyFoundationPackage(root), /Packaged notice differs from source/);
    await cp(path.resolve(tauri, '../../LICENSE.md'), license);

    await writeFile(path.join(bin, 'ocudraw-unlisted-helper'), 'private executable');
    await assert.rejects(verifyFoundationPackage(root), /Private add-on file/);
    await rm(path.join(bin, 'ocudraw-unlisted-helper'));

    // The private product names are planted by the private boundary test,
    // which knows them; the public tree names none of them.
    for (const name of ['ocudraw-vendor-helper', 'oculith-vendor-engine', 'ocudraw-x-helper.exe']) {
      const candidate = path.join(bin, name);
      await writeFile(candidate, 'private executable');
      await assert.rejects(verifyFoundationPackage(root), /Private add-on file/);
      await rm(candidate);
    }
    for (const directory of ['edition', 'addons']) {
      const candidate = path.join(root, directory, 'packages', 'vendor.optional', 'plugin.js');
      await mkdir(path.dirname(candidate), { recursive: true });
      await writeFile(candidate, 'private package');
      await assert.rejects(verifyFoundationPackage(root), /Private add-on file/);
      await rm(path.join(root, directory), { recursive: true });
    }

    const libraryDirectory = path.join(root, 'usr', 'lib');
    await writeFile(path.join(libraryDirectory, 'libcompat.so.1'), 'ordinary runtime library');
    await symlink('libcompat.so.1', path.join(libraryDirectory, 'libcompat.so'));
    await verifyFoundationPackage(root);

    const privateLink = path.join(bin, 'oculith-vendor-helper');
    await symlink('ocudraw-community', privateLink);
    await assert.rejects(verifyFoundationPackage(root), /Private add-on file/);
    await rm(privateLink);

    const disguisedLink = path.join(libraryDirectory, 'plugin.js');
    await symlink('libcompat.so.1', disguisedLink);
    // An add-on program's name is refused anywhere, link or file.
    await assert.rejects(verifyFoundationPackage(root), /Private add-on file|Suspicious symlink/);
    await rm(disguisedLink);
    const targetAlias = path.join(libraryDirectory, 'libalias.so');
    await symlink('../addons/plugin.js', targetAlias);
    await assert.rejects(verifyFoundationPackage(root), /Suspicious symlink/);
    await rm(targetAlias);

    const fonts = path.join(resources, 'notices', 'fonts');
    const movedFonts = path.join(libraryDirectory, 'notice-fonts');
    await rename(fonts, movedFonts);
    await symlink(movedFonts, fonts, 'dir');
    await assert.rejects(verifyFoundationPackage(root), /Suspicious symlink|Symlink in packaged resource path/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
