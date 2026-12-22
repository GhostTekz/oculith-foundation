import assert from 'node:assert/strict';
import { waitUntil } from './wait-until.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFArray } from 'pdf-lib';
import { chromium } from 'playwright';
import { startToolChestServer, toolChest } from './tool-chest-smoke-ui.mjs';

const fixture = await PDFDocument.create();
fixture.addPage([612, 792]);
const bytes = Array.from(await fixture.save());
const directory = await mkdtemp(join(tmpdir(), 'tool-chest-'));
const server = await startToolChestServer(directory);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const chest = toolChest(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(async content => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { state } = await import('/js/core/state.ts');
    const { createAnnotation } = await import('/js/annotations/factory.js');
    const { index } = createTab('tool-chest.pdf');
    await loadPDF('tool-chest.pdf', index, Uint8Array.from(content));
    const doc = state.documents[index];
    const source = createAnnotation({
      type: 'line', page: 1, startX: 25, startY: 40, endX: 90, endY: 80,
      color: '#ea6715', strokeColor: '#ea6715', lineWidth: 5,
      borderStyle: 'dashed', opacity: 0.65, startHead: 'none', endHead: 'open', headSize: 14,
      subject: 'source only',
    });
    doc.annotations.push(source);
    doc.selectedAnnotations = [source];
    doc.selectedAnnotation = source;
  }, bytes);

  await chest.open();
  const saveSelected = chest.saveSelected();
  await saveSelected.waitFor();
  assert.equal(await saveSelected.isEnabled(), true, 'selected line enables Tool Chest capture');
  const set = 'Electrical review';
  const label = 'Orange review line';
  await chest.create(set, true);
  const setId = await page.evaluate(async name =>
    (await import('/js/tools/tool-chest-presets.js')).getToolChestSets().find(set => set.name === name).id, set);
  assert.equal(await chest.section(set).getAttribute('data-section'), 'set:' + setId);
  await chest.saveSelected(set).click();
  await chest.name.fill(label);
  await chest.save();
  const usePreset = chest.preset(label, 'Line', 'Properties', set);
  await usePreset.waitFor();

  await page.reload({ waitUntil: 'networkidle' });
  await chest.open(set);
  await usePreset.waitFor();
  await page.evaluate(async content => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('tool-chest-output.pdf');
    await loadPDF('tool-chest-output.pdf', index, Uint8Array.from(content));
  }, bytes);
  await usePreset.click();
  assert.equal(await usePreset.getAttribute('aria-pressed'), 'true', 'saved tool is active');

  const created = await page.evaluate(async () => {
    const { createAnnotationFromTool, buildAnnotationProps } = await import('/js/tools/annotation-creators.js');
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const preview = buildAnnotationProps('line', 140, 150, 260, 150, null);
    const ann = createAnnotationFromTool('line', 140, 150, 260, 150, null);
    doc.annotations.push(ann);
    return { preview, ann, currentTool: state.currentTool };
  });
  assert.equal(created.currentTool, 'line');
  assert.equal(created.preview.strokeColor, '#ea6715', 'preview uses saved colour');
  assert.equal(created.ann.strokeColor, '#ea6715', 'new markup uses saved colour');
  assert.equal(created.ann.lineWidth, 5, 'new markup uses saved line width');
  assert.equal(created.ann.opacity, 0.65, 'new markup uses saved opacity');
  assert.equal(created.ann.startX, 140, 'new markup uses new geometry');
  assert.equal(created.ann.subject, '', 'source metadata does not leak into new markup');
  const recentTool = page.getByRole('button', { name: 'Line · Line · session style', exact: true });
  await recentTool.waitFor();
  assert.equal(await recentTool.count(), 1, 'drawing the saved style records one recent entry');
  await recentTool.click();
  const recentPreview = await page.evaluate(async () => {
    const { buildAnnotationProps } = await import('/js/tools/annotation-creators.js');
    return buildAnnotationProps('line', 10, 20, 60, 20, null);
  });
  assert.equal(recentPreview.strokeColor, '#ea6715', 'recent tool restores the drawn colour');
  assert.equal(recentPreview.lineWidth, 5, 'recent tool restores the drawn width');
  const storedPresets = await page.evaluate(() => JSON.parse(localStorage.getItem('oculith-tool-chest-presets-v1')));
  assert.equal(storedPresets.length, 1, 'recent tool stays separate from saved My Tools');

  const downloadPromise = page.waitForEvent('download', { timeout: 60000 });
  await page.evaluate(async () => {
    const { savePDF } = await import('/js/pdf/saver.js');
    await savePDF();
  });
  const downloaded = await downloadPromise;
  const saved = await PDFDocument.load(await readFile(await downloaded.path()));
  const annots = saved.getPage(0).node.Annots();
  assert.ok(annots instanceof PDFArray && annots.size() === 1, 'saved PDF contains one new markup');
  const line = saved.context.lookup(annots.get(0));
  assert.equal(line.get(PDFName.of('Subtype')).toString(), '/Line', 'new markup saves as a PDF Line annotation');
  const color = line.lookup(PDFName.of('C'), PDFArray)?.asArray().map(number => number.asNumber());
  assert.ok(color && color[0] > 0.85 && color[0] < 0.95 && color[1] > 0.35 && color[1] < 0.45,
    'saved PDF line retains the preset orange stroke');

  await chest.move(label, set, 'My Tools');
  assert.equal(await usePreset.count(), 0, 'moving a tool removes it from the previous set');
  const inMyTools = chest.preset(label, 'Line');
  await inMyTools.waitFor();
  await chest.move(label, 'My Tools', set);
  await usePreset.waitFor();
  await chest.setAction(set, 'Remove');
  await inMyTools.waitFor();
  assert.equal(await chest.localSets.count(), 1, 'deleting a named set returns its tools to My Tools');

  await chest.context(label);
  await chest.item('Delete').click();
  assert.equal(await inMyTools.count(), 0);
  await page.reload({ waitUntil: 'networkidle' });
  await chest.open();
  assert.equal(await inMyTools.count(), 0, 'the deleted tool stays deleted');
  await waitUntil(page, async () => {
    try { return (await import('/js/tools/tool-chest-presets.js')).getRecentTools().length === 0; }
    catch { return false; }
  });
  assert.equal(await recentTool.count(), 0,
    'Recent Tools clear when the app session reloads');
  // Read-only starter tools can be copied into a writable set. The
  // original stays in its pack and only the independent copy is stored.
  const pack = await page.evaluate(async () => {
    const store = await import('/js/tools/tool-chest-presets.js');
    const set = store.getToolChestSets().find(set => set.bundled);
    return { ...set, tools: store.getToolChestPresets().filter(tool => tool.setId === set.id) };
  });
  assert.ok(pack.tools.length);
  const starter = pack.tools[0];
  await chest.openSection(pack.name);
  await chest.context(starter.name, pack.name);
  assert.equal(await chest.item('Delete').isDisabled(), true);
  await chest.item('Copy to').hover();
  await chest.item('My Tools').click();
  const storedTools = () => page.evaluate(() => JSON.parse(localStorage.getItem('oculith-tool-chest-presets-v1')));
  const copies = await storedTools();
  assert.equal(copies.length, 1);
  assert.equal(copies[0].setId, 'my-tools');
  assert.notEqual(copies[0].id, starter.id);
  assert.deepEqual(copies[0].style, starter.style);
  await chest.tile(starter.name).waitFor();
  await chest.context(starter.name);
  await chest.item('Delete').click();
  const search = page.getByRole('searchbox', { name: 'Search tools' });
  await search.fill(starter.name);
  assert.ok(await chest.section(pack.name).locator('.tc-tool').count() < pack.tools.length);
  await chest.setAction(pack.name, 'Add to My Tools');
  assert.equal(await search.inputValue(), '', 'all tools are shown after copying a filtered set');
  const wholeSet = await storedTools();
  assert.deepEqual(wholeSet.map(tool => tool.style), pack.tools.map(tool => tool.style));
  assert.ok(wholeSet.every(tool => tool.setId === 'my-tools'));
  assert.equal(await chest.section(pack.name).locator('.tc-tool').count(), pack.tools.length);
  await page.reload({ waitUntil: 'networkidle' });
  await chest.open();
  assert.deepEqual(await storedTools(), wholeSet);
  assert.equal(await chest.section().locator('.tc-tool').count(), pack.tools.length);

  // A later save must not overwrite the reloaded tools with a shorter list.
  const chooser = page.waitForEvent('filechooser');
  const importing = page.evaluate(async () =>
    (await import('/js/solid/commands/registry.js')).runCommand('tools.symbols.import'));
  await (await chooser).setFiles({
    name: 'Bench.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" stroke="black" /></svg>'),
  });
  await importing;
  const library = page.locator('.symbol-library-dialog');
  await library.getByRole('button', { name: 'Close', exact: true }).last().click();
  await chest.setAction('My symbols', 'Add to My Tools');
  const resaved = await storedTools();
  assert.equal(resaved.length, wholeSet.length + 1);
  assert.deepEqual(resaved.slice(0, -1), wholeSet);
  assert.equal(resaved.at(-1).name, 'Bench');
  assert.equal(resaved.at(-1).style.markerStyle, 'symbol');
  await page.reload({ waitUntil: 'networkidle' });
  await chest.open();
  assert.equal(await chest.section().locator('.tc-tool').count(), resaved.length);
  await chest.tile('Bench').waitFor();
  const loaded = await page.evaluate(async () =>
    (await import('/js/tools/tool-chest-presets.js')).getToolChestPresets().filter(tool => tool.setId === 'my-tools'));
  assert.deepEqual(loaded, resaved);
  await page.evaluate(async content => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('starter-count.pdf');
    await loadPDF('starter-count.pdf', index, Uint8Array.from(content));
  }, bytes);
  const first = chest.section().locator('button[aria-keyshortcuts="1"]');
  await first.click();
  assert.equal(await first.getAttribute('aria-pressed'), 'true');
  const canvas = await page.locator('#pdf-canvas').boundingBox();
  await page.mouse.click(canvas.x + canvas.width * 0.5, canvas.y + canvas.height * 0.25);
  await waitUntil(page, async () => (await import('/js/core/state.ts')).getActiveDocument()?.annotations.length === 1);
  const count = await page.evaluate(async () => (await import('/js/core/state.ts')).getActiveDocument().annotations[0]);
  assert.deepEqual([count.type, count.markerStyle, count.symbolId, count.number],
    ['count', 'symbol', starter.style.symbolId, 1]);
  const countDownload = page.waitForEvent('download');
  await page.evaluate(async () => (await import('/js/pdf/saver.js')).savePDF());
  const output = await PDFDocument.load(await readFile(await (await countDownload).path()));
  const refs = output.getPage(0).node.Annots();
  assert.equal(refs.size(), 1);
  const marker = output.context.lookup(refs.get(0));
  assert.equal(marker.get(PDFName.of('OPS_SymbolId')).decodeText(), starter.style.symbolId);
  assert.equal(marker.get(PDFName.of('OPS_MarkerStyle')).decodeText(), 'symbol');
  assert.ok(marker.get(PDFName.of('AP')));
  assert.deepEqual(errors, []);
  console.log('Tool Chest smoke passed: create/move/delete named set, saved presets, Recent Tools, starter and imported symbols after reload, PDF save');
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
