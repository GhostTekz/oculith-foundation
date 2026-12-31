import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { createServer } from 'vite';
import { toolChest } from './tool-chest-smoke-ui.mjs';

const SETTINGS = 'Tool Chest settings…';
let server;
let browser;
try {
  server = await createServer({ server: { host: '127.0.0.1', port: await freePort() }, logLevel: 'error' });
  await server.listen();
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const upstreamRequests = [];
  const errors = [];
  page.on('request', request => {
    if (/github\.com\/.*OpenAEC-Foundation\/open-pdf-studio-library/i.test(request.url())) {
      upstreamRequests.push(request.url());
    }
  });
  page.on('pageerror', error => errors.push(error.message));
  const drawing = await PDFDocument.create();
  drawing.addPage([400, 300]);
  const bytes = [...await drawing.save()];
  // The Tool Chest's own menu opens the library settings; a drawing has to be open for the panels to show.
  const openDrawing = async () => {
    await page.evaluate(async content => {
      const { createTab } = await import('/js/ui/chrome/tabs.js');
      const { loadPDF } = await import('/js/pdf/loader.js');
      const { index } = createTab('symbols.pdf');
      await loadPDF('symbols.pdf', index, Uint8Array.from(content));
    }, bytes);
    await toolChest(page).open();
  };
  const openSettings = () => toolChest(page).headerAction(SETTINGS);
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await openDrawing();
  // The settings are loaded once before the network goes.
  await openSettings();
  await page.locator('.sp-settings-dialog').waitFor();
  await page.locator('.sp-settings-dialog .sp-float-close').click();
  await context.setOffline(true);

  await openSettings();
  const dialog = page.locator('.sp-settings-dialog');
  await dialog.waitFor();
  // The built-in groups come with the app, not from the network.
  assert.ok(await dialog.locator('.sp-settings-group-badge').count() > 0, 'built-in symbol groups are listed');
  await dialog.getByPlaceholder('New group name...').fill('Local review symbols');
  await dialog.getByRole('button', { name: 'Add Group' }).click();
  await dialog.locator('.sp-settings-group-name', { hasText: 'Local review symbols' }).waitFor();

  await context.setOffline(false);
  await page.reload({ waitUntil: 'networkidle' });
  await openDrawing();
  await context.setOffline(true);
  await openSettings();
  await page.locator('.sp-settings-group-name', { hasText: 'Local review symbols' }).waitFor();
  assert.deepEqual(upstreamRequests, []);
  assert.deepEqual(errors, []);
  console.log('Offline symbol library smoke passed: local group survives reload without upstream requests');
} finally {
  await browser?.close();
  await server?.close();
}
