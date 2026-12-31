// Small Android viewer, with real touch input, real PDFs and a simulated
// document provider. From the editor run node scripts/phone-files-smoke.mjs.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const files = [];
for (const color of [rgb(1, 0, 0), rgb(0, 0, 1)]) {
  const doc = await PDFDocument.create();
  for (let n = 0; n < 2; n++) {
    doc.addPage([800, 600]).drawRectangle({ width: 800, height: 600, color });
  }
  const bytes = await doc.save();
  files.push({ uri: 'content://provider/document/' + files.length, name: 'Sheet ' + files.length + '.pdf',
    writable: true, size: bytes.length, data: Buffer.from(bytes).toString('base64') });
}
const server = await createServer({
  server: { port: await freePort(), host: '127.0.0.1', hmr: false, watch: null,
    fs: { allow: [process.cwd(), realpathSync('node_modules')] } },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage({ viewport: { width: 412, height: 915 }, screen: { width: 412, height: 915 },
    deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', async d => { errors.push(d.message()); await d.dismiss(); });
  await page.addInitScript(files => {
    window.requests = [];
    window.nextPick = 0;
    window.__TAURI__ = {
      core: { invoke: async (cmd, args) => {
        const op = args?.op || cmd;
        const file = files.find(f => f.uri === (args?.uri || args?.args?.uri));
        if (cmd === 'edition_plugins') return [];
        if (op === 'mobile_document_pick') {
          requests.push('pick');
          return files[window.nextPick] || null;
        }
        if (op === 'mobile_document_info') return file;
        if (op === 'readProgress') {
          if (args.args.token !== window.readId) throw Error('unrelated read');
          return { loaded: 125000000, total: 500000000 };
        }
        if (op === 'exists') return { exists: !!file };
        if (op === 'journalList') return { entries: [] };
        if (op === 'readBegin') {
          window.readId = args.args.progressId;
          requests.push('read');
          if (requests.length === 2) await new Promise(resolve => { window.finishRead = resolve; });
          return { token: file.uri, size: file.size, file: file.name };
        }
        if (op === 'readChunk') return { data: files.find(f => f.uri === args.args.token).data };
        return null;
      } },
      event: { listen: async () => () => {} },
      os: { type: () => 'android' },
      dialog: {
        open: async () => { requests.push('generic'); return files[window.nextPick]?.uri || null; },
        message: async () => { requests.push('unsaved'); return 'Cancel'; },
      },
    };
  }, files);
  await page.route('http://ocudoc.localhost/**', async route => {
    const file = files.find(f => decodeURIComponent(new URL(route.request().url()).pathname).endsWith(f.name));
    await route.fulfill({ body: Buffer.from(file.data, 'base64'), contentType: 'application/pdf',
      headers: { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } });
  });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForFunction(() => window.__ocuBack instanceof Function);
  await page.evaluate(async () => { window.docs = (await import('/js/core/state.ts')).state; });
  const tap = label => page.tap('button[aria-label="' + label + '"]');
  const painted = async (index, n = 1) => page.waitForFunction(([index, n]) => {
    const doc = docs.documents[docs.activeDocumentIndex];
    if (doc?._isLoading || doc?.currentPage !== n || window.__pdfRenderInFlight) return false;
    const c = document.querySelector('#pdf-canvas');
    return c?._pdfjsBitmap?.page?.pageNumber === n && c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[index * 2] === 255;
  }, [index, n]);
  const back = async selector => {
    await page.waitForSelector(selector);
    assert.equal(await page.evaluate(() => window.__ocuBack()), 'handled');
    await page.waitForSelector(selector, { state: 'hidden', timeout: 2000 });
    assert.equal(await page.evaluate(() => docs.documents.length), 1);
  };
  await tap('Open file');
  await page.waitForSelector('[data-task-scrim] [role="progressbar"]');
  await page.waitForFunction(() => document.querySelector('[data-task-detail]')?.textContent.includes('125 / 500 MB'));
  await page.evaluate(() => finishRead());
  await painted(0);
  await page.waitForSelector('[data-task-scrim]', { state: 'hidden' });
  console.log('Open', await page.evaluate(() => requests));
  await tap('Menu');
  await back('.mobile-drawer-overlay.open');
  await tap('Annotation tools');
  await back('.mobile-tools-overlay');
  await tap('Go to page');
  await back('.mobile-goto-overlay');
  await tap('Menu');
  await page.locator('.mobile-drawer-item').filter({ hasText: 'Preferences' }).tap();
  await back('.mobile-prefs-page');
  await tap('Next page');
  await painted(0, 2);
  await page.evaluate(() => { docs.documents[0].modified = true; window.nextPick = 1; });
  await tap('Open file');
  await painted(1);
  await tap('Menu');
  await page.locator('.mobile-open-document').filter({ hasText: 'Sheet 0.pdf' }).tap();
  await painted(0, 2);
  assert.ok(await page.evaluate(() => docs.documents[0].modified));
  const close = async () => {
    await tap('Menu');
    await page.locator('.mobile-drawer-item').filter({ hasText: 'Close' }).tap();
  };
  await close();
  await page.waitForFunction(() => requests.includes('unsaved'));
  assert.equal(await page.evaluate(() => docs.documents.length), 2);
  await tap('Menu');
  await page.locator('.mobile-open-document').filter({ hasText: 'Sheet 1.pdf' }).tap();
  await painted(1);
  await close();
  await painted(0, 2);
  assert.equal(await page.evaluate(() => docs.documents.length), 1);
  await tap('Menu');
  await page.locator('.mobile-recent-item').filter({ hasText: 'Sheet 1.pdf' }).tap();
  await painted(1);
  await page.evaluate(() => { window.nextPick = -1; });
  await tap('Open file');
  await page.waitForFunction(() => requests.filter(v => v === 'pick').length === 3);
  assert.deepEqual(await page.evaluate(() => requests), ['pick', 'read', 'pick', 'read', 'unsaved', 'read', 'pick']);
  assert.deepEqual(errors, []);
  console.log('Phone drawer, Back, tab switch, protected close, reopen and cancelled pick passed.');
} finally {
  await browser?.close();
  await server.close();
}
