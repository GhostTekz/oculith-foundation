import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { waitUntil } from './wait-until.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { createServer } from 'vite';

const directory = await mkdtemp(join(tmpdir(), 'measured-length-'));
const pdfPath = join(directory, 'review-sheet.pdf');
const pdf = await PDFDocument.create();
pdf.addPage([612, 432]);
await writeFile(pdfPath, await pdf.save());

let server;
let browser;
try {
  server = await createServer({ server: { host: '127.0.0.1', port: await freePort(), strictPort: false }, logLevel: 'error' });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url, { waitUntil: 'networkidle' });

  const chooser = page.waitForEvent('filechooser');
  await page.locator('.draw-open-button').click();
  await (await chooser).setFiles(pdfPath);
  await page.locator('#pdf-container.visible').waitFor({ timeout: 15000 });
  assert.match(await page.locator('.properties-toolbar .ptb-doc-name').innerText(), /review-sheet\.pdf/);

  const units = page.locator('#properties-toolbar-units');
  const panel = page.locator('#prop-measure-display');
  const input = page.locator('.distance-label-editor input');
  const edit = page.locator('#properties-toolbar-edit-length');
  const tool = async name => page.evaluate(async name => {
    const { setTool } = await import('/js/tools/manager.js');
    setTool(name);
  }, name);
  const read = () => page.evaluate(async () => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    const doc = getActiveDocument();
    const { startX, startY, endX, endY, leaderStartX, leaderEndX, measureValue, measureUnit, measureText } = doc.annotations[0];
    return { startX, startY, endX, endY, leaderStartX, leaderEndX, measureValue, measureUnit, measureText,
      scale: doc.measureScale.pixelsPerUnit };
  });
  const point = async (x, y) => page.evaluate(async ({ x, y }) => {
    const { paginaNaarClient } = await import('/js/pdf/weergave-ruimte.js');
    return paginaNaarClient(1, x, y);
  }, { x, y });
  const clickPage = async (x, y) => {
    const p = await point(x, y);
    await page.mouse.click(p.x, p.y);
  };

  await page.evaluate(async () => {
    const { getActiveDocument, state } = await import('/js/core/state.ts');
    getActiveDocument().measureScale = { pixelsPerUnit: 10, unit: 'ft' };
    state.preferences.autoSelectAfterCreate = true;
  });
  await tool('measureDistance');
  await units.selectOption('in');
  await waitUntil(page, async () => (await import('/js/core/state.ts')).state.preferences.measureDistDimDisplayUnit === 'in');
  // A three-click dimension. Choosing inches for the tool leaves the
  // calibration and every other tool in feet.
  await clickPage(80, 165);
  await clickPage(180, 165);
  await clickPage(180, 135);
  await waitUntil(page, async () => (await import('/js/core/state.ts')).getActiveDocument().annotations.length === 1);
  const original = await read();
  assert.equal(original.measureText, '120"');
  assert.equal(original.measureValue, 10);
  assert.equal(original.measureUnit, 'ft');
  await tool('select');
  await page.evaluate(async () => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { openMarkupProperties } = await import('/js/ui/panels/properties-panel.js');
    await openMarkupProperties(getActiveDocument().annotations[0]);
  });
  await panel.selectOption('ft-in');
  assert.equal(await page.locator('#prop-measure-value').innerText(), '10\'-0"');
  assert.ok(await page.locator('#prop-measurement-section').evaluate(section =>
    [...section.querySelectorAll('.measure-caption-options label, .measure-pair select')].every(el =>
      el.getBoundingClientRect().right <= section.getBoundingClientRect().right)));
  assert.equal(await units.inputValue(), 'ft-in');
  assert.deepEqual(await read(), { ...original, measureText: '10\'-0"' });
  await units.selectOption('in');
  assert.equal(await panel.inputValue(), 'in');
  assert.deepEqual(await read(), original);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Escape');
  const label = await page.evaluate(async () => {
    const { distanceLabelBox } = await import('/js/annotations/distance-label-hit.js');
    const { getActiveDocument } = await import('/js/core/state.ts');
    return distanceLabelBox(getActiveDocument().annotations[0]);
  });
  await clickPage(label.x, label.y);
  await input.fill('144');
  await input.press('Enter');
  await input.waitFor({ state: 'hidden' });
  assert.deepEqual(await read(), { ...original, endX: original.startX + 120, leaderEndX: original.leaderStartX + 120,
    measureValue: 12, measureText: '144"' });
  await page.keyboard.press('Control+z');
  assert.deepEqual(await read(), original);
  await page.keyboard.press('Control+y');
  assert.equal((await read()).measureText, '144"');
  await edit.click();
  await input.fill('0');
  await input.press('Enter');
  await page.locator('.distance-label-editor [role=alert]').waitFor();
  assert.equal((await read()).measureText, '144"');
  await input.press('Escape');
  await edit.click();
  await input.fill('9\' 6"');
  await input.press('Enter');
  assert.equal((await read()).measureText, '114"');
  assert.equal((await read()).measureValue, 9.5);
  assert.equal((await read()).scale, 10);
  // A style reset must keep the selected reading and the page calibration.
  await page.evaluate(async () => {
    const { getActiveDocument, state } = await import('/js/core/state.ts');
    const { applyDefaultStyle } = await import('/js/core/preferences.js');
    state.preferences.measureDistDimDisplayUnit = 'm';
    applyDefaultStyle(getActiveDocument().annotations[0]);
  });
  const final = await read();
  assert.equal(final.measureUnit, 'ft');
  assert.equal(final.measureValue, 9.5);
  assert.equal(final.measureText, '114"');
  assert.deepEqual(errors, []);
  console.log('Distance creation, toolbar and panel units, label entry, cancellation and history passed');
} finally {
  await browser?.close();
  await server?.close();
  await rm(directory, { recursive: true, force: true });
}
