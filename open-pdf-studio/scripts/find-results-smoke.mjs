// Find in a real browser, on a synthetic 60-sheet set: the first hit shows, the
// results list is readable and keeps the size it is dragged to, a click lands on
// the hit with the mark on its letters, and pages without text are listed.
//
//   node scripts/find-results-smoke.mjs      (from open-pdf-studio/)
//
// SHOTS=<directory> also saves pictures of the list.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { waitUntil } from './wait-until.mjs';

const SHEETS = 60;
const EMPTY = [7, 31];
const fixture = await PDFDocument.create();
const mono = await fixture.embedFont(StandardFonts.Courier);
const sans = await fixture.embedFont(StandardFonts.Helvetica);
const HIT = { page: 40, x: 1500, y: 700, size: 20, before: 'FEED PANEL ' };
for (let n = 1; n <= SHEETS; n++) {
  const page = fixture.addPage([2592, 1728]);
  // The sheet's own frame, and nothing to read on the sheets that are pictures.
  page.drawRectangle({ x: 40, y: 40, width: 2512, height: 1648, borderColor: rgb(0, 0, 0), borderWidth: 2 });
  if (EMPTY.includes(n)) continue;
  page.drawText(`E-${100 + n}`, { x: 2400, y: 70, size: 34, font: sans });
  for (let i = 0; i < 40; i++) page.drawText(`EACH CONTRACTOR SHALL CHECK AC UNIT ${n}-${i}`, { x: 100 + (i % 2) * 700, y: 1600 - i * 30, size: 12, font: sans });
  if (n % 4 === 0 && n !== HIT.page) page.drawText(`ROUTE CONDUIT TO HAC-${n} AT ROW END AND SEAL THE OPENING`, { x: 1500, y: 900, size: 16, font: mono });
  if (n === HIT.page) page.drawText(`${HIT.before}HACs FROM ROW B`, { x: HIT.x, y: HIT.y, size: HIT.size, font: mono });
}
const input = Array.from(await fixture.save());

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-find-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

async function run({ name, width, height, scale, theme, language, continuous }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  if (language) await page.evaluate(async (l) => (await import('/js/i18n/useTranslation.js')).changeLanguage(l), language);
  const rtl = await page.evaluate(() => document.documentElement.dir === 'rtl');
  assert.equal(rtl, language === 'ar');
  await page.evaluate(async (bytes) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('find.pdf');
    await loadPDF('find.pdf', index, Uint8Array.from(bytes));
  }, input);
  if (theme) {
    await page.evaluate(async (t) => {
      (await import('/js/core/state.ts')).state.preferences.theme = t;
      (await import('/js/core/preferences.js')).applyTheme(t);
    }, theme);
  }
  if (continuous) await page.evaluate(async () => (await import('/js/pdf/renderer.js')).setViewMode('continuous'));
  await page.evaluate(async () => (await import('/js/search/find-bar.js')).openFindBar());
  await page.locator('.find-bar .find-input').fill('HAC');
  await page.waitForFunction(() => document.querySelectorAll('.find-bar .find-group').length === 15 && !document.querySelector('.find-bar .find-progress'), null, { timeout: 60000 });
  const shot = async (part) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}-${part}.png`) }); };
  await shot('found');

  // Only the letters HAC: EACH, CHECK and AC are not hits.
  const marks = await page.locator('.find-bar .find-hit mark').allTextContents();
  assert.equal(marks.length, 15);
  assert.ok(marks.every((m) => m === 'HAC'), `marks: ${marks}`);

  // Readable: the text is not cut to nothing and the list is inside the window.
  const box = await page.locator('.find-bar .find-results-list').boundingBox();
  assert.ok(box.width >= 300 && box.height >= 200, `list ${box.width} x ${box.height}`);
  assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, 'list inside the window');
  const font = await page.locator('.find-bar .find-hit').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(font >= 12, `font ${font}`);

  // The size it is dragged to stays, also after the bar was closed.
  const grip = await page.locator('.find-size-grip').boundingBox();
  const out = rtl ? 1 : -1;
  const [gx, gy] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  await page.mouse.move(gx, gy); await page.mouse.down();
  await page.mouse.move(gx + out * 60, gy + 50, { steps: 5 }); await page.mouse.up();
  const larger = await page.locator('.find-bar .find-results.is-sized').boundingBox();
  assert.ok(Math.abs(larger.width - box.width) > 20, `width follows the grip: ${box.width} to ${larger.width}`);
  await shot('sized');
  await page.evaluate(async () => { const m = await import('/js/search/find-bar.js'); m.closeFindBar(); m.openFindBar(); });
  await page.locator('.find-bar .find-input').fill('HAC');
  await page.waitForFunction(() => document.querySelectorAll('.find-bar .find-group').length === 15);
  const again = await page.locator('.find-bar .find-results.is-sized').boundingBox();
  assert.ok(Math.abs(again.width - larger.width) < 2 && Math.abs(again.height - larger.height) < 2,
    `size kept: ${JSON.stringify(larger)} ${JSON.stringify(again)}`);

  // A click lands on the hit, and the mark sits on its letters.
  await page.locator(`.find-bar .find-group[data-page="${HIT.page}"] .find-hit`).click();
  await waitUntil(page, async (wanted) => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    return getActiveDocument().currentPage === wanted && !!document.querySelector('.search-highlight.current');
  }, HIT.page, { timeout: 15000 }).catch(async () => {
    throw new Error(`no mark: ${await page.evaluate(() => [...document.querySelectorAll('[class*=highlight]')].map((e) => e.className).slice(0, 8).join(' | '))}`);
  });
  await page.waitForTimeout(500);
  await shot('landed');
  const mark = await page.evaluate(() => {
    const el = document.querySelector('.search-highlight.current');
    const m = el.getBoundingClientRect(); const bar = document.querySelector('.find-bar').getBoundingClientRect(); const l = el.closest('.textLayer, .search-layer, [data-page]').getBoundingClientRect();
    return { left: (m.left - l.left) / l.width * 2592, right: (m.right - l.left) / l.width * 2592, seen: m.left >= 0 && m.top >= 0 && m.right <= innerWidth && m.bottom <= innerHeight,
      covered: m.right > bar.left && m.left < bar.right && m.bottom > bar.top && m.top < bar.bottom };
  });
  const letter = HIT.size * 0.6; // Courier
  const start = HIT.x + HIT.before.length * letter;
  assert.ok(Math.abs(mark.left - start) < letter / 2 && Math.abs(mark.right - (start + 3 * letter)) < letter / 2,
    `mark ${mark.left.toFixed(1)} to ${mark.right.toFixed(1)}, letters ${start} to ${start + 3 * letter}`);
  assert.ok(mark.seen, 'the hit is in view');
  assert.ok(!mark.covered, 'the list does not cover the hit');

  // Next goes on from the hit that was clicked.
  await page.locator('.find-bar .find-btn').nth(1).click();
  await waitUntil(page, async () => (await import('/js/core/state.ts')).getActiveDocument().currentPage === 44);

  // Sheets that hold no text are named.
  await page.locator('.find-bar .find-unread-header').click();
  const unread = await page.locator('.find-bar .find-unread-list .find-hit').evaluateAll((els) => els.map((el) => Number(el.dataset.page)));
  assert.deepEqual(unread, EMPTY);
  await shot('unread');
  assert.deepEqual(errors, []);
  await context.close();
  console.log(`ok ${name}`);
}

try {
  // Each in its own window; two at a time keeps this near half a minute.
  const cases = [
    { name: 'laptop', width: 1366, height: 768, scale: 1 },
    { name: 'scaled-150-light', width: 1280, height: 720, scale: 1.5, theme: 'light' },
    { name: 'scaled-200-arabic', width: 960, height: 600, scale: 2, language: 'ar' },
    { name: 'continuous', width: 1440, height: 900, scale: 1, continuous: true },
  ];
  const next = async () => { for (let c = cases.shift(); c; c = cases.shift()) await run(c); };
  await Promise.all([next(), next()]);
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
