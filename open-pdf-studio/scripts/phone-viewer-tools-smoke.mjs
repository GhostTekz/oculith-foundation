// The phone viewer's tools sheet (MobileApp.jsx) at work, in Chromium as a
// phone (412 px, touch, the Android shell's bridge faked): each tool is
// picked from the sheet and makes its markup by finger. Freehand draws a
// stroke (a quick sideways one, which is not a page swipe while drawing),
// Text places a text box, Select text selects a line, and Highlight,
// Underline and Strikethrough mark it. The menu's Save writes the file once,
// through the checked route, and the written file holds every markup.
// Escape and Back leave a tool for Select; the drawing stays open.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { waitUntil } from './wait-until.mjs';

const fixture = await PDFDocument.create();
const font = await fixture.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= 2; n++) {
  const sheet = fixture.addPage([612, 792]);
  sheet.drawText(`GENERAL NOTES FOR LIGHTING PLAN ${n}`, { x: 72, y: 700, size: 18, font });
  sheet.drawText('All fixtures shall be mounted at the height shown.', { x: 72, y: 640, size: 18, font });
  sheet.drawText('Verify every circuit before energizing.', { x: 72, y: 580, size: 18, font });
}
const fixtureBytes = await fixture.save();

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-phone-tools-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

const PATH = '/storage/emulated/0/Download/N-001.pdf';
const SHOWN = 5000;

try {
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 }, screen: { width: 412, height: 915 },
    deviceScaleFactor: 2, hasTouch: true, isMobile: true,
  });
  await context.addInitScript(() => {
    // The Android shell's bridge; the file's writes are kept.
    window.__disk = { writes: [] };
    window.__TAURI__ = {
      core: {
        invoke: async (command, args, options) => {
          if (command === 'edition_plugins') return [];
          if (command === 'append_file_atomic') throw new Error('append-mismatch');
          if (command === 'write_file_atomic') {
            window.__disk.writes.push({ checked: !!options?.headers?.['x-opds-expected-len'], data: args?.data });
            return null;
          }
          return null;
        },
      },
      event: { listen: async () => () => {} },
      os: { type: () => 'android' },
      dialog: { message: async () => 'Cancel' },
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.waitForSelector('.mobile-app', { timeout: 60_000 });
  await page.waitForFunction(() => typeof window.__ocuBack === 'function', null, { timeout: 30_000 });
  await page.evaluate(async ({ bytes, path }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { rememberDiskIdentity } = await import('/js/pdf/disk-identity.js');
    const data = Uint8Array.from(bytes);
    const { index } = createTab(path);
    await loadPDF(path, index, data.slice());
    rememberDiskIdentity(path, data);
  }, { bytes: Array.from(fixtureBytes), path: PATH });
  await page.waitForSelector('#annotation-canvas', { state: 'visible' });
  await page.waitForTimeout(800);

  const now = () => page.evaluate(async () => {
    const { state, getActiveDocument } = await import('/js/core/state.ts');
    const doc = getActiveDocument();
    return { tool: state.currentTool, types: (doc?.annotations || []).map((a) => a.type), page: doc?.currentPage,
      documents: state.documents.length, selected: !!state.textSelection?.hasSelection };
  });
  // One finger, by the browser's touch input (touch and pointer events).
  const cdp = await context.newCDPSession(page);
  const finger = async (points, stepMs = 30) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: points[0][0], y: points[0][1] }] });
    for (const [x, y] of points.slice(1)) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      await page.waitForTimeout(stepMs);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(400);
  };
  const sheet = async () => {
    await page.locator('[aria-label="Annotation tools"]').tap();
    await page.locator('.mobile-tools-menu').waitFor({ state: 'visible', timeout: SHOWN });
  };
  const item = (label) => page.locator('.mobile-tools-item', { hasText: new RegExp(`^\\s*${label}\\s*$`) });
  const pick = async (label) => { await sheet(); await item(label).tap(); };
  const toolIs = (tool) => waitUntil(page, async (t) => (await import('/js/core/state.ts')).state.currentTool === t, tool, { timeout: SHOWN });
  const addedType = async (before, type) => {
    await waitUntil(page, async (n) => (await import('/js/core/state.ts')).getActiveDocument().annotations.length > n, before.types.length, { timeout: SHOWN })
      .catch(() => assert.fail(`no ${type} markup was made`));
    const after = await now();
    assert.deepEqual(after.types.slice(before.types.length), [type]);
    return after;
  };
  // Where a line of the page's text sits on screen.
  const line = async (n) => {
    await waitUntil(page, () => document.querySelectorAll('#canvas-container .textLayer span').length >= 3, null, { timeout: SHOWN });
    return page.evaluate((n) => {
      const spans = [...document.querySelectorAll('#canvas-container .textLayer span')].filter((s) => s.textContent.trim());
      const r = spans[n].getBoundingClientRect();
      return { left: r.left, right: r.right, y: r.top + r.height / 2 };
    }, n);
  };

  // Without selected text the three text markups wait, and the sheet says why.
  await sheet();
  for (const label of ['Highlight', 'Underline', 'Strikethrough']) assert.equal(await item(label).isDisabled(), true, `${label} waits for text`);
  await page.locator('.mobile-tools-hint').waitFor({ state: 'visible', timeout: SHOWN });
  await page.locator('.mobile-tools-overlay').tap({ position: { x: 20, y: 300 } });

  // Freehand: a quick sideways stroke draws; it does not turn the page.
  let before = await now();
  await pick('Freehand');
  await toolIs('draw');
  // Leftward, quick and long: with Select it would be a swipe to page 2.
  await finger([[260, 400], [210, 405], [160, 410], [110, 405], [60, 400]], 15);
  before = await addedType(before, 'draw');
  assert.equal(before.page, 1, 'the stroke did not swipe to the next page');

  // Text: a tap places a text box; what is typed goes in it.
  await pick('Text');
  await toolIs('textbox');
  await finger([[90, 470], [91, 471]]);
  before = await addedType(before, 'textbox');
  await page.locator('.inline-text-editor').waitFor({ state: 'visible', timeout: SHOWN });
  await page.keyboard.type('CHECK MOUNTING HEIGHT');
  await page.evaluate(async () => (await import('/js/tools/text-editing.js')).finishTextEditing());
  await waitUntil(page, async () => (await import('/js/core/state.ts')).getActiveDocument().annotations
    .some((a) => a.type === 'textbox' && /CHECK MOUNTING HEIGHT/.test(a.text || '')), null, { timeout: SHOWN });

  // Select text, then Highlight, Underline and Strikethrough one line each.
  const marks = [['Highlight', 'textHighlight', 0], ['Underline', 'textUnderline', 1], ['Strikethrough', 'textStrikethrough', 2]];
  for (const [label, type, n] of marks) {
    await pick('Select Text');
    await toolIs('selectText');
    const at = await line(n);
    await finger([[at.left + 2, at.y], [(at.left + at.right) / 2, at.y], [at.right - 2, at.y]]);
    assert.equal((await now()).selected, true, `${label}: the line is selected`);
    await sheet();
    assert.equal(await item(label).isDisabled(), false, `${label} is offered with text selected`);
    await item(label).tap();
    before = await addedType(before, type);
  }

  // Escape and Back each leave a tool for Select; the drawing stays open.
  await pick('Freehand');
  await toolIs('draw');
  await page.keyboard.press('Escape');
  await toolIs('select');
  await pick('Freehand');
  await toolIs('draw');
  assert.equal(await page.evaluate(() => window.__ocuBack()), 'handled');
  await toolIs('select');
  assert.equal((await now()).documents, 1, 'Back left the tool, not the drawing');

  // Save from the menu: one write, checked against the file, holding the markups.
  await page.locator('.mobile-topbar-btn[aria-label="Menu"]').tap();
  await page.locator('.mobile-drawer.open').waitFor({ state: 'visible', timeout: SHOWN });
  await page.locator('.mobile-drawer-item', { hasText: /^\s*Save\s*$/ }).tap();
  await waitUntil(page, () => window.__disk.writes.length > 0, null, { timeout: 30_000 })
    .catch(() => assert.fail('Save wrote nothing'));
  await page.waitForTimeout(300);
  const writes = await page.evaluate(() => window.__disk.writes.map((w) => ({ checked: w.checked, data: w.data })));
  assert.equal(writes.length, 1, 'one write');
  assert.equal(writes[0].checked, true, 'through the checked route');
  const saved = await PDFDocument.load(Uint8Array.from(writes[0].data));
  const annots = saved.getPage(0).node.Annots();
  const subtypes = (annots ? annots.asArray() : []).map((ref) => saved.context.lookup(ref).get(PDFName.of('Subtype'))?.toString()).sort();
  for (const want of ['/FreeText', '/Highlight', '/Ink', '/StrikeOut', '/Underline']) {
    assert.ok(subtypes.includes(want), `the saved file holds a ${want} markup (has ${subtypes.join(' ')})`);
  }

  assert.deepEqual(errors, []);
  console.log(`Phone tools: Freehand, Text, Select text, Highlight, Underline and Strikethrough each made their markup by finger; Escape and Back left the tool; the checked save wrote ${subtypes.join(' ')}.`);
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
