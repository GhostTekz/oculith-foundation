import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const unix = { skip: process.platform === 'win32' ? 'the generator is a bash script' : false };

async function generated() {
  const dir = await mkdtemp(path.join(tmpdir(), 'startup-smoke-pdf-'));
  try {
    const out = path.join(dir, 'smoke.pdf');
    const run = spawnSync('bash', [path.join(scripts, 'startup-smoke-pdf.sh'), out], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('the start checks\' PDF is one US Letter page with drawn content, and its cross-references are exact', unix, async () => {
  const bytes = await generated();
  const text = bytes.toString('latin1');
  // Every in-use entry points at its object; every entry is 20 bytes.
  const xref = Number(text.match(/startxref\n(\d+)\n%%EOF\n$/)[1]);
  assert.equal(text.slice(xref, xref + 5), 'xref\n');
  const entries = text.slice(xref).match(/^\d{10} \d{5} [fn] \n/gm);
  assert.equal(entries.length, 5);
  entries.slice(1).forEach((entry, i) => {
    assert.equal(entry.length, 20);
    const at = Number(entry.slice(0, 10));
    assert.equal(text.slice(at, at + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`);
  });
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  assert.equal(doc.numPages, 1);
  const page = await doc.getPage(1);
  assert.deepEqual(page.view, [0, 0, 612, 792]);
  const ops = await page.getOperatorList();
  assert.ok(ops.fnArray.includes(OPS.constructPath), 'the page draws paths');
  await doc.cleanup?.();
});

test('the Windows start check writes the same PDF bytes', unix, async () => {
  const ps1 = await readFile(path.join(scripts, 'windows-startup-smoke.ps1'), 'utf8');
  const b64 = ps1.match(/\$SmokePdfBase64 = '([A-Za-z0-9+/=]+)'/)[1];
  assert.deepEqual(Buffer.from(b64, 'base64'), await generated());
});

test('the start checks wait for the page line and the app writes it', async () => {
  const helper = await readFile(path.join(scripts, 'startup-smoke-pdf.sh'), 'utf8');
  const ps1 = await readFile(path.join(scripts, 'windows-startup-smoke.ps1'), 'utf8');
  const rust = await readFile(path.join(scripts, '..', 'src-tauri', 'src', 'startup_diagnostics.rs'), 'utf8');
  const js = await readFile(path.join(scripts, '..', 'js', 'core', 'first-page-diagnostic.js'), 'utf8');
  for (const text of [helper, ps1, rust, js]) assert.match(text, /document-page-shown/);
  assert.match(rust, /PAGE_SHOWN_KINDS: &\[&str\] = &\["raster", "vector"\]/);
  for (const script of ['linux-appimage-smoke.sh', 'linux-deb-smoke.sh', 'macos-startup-smoke.sh']) {
    assert.match(await readFile(path.join(scripts, script), 'utf8'), /STARTUP_SMOKE_OPEN_PDF/, script);
  }
});
