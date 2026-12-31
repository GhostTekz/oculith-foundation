// The real floating size box and Settings: hide/show, resize, undo and restart.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(path.join(tmpdir(), 'box-size-overlay-'));
const server = await createServer({ root: app, cacheDir: temp,
  server: { host: '127.0.0.1', port: await freePort(), hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.addInitScript(() => window.addEventListener('ocudraw:ready', () => { window.__testReady = true; }, { once: true }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const pdf = await PDFDocument.create(); pdf.addPage([800, 600]);
  const bytes = [...await pdf.save()];
  const url = server.resolvedUrls.local[0];
  const ready = () => page.waitForFunction(() => window.__testReady, null, { timeout: 60000 });
  const select = async () => page.evaluate(async source => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { showProperties } = await import('/js/ui/panels/properties-panel.js');
    const { index } = createTab('size-overlay.pdf');
    await loadPDF('size-overlay.pdf', index, new Uint8Array(source));
    const doc = getActiveDocument();
    const ann = { id: 'size-overlay-box', type: 'box', page: 1, x: 100, y: 100, width: 120, height: 50,
      strokeColor: '#0080ff', lineWidth: 1, fillNone: true };
    doc.annotations.push(ann);
    const selected = doc.annotations.find(a => a.id === ann.id);
    doc.selectedAnnotations = [selected]; doc.selectedAnnotation = selected;
    showProperties(selected); doc.modified = false;
  }, bytes);
  const geometry = () => page.evaluate(async () => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    const doc = getActiveDocument(), ann = doc.annotations.find(a => a.id === 'size-overlay-box');
    return { x: ann.x, y: ann.y, width: ann.width, height: ann.height, modified: doc.modified };
  });
  const settings = async (show, save = true) => {
    await page.evaluate(async () => {
      const { showPreferencesDialog } = await import('/js/core/preferences.js');
      showPreferencesDialog('annotations');
    });
    const check = page.locator('[data-show-box-size-overlay]');
    await check.setChecked(show);
    await page.locator('.preferences-footer').getByRole('button', { name: save ? 'Save' : 'Cancel', exact: true }).click();
  };
  const box = page.locator('[data-box-size-overlay]');
  await page.goto(url, { waitUntil: 'domcontentloaded' }); await ready(); await select();
  assert.equal(await box.count(), 0, 'hidden by default');
  const original = await geometry();
  await settings(true, false);
  assert.equal(await box.count(), 0, 'Cancel keeps it hidden');
  await settings(true); await box.waitFor();
  assert.deepEqual(await geometry(), original, 'showing does not edit the rectangle');
  const width = box.locator('input').first();
  await width.fill('140'); await width.press('Enter');
  assert.equal((await geometry()).width, 140);
  await page.evaluate(async () => { const { undo } = await import('/js/core/undo-manager.js'); await undo(); });
  assert.equal((await geometry()).width, 120, 'resize still supports undo');
  await page.locator('[data-hide-box-size]').click();
  await box.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('pdfEditorPreferences')).showBoxSizeOverlay), false);
  await page.reload(); await ready(); await select();
  assert.equal(await box.count(), 0, 'Hide persists after reopening');
  await settings(true); await box.waitFor();
  await page.reload(); await ready(); await select();
  await box.waitFor();
  await settings(false); await box.waitFor({ state: 'detached' });
  assert.deepEqual(await geometry(), original, 'hiding does not change geometry or mark the PDF modified');
  assert.deepEqual(errors, []);
  console.log('Box size overlay: hidden by default; Settings show/hide and Cancel; resize/undo; close and both visibility choices survive reload; geometry unchanged.');
} finally {
  await browser.close(); await server.close(); await rm(temp, { recursive: true, force: true });
}
