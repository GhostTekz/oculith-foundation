// Tablet workspace regressions. Run in the editor with
// node scripts/oculith-tablet-workspace-smoke.mjs. All drawings are generated.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createServer as probePort } from 'node:net';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { createServer } from 'vite';
import { waitUntil } from './wait-until.mjs';

const pdf = await PDFDocument.create();
pdf.catalog.set(PDFName.of('PageLabels'), pdf.context.obj({ Nums: [0, { P: PDFString.of('S-'), S: 'D' }] }));
for (let i = 0; i < 12; i++) {
  const sheet = pdf.addPage([1224, 792]);
  sheet.drawText(`Plan ${i + 1}`, { x: 40, y: 750 });
  for (let j = 0; j < 12; j++) {
    const x = 120 + j * 32;
    sheet.node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Square', Rect: [x, 300, x + 25, 320], C: [1, 0, 0],
      Contents: PDFString.of(`Review ${i + 1}.${j + 1}`),
    })));
  }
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
    viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true,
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

  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await settle();
  };
  const back = async () => {
    assert.equal(await page.evaluate(async () => (await import('/js/input/android-back.js')).goBack()), 'handled');
    await settle();
  };
  // Check where a finger would actually land. Playwright's automatic
  // scrolling could otherwise rescue an unreachable toolbar or action.
  const reachable = async selector => {
    const issues = await page.locator(selector).evaluateAll(elements => elements.map(el => {
      const b = el.getBoundingClientRect();
      const { offsetTop: y, offsetLeft: x, width, height } = visualViewport;
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      if (b.left >= x && b.right <= x + width && b.top >= y && b.bottom <= y + height
          && b.height >= 48 && el.contains(hit)) return null;
      return [el.id || el.className, b.toJSON(), hit?.id || hit?.className];
    }));
    assert(issues.length >= selector.split(',').length, selector);
    assert.deepEqual(issues.filter(Boolean), [], selector);
  };
  const hidden = selector => page.locator(selector).waitFor({ state: 'detached' });
  await page.waitForFunction(() => drawing.annotations.length >= 12 && document.querySelector('#nav-sheet-chip'));
  await page.tap('#nav-drawer-markupsList');
  await page.tap('#tml-filters');
  await page.locator('#tml-filter-sheet').waitFor();
  assert(await page.evaluate(() => !!document.elementFromPoint(400, 180)?.closest('.modal-overlay')));
  await page.touchscreen.tap(400, 180);
  await reachable('#tml-filter-done');
  await page.keyboard.press('Escape');
  await hidden('#tml-filter-sheet');
  await page.tap('#tml-filters');
  await page.locator('#tml-filter-sheet .tml-filter-option').first().tap();
  await page.tap('#tml-filter-done');
  await hidden('#tml-filter-sheet');
  await page.tap('#tml-filters');
  await back();
  await hidden('#tml-filter-sheet');

  for (const [w, h] of [[1024, 352], [820, 430], [700, 352], [620, 250]]) {
    await resize(w, h);
    await reachable('#tml-close');
    await page.locator('.tml-row').nth(9).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await settle();
    await reachable('.tml-group:first-child .tml-row:nth-of-type(11)');
    await reachable('#tml-close');
  }
  await page.tap('#tml-close');
  await reachable('.tablet-strip-more, #nav-sheet-chip');
  // The last buttons no longer fit at this height. Scroll the strip
  // with one finger and make sure the end is reachable too.
  const strip = await page.locator('.tablet-strip').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type,
    touchPoints: y ? [{ x: strip.x + strip.width / 2, y }] : [] });
  await page.locator('.tablet-strip').evaluate(el => el.addEventListener('scrollend', () => { el.dataset.scrolled = '1'; }, { once: true }));
  await touch('touchStart', strip.y + strip.height - 8);
  for (let i = 1; i <= 10; i++) await touch('touchMove', strip.y + strip.height - 8 - (strip.height - 16) * i / 10);
  await touch('touchEnd');
  await page.waitForFunction(() => document.querySelector('.tablet-strip[data-scrolled]')?.scrollTop > 0);
  await page.locator('.tablet-strip button:last-child').last().scrollIntoViewIfNeeded();
  await reachable('.tablet-strip-column > button:last-child');
  await page.locator('.tablet-strip').evaluate(el => { el.scrollTop = 0; });
  await page.tap('.tablet-strip-more');
  await page.locator('#tablet-more-tools').waitFor();
  assert(await page.evaluate(() => document.activeElement.matches('.tablet-more-tile')));
  const first = await page.evaluate(() => document.activeElement.dataset.command);
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await page.evaluate(() => document.activeElement.dataset.command), first);
  await back();
  await hidden('#tablet-more-tools');

  await page.tap('#nav-sheet-chip');
  await page.locator('#tsi-list').waitFor();
  await page.fill('#tsi-search', 'S-9');
  await reachable('#tsi-close, #tsi-search, #tsi-list [data-page="9"]');
  await page.tap('#tsi-close');

  await resize(1280, 800);
  // The selection bar follows the annotation when a rotation refits the
  // drawing. Wait for the fitted view before aiming the next tap at it.
  await waitUntil(page, async () => !(await (await import('/js/pdf/renderer.js')).fitIsOff()));
  await settle();
  await page.evaluate(async () => {
    const a = drawing.annotations.find(item => item.page === 1);
    drawing.selectedAnnotation = a;
    drawing.selectedAnnotations = [a];
    (await import('/js/ui/panels/properties-panel.js')).showProperties(a);
  });
  const position = () => page.evaluate(() => {
    const a = drawing.selectedAnnotation;
    return [a?.id, a?.x, a?.y, drawing.undoStack.length];
  });
  const initial = await position();
  await page.tap('.tablet-opt-color[data-option="lineColor"]');
  const swatch = () => page.evaluate(() => document.activeElement.dataset.color);
  await settle();
  const before = await page.locator('.tablet-palette [tabindex="0"]').getAttribute('data-color');
  assert(before);
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.modal-dialog').count(), 0);
  await page.keyboard.press('ArrowRight');
  assert(await swatch());
  assert.notEqual(await swatch(), before);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Tab');
  assert(await page.evaluate(() => !!document.activeElement.closest('.tablet-opt-pop')));
  await page.keyboard.press('Escape');
  await hidden('.tablet-opt-pop');
  assert.equal(await page.locator('.modal-dialog').count(), 0);
  assert.deepEqual(await position(), initial);
  await page.locator('.tablet-opt-number').first().tap();
  await page.locator('.tablet-opt-pop .tablet-presets').waitFor();
  await settle();
  assert(await page.evaluate(() => !!document.activeElement.closest('.tablet-opt-pop')));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.modal-dialog').count(), 0);
  await page.keyboard.press('Escape');
  await hidden('.tablet-opt-pop');
  assert.deepEqual(await position(), initial);
  await settle();
  assert.deepEqual(await position(), initial);
  await page.tap('#tablet-selection-bar [data-action="properties"]');
  for (const [w, h] of [[1280, 800], [800, 1280], [700, 352], [620, 250]]) {
    await resize(w, h);
    await reachable('#tpp-close, #tpp-size-width, #nav-sheet-chip');
    await page.tap('#tpp-size-width');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'tpp-size-width');
  }
  await page.tap('#tpp-close');
  assert.deepEqual(await position(), initial);

  // A selection made before entering split view can open Properties
  // directly from Markups. Check the actual hit target above the list.
  await resize(560, 800);
  await waitUntil(page, async () => !(await (await import('/js/pdf/renderer.js')).fitIsOff()));
  await page.tap('#nav-drawer-markupsList');
  await page.waitForSelector('#tablet-markups.tml-sheet');
  await settle();
  const props = '#tablet-selection-bar [data-action="properties"]';
  await reachable(props + ', #tml-close');
  const bar = await page.locator('#tablet-selection-bar').boundingBox();
  const list = await page.locator('#tablet-markups').boundingBox();
  assert(bar.y + bar.height <= list.y, 'the selection bar overlaps the markup list');
  await page.tap('#tablet-selection-bar [data-action="more"]');
  await page.waitForSelector('#tablet-selection-menu');
  await settle();
  const more = await page.locator('#tablet-selection-menu').boundingBox();
  assert(more.height >= 48 && more.y + more.height <= list.y, 'selection menu covers Markups');
  await page.keyboard.press('Escape');
  await hidden('#tablet-selection-menu');
  await reachable(props + ', #tml-close');
  await page.tap(props);
  await page.waitForSelector('#tablet-properties[data-dock="sheet"]');
  await hidden('#tablet-markups');
  await reachable('#tpp-close');
  await page.tap('#tpp-close');
  assert.deepEqual(await position(), initial);

  // Emulate a keyboard that changes the visible area, leaving the layout
  // viewport at its original size. Check all actions, then dismiss the form.
  await resize(1280, 800);
  for (const name of ['setScale', 'extract-pages', 'preferences']) {
    await page.evaluate(async name => (await import('/js/solid/stores/dialogStore.js'))
      .openDialog(name, { currentPage: 1, totalPages: 12 }), name);
    await page.locator('.modal-dialog').waitFor();
    await page.evaluate(() => {
      Object.defineProperties(visualViewport, {
        offsetTop: { value: 210, configurable: true }, height: { value: 350, configurable: true },
      });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await settle();
    await reachable('.modal-close-btn, .modal-footer button');
    await back();
    await hidden('.modal-dialog');
    await page.evaluate(() => {
      delete visualViewport.offsetTop;
      delete visualViewport.height;
      visualViewport.dispatchEvent(new Event('resize'));
    });
  }
  assert.equal(await page.evaluate(() => drawing.modified), false);
  assert.deepEqual(errors, []);
  console.log('Tablet workspace passed: Markups, Filters, More, sheet search, colour keys, Properties, Set Scale, Extract Pages and Preferences.');
} finally {
  await browser?.close();
  await server.close();
}
