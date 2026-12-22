// Run from the editor with node scripts/oculith-sheet-names-mobile-smoke.mjs.
// Real touch input on a generated, marked-up set. No device or existing PDF.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createServer as probePort } from 'node:net';
import { chromium } from 'playwright';
import { PDFDocument, PDFString } from 'pdf-lib';
import { createServer } from 'vite';
import { LAYOUT_A, LAYOUT_B, titleBlockSet } from '../js/sets/title-block-read.testhulp.mjs';

const sheets = Array.from({ length: 88 }, (_, i) => ({
  number: `E-${101 + i}`, title: `POWER PLAN ${i + 1}`,
  turned: i % 9 === 1, layout: i === 28 ? 'B' : 'A', noText: i === 36,
}));
sheets[7].number = sheets[6].number;
sheets[11].split = ['E-', '112'];
const pdf = await PDFDocument.load(await titleBlockSet(sheets));
for (const [i, page] of pdf.getPages().entries()) {
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [40, 40, 60, 60], C: [1, 0, 0],
    Contents: PDFString.of(`Review page ${i + 1}`),
  })));
}
const probe = probePort();
await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const server = await createServer({
  cacheDir: process.env.VITE_CACHE_DIR,
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false, fs: { allow: [process.cwd(), realpathSync('node_modules')] } },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1150 }, hasTouch: true, isMobile: true,
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => window.addEventListener('ocudraw:ready', () => { window.ready = true; }, { once: true }));
  await page.goto(server.resolvedUrls.local[0] + '?mobile', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.ready);
  const load = async (name, bytes) => page.evaluate(async ({ name, bytes }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { index } = createTab(name);
    await loadPDF(name, index, Uint8Array.from(bytes));
    window.drawing = getActiveDocument();
  }, { name, bytes });
  await load('Set.pdf', Array.from(await pdf.save()));

  const cdp = await page.context().newCDPSession(page);
  const drag = async (a, b) => {
    const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', [a]);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', [{ x: a.x + (b.x - a.x) * i / 10, y: a.y + (b.y - a.y) * i / 10 }]);
    }
    await touch('touchEnd', []);
  };
  const mark = async (step, box, expected) => {
    await page.locator(`#sheet-naming-bar[data-step="${step}"]`).waitFor();
    const points = await page.evaluate(async ({ x, y, width, height }) => {
      const { paginaNaarClient } = await import('/js/pdf/weergave-ruimte.js');
      return [[x, y], [x + width, y + height]].map(([u, v]) => {
        const p = paginaNaarClient(drawing.currentPage, u, v, drawing);
        return { x: p.x, y: p.y };
      });
    }, box);
    await drag(...points);
    await page.locator('#sheet-naming-use:enabled').waitFor();
    assert.equal(await page.locator('#sheet-naming-read').textContent(), expected);
    await page.tap('#sheet-naming-use');
  };
  const review = page.locator('.sheet-names-dialog');
  const last = page.locator('#sheet-names-row-88 .sheet-names-title');
  await page.tap('#sheet-naming-yes');
  await mark('number', LAYOUT_A.number, sheets[0].number);
  await mark('title', LAYOUT_A.title, sheets[0].title);
  await review.waitFor();
  assert.equal(await review.locator('[data-page]').count(), sheets.length);
  for (const [n, flag] of [[8, 'duplicate'], [29, 'layout'], [37, 'noText']]) {
    assert.equal(await review.locator(`#sheet-names-row-${n} [data-flag="${flag}"]`).count(), 1);
  }
  await page.tap('#sheet-names-read');
  await mark('number', LAYOUT_B.number, sheets[28].number);
  await mark('title', LAYOUT_B.title, sheets[28].title);
  await review.waitFor();
  const values = await review.locator('[data-page]').evaluateAll(rows =>
    rows.map(row => [...row.querySelectorAll('[data-field]')].map(input => input.value)));
  assert.deepEqual(values, sheets.map(s => s.noText ? ['', ''] : [s.number, s.title]));

  // Check actual tap targets. A footer entirely outside the visual viewport
  // still has a layout box and would pass a simple element visibility check.
  const check = async () => {
    const result = await page.evaluate(() => {
      const dialog = document.querySelector('.modal-dialog');
      const { offsetTop: y, offsetLeft: x, width, height } = visualViewport;
      const box = dialog.getBoundingClientRect();
      const body = dialog.querySelector('.modal-body');
      const list = dialog.querySelector('#sheet-names-list, .sheet-links-table-wrap');
      const actions = [...dialog.querySelectorAll('.modal-close-btn, .modal-footer button')];
      return {
        inside: box.top >= y + 16 && box.left >= x + 16 && box.bottom <= y + height - 16 && box.right <= x + width - 16,
        fixed: dialog.scrollHeight <= dialog.clientHeight + 1,
        oneScroll: [body, list].filter(el => el.scrollHeight > el.clientHeight + 1).length,
        blocked: actions.filter(button => {
          const b = button.getBoundingClientRect();
          return b.height < 48 || !button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
        }).map(button => button.outerHTML),
      };
    });
    assert.deepEqual(result, { inside: true, fixed: true, oneScroll: 1, blocked: [] });
  };
  const scrollReview = async () => {
    const body = page.locator('.modal-body');
    const b = await body.boundingBox();
    // A touch during inertial scrolling stops it. Wait for the scroll to
    // finish before checking the next tap on a dialog action.
    await body.evaluate(el => el.addEventListener('scrollend', () => { el.dataset.scrolled = 'true'; }, { once: true }));
    await drag({ x: b.x + 50, y: b.y + b.height - 20 }, { x: b.x + 50, y: b.y + 20 });
    await page.waitForFunction(() => document.querySelector('.modal-body[data-scrolled]')?.scrollTop > 0);
    await check();
  };
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(([w, h]) => visualViewport.width === w && visualViewport.height === h, [width, height]);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await check();
  };
  for (const [width, height] of [[1600, 1150], [1150, 1600], [1280, 800], [800, 1280], [700, 352], [620, 250]]) {
    await resize(width, height);
  }
  await resize(1280, 800);
  await last.tap();
  // Simulate an Android visual viewport panned over an unchanged layout.
  const keyboard = show => page.evaluate(show => {
    for (const [property, value] of [['height', 435], ['offsetTop', 190]]) {
      if (show) Object.defineProperty(visualViewport, property, { configurable: true, value });
      else delete visualViewport[property];
    }
    visualViewport.dispatchEvent(new Event('resize'));
    return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, show);
  await keyboard(true);
  await check();
  assert(await last.evaluate(el => {
    const b = el.getBoundingClientRect();
    return document.activeElement === el && document.elementFromPoint(b.left + 10, b.top + b.height / 2) === el;
  }), 'the keyboard leaves the current field in view');
  await last.fill('CORRECTED TITLE');
  await page.tap('#sheet-names-apply');
  await review.waitFor({ state: 'detached' });
  await keyboard(false);
  assert.equal(await page.evaluate(() => drawing.undoStack.length), 1);
  const bytes = await page.evaluate(async () => Array.from(await (await import('/js/pdf/saver.js')).savedPdfBytes(drawing)));
  const saved = await PDFDocument.load(Uint8Array.from(bytes));
  assert(saved.getPages().every(p => p.node.Annots()?.size() === 1), 'the markup on every page is kept');
  await load('Saved.pdf', bytes);
  const names = await page.evaluate(async () => {
    const { documentSheetNames } = await import('/js/sets/sheet-names-app.js');
    const { numbers, titles } = await documentSheetNames(drawing);
    return { numbers, titles, bookmarks: drawing.bookmarks.length };
  });
  sheets[87].title = 'CORRECTED TITLE';
  assert.deepEqual(names.numbers, sheets.map(s => s.noText ? '' : s.number));
  assert.deepEqual(names.titles, sheets.map(s => s.noText ? '' : s.title));
  assert.equal(names.bookmarks, sheets.length - 1);

  await page.setViewportSize({ width: 700, height: 352 });
  for (const exit of ['#sheet-names-cancel', '.modal-close-btn', 'Escape', 'Back']) {
    await page.evaluate(async () => (await import('/js/sets/sheet-naming-flow.js')).openSheetNames());
    await review.waitFor();
    await check();
    if (exit === '#sheet-names-cancel') await scrollReview();
    if (exit === 'Escape' || exit === 'Back') await last.fill('DISCARD THIS EDIT');
    if (exit === 'Back') {
      assert.equal(await page.evaluate(async () => (await import('/js/input/android-back.js')).goBack()), 'handled');
    } else if (exit === 'Escape') await page.keyboard.press('Escape');
    else await page.tap(exit);
    await review.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => drawing.modified), false);
    assert.equal(await page.evaluate(async () => (await import('/js/sets/sheet-naming-flow.js')).namingSession()), null);
  }

  assert.equal(await page.evaluate(async () => {
    const { documentSheetNames } = await import('/js/sets/sheet-names-app.js');
    return (await documentSheetNames(drawing)).titles.at(-1);
  }), 'CORRECTED TITLE');

  // Page Labels > Create from Page Region has a distinct review table.
  await page.evaluate(async labels => {
    const { openDialog } = await import('/js/solid/stores/dialogStore.js');
    openDialog('page-labels', { labels, original: labels.map(() => ''), proposal: labels.map(found => ({ found })) });
  }, names.numbers);
  await page.locator('#page-labels-table').waitFor();
  await check();
  await scrollReview();
  await page.tap('.modal-close-btn');
  await page.locator('#page-labels-table').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('Sheet review passed: 88 annotated sheets, touch, keyboard, orientations, Apply, save, reopen and dismiss.');
} finally {
  await browser?.close();
  await server.close();
}
