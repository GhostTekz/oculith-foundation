// Run from the editor with node scripts/tablet-markup-touch-smoke.mjs.
// A finger on the page starts a markup. A second finger can still turn
// that contact into navigation, including over ink with Eraser selected.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument, PDFName } from 'pdf-lib';
import { createServer } from 'vite';

const pdf = await PDFDocument.create();
pdf.addPage([900, 600]);
const server = await createServer({
  cacheDir: process.env.VITE_CACHE_DIR,
  server: { host: '127.0.0.1', port: await freePort(), hmr: false, watch: null,
    fs: { allow: [process.cwd(), realpathSync('node_modules')] } },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage({ viewport: { width: 1336, height: 938 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0] + '?mobile', { waitUntil: 'networkidle' });
  const client = await page.context().newCDPSession(page);
  const open = async (name, bytes) => page.evaluate(async ({ name, data }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { getActiveDocument, state } = await import('/js/core/state.ts');
    const { undoDepth, redoDepth } = await import('/js/core/undo-stacks.js');
    await loadPDF(name, createTab(name).index, Uint8Array.from(data));
    const doc = getActiveDocument();
    window.inspectSheet = () => ({
      zoom: doc.scale, ends: state.dimPoints, history: [undoDepth(doc), redoDepth(doc)],
      marks: doc.annotations.map(a => ({ id: a.id, type: a.type, kind: a.measureDimension,
        x: a.startX, y: a.startY, endX: a.endX, endY: a.endY, path: a.path })),
    });
  }, { name, data: Array.from(bytes) });
  const sheet = () => page.evaluate(() => inspectSheet());
  const command = id => page.evaluate(async id => {
    await (await import('/js/solid/commands/registry.js')).runCommand(id);
  }, id);
  const strip = async id => {
    const button = page.locator(`.tablet-strip-btn[data-command="${id}"]`);
    if (await button.isVisible()) await button.tap();
    else {
      await page.locator('.tablet-strip-more').tap();
      await page.locator(`.tablet-more-tile[data-command="${id}"]`).tap();
    }
    await page.waitForTimeout(150);
  };
  const touch = (type, points = []) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1, radiusX: 6, radiusY: 6, force: 1 })),
  });
  const drag = async (x, y, dx, dy, end = 'touchEnd') => {
    await touch('touchStart', [[x, y]]);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', [[x + dx * i / 8, y + dy * i / 8]]);
      await page.waitForTimeout(24);
    }
    await touch(end);
    await page.waitForTimeout(150);
  };
  const pinch = async () => {
    const before = await sheet();
    await touch('touchStart', [[400, 408], [570, 408]]);
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', [[400 - i * 12, 408], [570 + i * 12, 408]]);
      await page.waitForTimeout(38);
    }
    await touch('touchEnd');
    await page.waitForFunction(zoom => inspectSheet().zoom > zoom * 1.2, before.zoom);
    const after = await sheet();
    assert.deepEqual(after, { ...before, zoom: after.zoom }, 'pinch changed the drawing or its history');
    await command('view.fitPage');
    await page.waitForFunction(zoom => Math.abs(inspectSheet().zoom - zoom) < 0.001, before.zoom);
  };
  const tap = async (x, y) => { await page.touchscreen.tap(x, y); await page.waitForTimeout(120); };

  await open('Plan.pdf', await pdf.save());
  await strip('tools.markup.pen');
  // Finish a foreground task just after its progress card appears. The
  // next stroke must reach the drawing even while the notice is visible.
  await page.evaluate(async () => {
    const { startTask } = await import('/js/core/task-progress.js');
    window.readTask = startTask({ title: 'Prepare sheet', place: 'center', showAfterMs: 0 });
  });
  await page.waitForSelector('[data-task-scrim]');
  assert.equal(await page.evaluate(() => {
    window.readTask.done();
    delete window.readTask;
    return document.querySelector('[data-task-scrim]') === null;
  }), true, 'a finished task still blocks the pen');
  await drag(310, 408, 350, 0);
  const ink = await sheet();
  assert.equal(ink.marks[0].type, 'draw');
  await strip('tools.markup.eraser');
  await pinch();
  await drag(430, 300, 0, 240);
  assert.deepEqual((await sheet()).marks, []);
  await strip('edit.undo');
  assert.deepEqual((await sheet()).marks, ink.marks);
  await strip('edit.redo');
  assert.deepEqual((await sheet()).marks, []);
  await strip('edit.undo');

  await strip('tools.measure.length');
  await pinch();
  await drag(310, 210, 170, 0, 'touchCancel');
  assert.deepEqual((await sheet()).ends, []);
  await tap(260, 285);
  await page.tap('#tablet-undo-point');
  await page.waitForSelector('#tablet-undo-point', { state: 'hidden' });
  assert.deepEqual((await sheet()).ends, []);
  assert.deepEqual((await sheet()).marks, ink.marks);
  await tap(260, 285);
  assert.equal((await sheet()).ends.length, 1);
  await pinch();
  await tap(520, 285);
  await drag(290, 540, 210, 0);

  await strip('tools.markup.line');
  await tap(690, 290);
  await pinch();
  await tap(870, 290);
  await command('tools.measure.radius');
  await pinch();
  await tap(640, 590);
  assert.equal((await sheet()).marks.length, 4);
  await tap(800, 590);
  // A pen takes over from the finger. Each pair still makes one radius,
  // without needing to reselect the tool or touching the earlier markup.
  for (const x of [230, 390, 530, 690]) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await client.send('Input.dispatchMouseEvent', {
        type, x, y: 700, button: 'left', buttons: type === 'mousePressed' ? 1 : 0,
        pointerType: 'pen', clickCount: 1,
      });
      await page.waitForTimeout(70);
    }
  }
  const marks = (await sheet()).marks;
  assert.deepEqual(marks.map(a => a.kind || a.type),
    ['draw', 'measureDistance', 'measureDistance', 'line', 'radius', 'radius', 'radius']);
  const download = page.waitForEvent('download');
  await command('file.save');
  const saved = readFileSync(await (await download).path());
  const refs = (await PDFDocument.load(saved)).getPage(0).node.Annots();
  assert.deepEqual(refs.asArray().map((_, i) => String(refs.lookup(i).lookup(PDFName.of('Subtype')))),
    ['/Ink', '/Line', '/Line', '/Line', '/Line', '/Line', '/Line']);
  await open('Saved.pdf', saved);
  assert.deepEqual((await sheet()).marks, marks);
  assert.deepEqual(errors, []);
  console.log('Tablet pinch, cancellation, touch erase, undo, redo, measurement and save/reopen passed.');
} finally {
  await browser?.close();
  await server.close();
}
