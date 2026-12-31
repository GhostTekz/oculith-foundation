import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { createServer } from 'vite';
import { waitUntil } from './wait-until.mjs';
import { checkMarkupLayer } from './markup-layer-check.mjs';

const directory = await mkdtemp(join(tmpdir(), 'markup-gestures-'));
const pdfPath = join(directory, 'review-sheet.pdf');
const pdf = await PDFDocument.create();
pdf.addPage([740, 460]).drawText('Check the note', { x: 280, y: 404, size: 15 });
pdf.addPage([740, 460]);
await writeFile(pdfPath, await pdf.save());

let server;
let browser;
try {
  server = await createServer({ server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false, watch: null }, logLevel: 'error' });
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
  // The container is visible during first paint. Input is blocked until
  // the loading overlay lifts, even if the canvas already has dimensions.
  await page.locator('body:not(:has(.loading-overlay.visible)) #pdf-container.visible').waitFor({ timeout: 15000 });
  assert.match(await page.locator('.properties-toolbar .ptb-doc-name').innerText(), /review-sheet\.pdf/);
  const tool = (name) => page.evaluate(async name => {
    const { setTool } = await import('/js/tools/manager.js');
    document.activeElement.blur();
    setTool(name);
  }, name);
  const move = async (x, y, steps = 1) => {
    const point = await page.evaluate(async ([x, y]) =>
      (await import('/js/pdf/weergave-ruimte.js')).paginaNaarClient(1, x, y), [x, y]);
    await page.mouse.move(point.x, point.y, { steps });
  };
  const click = async (x, y) => {
    await move(x, y);
    await page.mouse.down();
    await page.mouse.up();
  };
  const checkCount = async count => {
    await waitUntil(page, async n =>
      (await import('/js/core/state.ts')).getActiveDocument().annotations.length === n, count);
  };

  // A cancelled drag has no provisional copy, no geometry change and no
  // extra undo step. The first Undo must remove the original box.
  await tool('box');
  await move(110, 100);
  await page.mouse.down();
  await move(260, 240, 5);
  await page.mouse.up();
  await checkCount(1);
  await tool('select');
  // First move directly from a markup to text. No intervening move over
  // blank paper is required to make that word selectable.
  await move(290, 50);
  const label = page.locator('.textLayer span').filter({ hasText: 'Check the note' }).first();
  await label.waitFor({ state: 'visible' });
  const r = await label.boundingBox();
  const tx = r.x + 2;
  const ty = r.y + r.height / 2;
  await move(110, 153);
  assert.equal(await label.evaluate(s => getComputedStyle(s).pointerEvents), 'none');
  await page.mouse.move(tx, ty);
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [tx, ty]), 'SPAN');
  await page.mouse.down();
  await page.mouse.move(r.x + r.width - 2, ty, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), 'Check the note');
  await click(110, 153);
  await page.keyboard.down('Control');
  await page.mouse.down();
  await move(170, 185, 4);
  await checkCount(2);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.keyboard.up('Control');
  await checkCount(1);
  await page.keyboard.press('Control+z');
  await checkCount(0);
  await page.keyboard.press('Control+y');
  await checkCount(1);

  await tool('select');
  await click(110, 153);
  await page.evaluate(async () => (await import('/js/solid/commands/window.js')).revealPanel('toolChest'));
  const add = page.locator('.tc-add-selected:visible').first();
  await add.focus();
  await page.keyboard.press('Enter');
  const name = page.locator('.sp-my-tools-form input:focus');
  await name.waitFor();
  assert.equal(await name.evaluate(el => el.selectionEnd - el.selectionStart), (await name.inputValue()).length);
  await page.keyboard.type('Review rectangle');
  await page.keyboard.press('Enter');
  const saved = await page.evaluate(async () =>
    (await import('/js/tools/tool-chest-presets.js')).getToolChestPresets()
      .filter(p => p.name === 'Review rectangle').map(p => p.tool));
  assert.deepEqual(saved, ['box']);
  await add.click();
  await name.waitFor();
  await click(350, 136);
  await page.locator('.sp-my-tools-form:visible').waitFor({ state: 'hidden' });
  await click(110, 153);
  await page.evaluate(async () => (await import('/js/solid/stores/dialogStore.js')).openDialog('multiply'));
  await page.locator('#multiply-count:focus').waitFor();
  await page.keyboard.type('3');
  await page.locator('#multiply-dx').fill('26');
  await page.locator('#multiply-dy').fill('10');
  await page.keyboard.press('Enter');
  await checkCount(4);
  await page.keyboard.press('Control+z');
  await checkCount(1);

  for (const type of ['filledArea', 'raceway']) {
    await tool(type);
    await click(80, 96);
    await click(312, 96);
    await click(312, 226);
    await click(80, 226);
    await page.keyboard.press('Enter');
    await checkCount(2);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await checkCount(1);
    await page.keyboard.press('Control+y');
    await checkCount(2);
    await page.keyboard.press('Control+z');
    await checkCount(1);
  }

  await tool('issuePin');
  await click(330, 185);
  await page.locator('#issue-title:focus').waitFor();
  await page.keyboard.type('Verify support');
  await page.locator('#issue-save').click();
  await checkCount(2);
  assert.equal(await page.evaluate(async () =>
    (await import('/js/core/state.ts')).getActiveDocument().annotations.at(-1).issue.title), 'Verify support');

  // Stress a dense synthetic sheet. Timings are diagnostic, correctness is
  // asserted on the live preview, a same-count style change and release.
  for (const mode of ['single', 'continuous']) {
    await tool('box');
    await page.evaluate(async mode => {
      const { getActiveDocument } = await import('/js/core/state.ts');
      const { createAnnotation } = await import('/js/annotations/factory.js');
      const doc = getActiveDocument();
      doc.selectedAnnotations = [];
      doc.selectedAnnotation = null;
      const seed = createAnnotation({ type: 'circle', page: 1, width: 2, height: 2, lineWidth: 1 });
      doc.annotations = Array.from({ length: 16000 }, (_, i) => ({
        ...seed, id: 'dot-' + i, x: 4 + 3 * (i % 160), y: 4 + 3 * Math.floor(i / 160),
      }));
      doc.annotations.push(createAnnotation({ type: 'box', page: 1, x: 25, y: 25, width: 40,
        height: 40, fillColor: '#ff0000', opacity: 1, fillOpacity: 1 }));
      await (await import('/js/pdf/renderer.js')).setViewMode(mode);
    }, mode);
    const canvas = mode === 'single' ? '#annotation-canvas' : '.page-wrapper[data-page="1"] .annotation-canvas';
    await page.locator(canvas).waitFor({ state: 'visible' });
    for (const color of ['#ff0000', '#0000ff']) {
      await page.evaluate(async ({ color, mode }) => {
        const { getActiveDocument } = await import('/js/core/state.ts');
        const render = await import('/js/annotations/rendering.js');
        getActiveDocument().annotations[16000].fillColor = color;
        if (mode === 'single') render.redrawAnnotations();
        else render.redrawContinuous();
      }, { color, mode });
      await tool('box');
      await move(275, 100);
      await page.mouse.down();
      const metrics = await page.evaluate(async selector => {
        const { paginaNaarClient } = await import('/js/pdf/weergave-ruimte.js');
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const canvas = document.querySelector(selector);
        const ctx = canvas.getContext('2d');
        const xs = [];
        await frame();
        for (let i = 1; i <= 22; i++) {
          const { x, y } = paginaNaarClient(1, 275 + i * 4, 100 + i * 5);
          const before = performance.now();
          canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, pointerType: 'mouse',
            isPrimary: true, buttons: 1, clientX: x, clientY: y }));
          await frame();
          xs.push(performance.now() - before);
        }
        const r = canvas.getBoundingClientRect();
        const sample = paginaNaarClient(1, 44, 44);
        const pixel = ctx.getImageData((sample.x - r.left) * canvas.width / r.width,
          (sample.y - r.top) * canvas.height / r.height, 1, 1).data;
        xs.sort((a, b) => a - b);
        return { median: Math.round(xs[11]), p95: Math.round(xs[20]), max: Math.round(xs.at(-1)), rgb: [...pixel.slice(0, 3)] };
      }, canvas);
      console.log(mode, metrics);
      assert.deepEqual(metrics.rgb, color === '#ff0000' ? [255, 0, 0] : [0, 0, 255]);
      await move(363, 210);
      await page.mouse.up();
      const size = await page.evaluate(async () => {
        const doc = (await import('/js/core/state.ts')).getActiveDocument();
        const { type, width, height } = doc.annotations.at(-1);
        return { type, width, height };
      });
      assert.equal(size.type, 'box');
      assert.ok(size.width > 0 && size.height > 0);
    }
  }
  await checkMarkupLayer(page);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.close();
  await rm(directory, { recursive: true, force: true });
}
