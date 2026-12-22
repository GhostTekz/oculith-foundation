import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import { chromium } from 'playwright';
import { startToolChestServer, toolChest } from './tool-chest-smoke-ui.mjs';

const fixture = await PDFDocument.create();
fixture.addPage([612, 792]);
const sourceBytes = Array.from(await fixture.save());
const directory = await mkdtemp(join(tmpdir(), 'tool-chest-'));
const server = await startToolChestServer(directory);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const chest = toolChest(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(async content => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { state } = await import('/js/core/state.ts');
    const { createAnnotation } = await import('/js/annotations/factory.js');
    const { index } = createTab('private-source.pdf');
    await loadPDF('private-source.pdf', index, Uint8Array.from(content));
    const source = createAnnotation({ type: 'line', page: 1, startX: 21, startY: 34, endX: 95, endY: 42,
      color: '#ea6715', strokeColor: '#ea6715', lineWidth: 5, subject: 'Private plan note' });
    const doc = state.documents[index];
    doc.annotations.push(source);
    doc.selectedAnnotations = [source];
    doc.selectedAnnotation = source;
  }, sourceBytes);

  await chest.open();
  const search = page.getByRole('searchbox', { name: 'Search tools' });
  await search.fill('No matching tools');
  await chest.create('Electrical review', true);
  assert.equal(await search.inputValue(), '', 'the new section is visible despite the previous search');
  await chest.saveSelected('Electrical review').click();
  await chest.name.fill('Orange line');
  await chest.save();
  await chest.preset('Orange line', 'Line', 'Properties', 'Electrical review').waitFor();

  const exportedPromise = page.waitForEvent('download');
  await chest.exportSet('Electrical review');
  const exported = await exportedPromise;
  assert.equal(exported.suggestedFilename(), 'Electrical_review.ocudraw-tools.json');
  const jsonBytes = await readFile(await exported.path());
  const document = JSON.parse(jsonBytes.toString('utf8'));
  assert.deepEqual(Object.keys(document), ['format', 'version', 'name', 'tools']);
  assert.deepEqual(Object.keys(document.tools[0]), ['name', 'tool', 'style']);
  assert.equal(document.tools[0].style.strokeColor, '#ea6715');
  assert.equal(jsonBytes.includes(Buffer.from('Private plan note')), false);
  assert.equal(jsonBytes.includes(Buffer.from('private-source.pdf')), false);

  await search.fill('No matching tools');
  const chooserPromise = page.waitForEvent('filechooser');
  await chest.importSet();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'electrical.ocudraw-tools.json', mimeType: 'application/json', buffer: jsonBytes });
  await chest.status.getByText(/Electrical review \(2\) imported with 1 tools/u).waitFor();
  assert.equal(await search.inputValue(), '', 'the imported section is visible despite the previous search');
  assert.equal(await chest.localSets.count(), 3);
  await page.evaluate(async content => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('review-output.pdf');
    await loadPDF('review-output.pdf', index, Uint8Array.from(content));
  }, sourceBytes);
  await chest.preset('Orange line', 'Line', 'Properties', 'Electrical review (2)').click();
  await page.evaluate(async () => {
    const { state } = await import('/js/core/state.ts');
    const { createAnnotationFromTool } = await import('/js/tools/annotation-creators.js');
    const index = state.activeDocumentIndex;
    const annotation = createAnnotationFromTool('line', 150, 200, 260, 200, null);
    state.documents[index].annotations.push(annotation);
  });
  const outputPromise = page.waitForEvent('download');
  await page.evaluate(async () => (await import('/js/pdf/saver.js')).savePDF());
  const output = await outputPromise;
  const saved = await PDFDocument.load(await readFile(await output.path()));
  const annots = saved.getPage(0).node.Annots();
  assert.ok(annots instanceof PDFArray && annots.size() === 1);
  const line = saved.context.lookup(annots.get(0));
  assert.equal(line.get(PDFName.of('Subtype')).toString(), '/Line');
  const color = line.lookup(PDFName.of('C'), PDFArray).asArray().map(value => value.asNumber());
  assert.ok(color[0] > 0.85 && color[1] > 0.35 && color[1] < 0.45, 'imported style survives a real PDF save');

  const invalid = Buffer.from(JSON.stringify({ ...document, sourcePdf: 'private-source.pdf' }));
  const badChooserPromise = page.waitForEvent('filechooser');
  await chest.importSet();
  await (await badChooserPromise).setFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: invalid });
  await chest.error.getByText(/extra fields/u).waitFor();
  assert.equal(await chest.localSets.count(), 3, 'invalid import cannot create a partial set');
  const largeChooserPromise = page.waitForEvent('filechooser');
  await chest.importSet();
  await (await largeChooserPromise).setFiles({ name: 'oversized.json', mimeType: 'application/json', buffer: Buffer.alloc(65537) });
  await chest.error.getByText(/exceeds the 65536-byte limit/u).waitFor();
  assert.equal(await chest.localSets.count(), 3);
  // Leave two named-set slots for a creation and a real import. Built-in
  // electrical packs must not take either slot away.
  const limit = await page.evaluate(async () => {
    const { MAX_TOOL_SETS } = await import('/js/tools/tool-chest-presets.js');
    const sets = JSON.parse(localStorage.getItem('oculith-tool-chest-sets-v1'));
    while (sets.length < MAX_TOOL_SETS - 2) sets.push({ id: 'set_' + sets.length, name: 'Synthetic ' + sets.length });
    localStorage.setItem('oculith-tool-chest-sets-v1', JSON.stringify(sets));
    return MAX_TOOL_SETS;
  });
  await page.reload({ waitUntil: 'networkidle' });
  await chest.open();
  await chest.create('Last created');
  const lastChooser = page.waitForEvent('filechooser');
  await chest.importSet();
  await (await lastChooser).setFiles({ name: 'last.json', mimeType: 'application/json', buffer: jsonBytes });
  await chest.status.getByText(/Electrical review \(3\) imported with 1 tools/u).waitFor();
  assert.equal(await chest.localSets.count(), limit + 1, 'named sets plus My Tools');
  await chest.importSet();
  await chest.error.getByText(/maximum number of named sets/u).waitFor();
  assert.equal(await chest.localSets.count(), limit + 1);
  assert.deepEqual(errors, []);
  console.log('Portable Tool Chest smoke passed: export, validated import, duplicate name, real PDF save, invalid and oversized files rejected');
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
