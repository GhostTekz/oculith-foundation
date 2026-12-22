// Run from the editor with node scripts/tablet-page-turn-smoke.mjs.
// Delay and fail real sheet turns without needing a broken PDF or tablet.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument, rgb } from 'pdf-lib';
import { createServer } from 'vite';

const pdf = await PDFDocument.create();
for (let n = 1; n <= 10; n++) {
  const page = pdf.addPage([900, 600]);
  page.drawRectangle({ width: 900, height: 600, color: rgb(n / 10, 0, 0) });
}
const server = await createServer({
  cacheDir: process.env.VITE_CACHE_DIR,
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null,
    fs: { allow: [process.cwd(), realpathSync('node_modules')] } },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage({ viewport: { width: 1366, height: 960 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0] + '?mobile', { waitUntil: 'networkidle' });
  await page.evaluate(async bytes => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { goToPage } = await import('/js/pdf/renderer.js');
    const { beginSourceWrite } = await import('/js/pdf/source-render-revision.js');
    await loadPDF('Pages.pdf', createTab('Pages.pdf').index, Uint8Array.from(bytes));
    const doc = getActiveDocument();
    const view = document.getElementById('pdf-container');
    const canvas = document.getElementById('pdf-canvas');
    const source = doc.pdfDoc;
    const get = source.getPage.bind(source);
    const wait = new Promise(resolve => { window.release = resolve; });
    source.getPage = async n => {
      if (window.broken === n) throw Error('Page unavailable');
      if (n === 2) await wait;
      return get(n);
    };
    window.turn = goToPage;
    window.startSave = () => { window.endSave = beginSourceWrite(doc.filePath); };
    window.pending = () => view.inert && getComputedStyle(canvas).visibility === 'hidden';
    window.shown = n => {
      if (view.inert || window.__pdfRenderInFlight || getComputedStyle(canvas).visibility !== 'visible'
          || doc.currentPage !== n || canvas._pdfjsBitmap?.page?.pageNumber !== n) return false;
      const red = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0];
      return Math.abs(red - 255 * n / 10) <= 1;
    };
  }, Array.from(await pdf.save()));
  const visible = n => page.waitForFunction(target => window.shown(target), n);
  await visible(1);
  await page.evaluate(() => { void turn(2); });
  await page.waitForSelector('.mobile-page-turn:not(:empty)');
  assert.ok(await page.evaluate(() => pending()));
  await page.tap('#nav-next');
  await page.waitForFunction(() => document.querySelector('.nav-sheet-count').textContent === '3 of 10');
  await page.evaluate(() => release());
  await visible(3);

  await page.evaluate(() => { window.broken = 4; void turn(4); });
  const retry = page.locator('.mobile-page-turn button');
  await retry.waitFor();
  assert.ok(await page.evaluate(() => pending()));
  await page.evaluate(() => { window.broken = null; });
  await retry.tap();
  await visible(4);

  await page.evaluate(() => { startSave(); void turn(5); void turn(6); });
  await page.waitForSelector('.mobile-page-turn:not(:empty)');
  assert.ok(await page.evaluate(() => pending()));
  await page.evaluate(() => endSave());
  await visible(6);

  await page.evaluate(() => { window.broken = 7; void turn(7); });
  await retry.waitFor();
  await page.tap('#nav-next');
  await visible(8);
  assert.deepEqual(errors, []);
  console.log('Tablet page turns passed with delayed reads, failed reads, Retry and concurrent save.');
} finally {
  await browser?.close();
  await server.close();
}
