import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { createServer } from 'vite';

const directory = await mkdtemp(join(tmpdir(), 'markup-palette-'));
const pdfPath = join(directory, 'review-sheet.pdf');
const pdf = await PDFDocument.create();
pdf.addPage([612, 792]);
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
  const width = page.locator('.properties-toolbar .ptb-width input');
  // The ellipse tool and a selected shape edit different targets. Exercise
  // the actual palette, canvas, properties shortcut and undo, including Shift.
  const press = async key => {
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press(key);
  };
  const swatch = field => page.locator(`.properties-toolbar [data-field="${field}"] .ptb-swatch`);
  const choose = async (field, color) => {
    await swatch(field).click();
    await page.locator(`.ptb-pop-layer [data-color="${color}"]`).click();
  };
  const lastShape = () => page.evaluate(async () => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    const { type, width, height, lineWidth, strokeColor, fillColor, opacity } = getActiveDocument().annotations.at(-1);
    return { type, width, height, lineWidth, strokeColor, fillColor, opacity };
  });
  const drag = async (x, y, shift = false) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 100, y + 60, { steps: 5 });
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
  };
  await press('Escape');
  await press('e');
  await swatch('line').waitFor();
  await press('F12');
  await swatch('line').click();
  const palette = page.locator('.ptb-pop-layer');
  assert.equal(await palette.locator('[data-color]').count(), 42);
  await palette.locator('[data-color]:focus').waitFor();
  const focused = () => palette.locator('[data-color]:focus').getAttribute('data-color');
  const start = await focused();
  await page.keyboard.press('ArrowRight');
  const moved = await focused();
  assert.notEqual(moved, start);
  await page.keyboard.press('Tab');
  await palette.locator('[data-action="custom"]:focus').waitFor();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await focused(), moved);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  await choose('line', '#0000ff');
  await width.fill('3');
  await width.press('Enter');
  const area = await page.locator('#pdf-canvas').boundingBox();
  await drag(area.x + 64, area.y + 240, true);
  const circle = await lastShape();
  assert.equal(circle.type, 'circle');
  assert.ok(circle.width > 0);
  assert.equal(circle.width, circle.height);
  assert.equal(circle.strokeColor, '#0000ff');
  assert.equal(circle.lineWidth, 3);
  assert.equal(circle.opacity, 1);
  await press('Escape');
  await press('r');
  await choose('fill', '#ff00ff');
  const x = area.x + 230, y = area.y + 65;
  await drag(x, y);
  await press('Escape');
  await page.mouse.click(x + 25, y + 25);
  const centerAlpha = () => page.locator('#annotation-canvas').evaluate((canvas, point) => {
    const rect = canvas.getBoundingClientRect();
    const i = (point.x - rect.x) * canvas.width / rect.width;
    const j = (point.y - rect.y) * canvas.height / rect.height;
    return canvas.getContext('2d').getImageData(i, j, 1, 1).data[3];
  }, { x: x + 25, y: y + 25 });
  const clear = page.locator('.properties-toolbar .ptb-nofill');
  assert.equal(await clear.getAttribute('aria-pressed'), 'false');
  assert.equal((await lastShape()).fillColor, '#ff00ff');
  assert.ok(await centerAlpha() > 0);
  await clear.click();
  assert.equal(await clear.getAttribute('aria-pressed'), 'true');
  assert.equal((await lastShape()).fillColor, null);
  assert.equal(await centerAlpha(), 0);
  await press('Control+z');
  assert.equal((await lastShape()).fillColor, '#ff00ff');
  await press('Control+y');
  assert.equal((await lastShape()).fillColor, null);
  // The rectangle colour must never reach the previous tool's defaults.
  await press('Escape');
  await press('e');
  await swatch('fill').waitFor();
  assert.equal(await swatch('fill').getAttribute('data-value'), 'none');
  // Inspect the switch in the same task, before the new tool's asynchronous
  // preferences can hide an old palette that is still accepting clicks.
  const transition = await page.evaluate(async () => {
    const { setTool } = await import('/js/tools/manager.js');
    const { getCurrentAnnotation } = await import('/js/solid/stores/propertiesStore.js');
    const target = () => getCurrentAnnotation()?.type ?? null;
    const before = target();
    setTool('box');
    const rectangle = target();
    setTool('select');
    return { before, rectangle, select: target() };
  });
  assert.equal(transition.before, 'circle');
  assert.notEqual(transition.rectangle, 'circle');
  assert.equal(transition.select, null);
  assert.deepEqual(errors, []);
  console.log('Markup palette, ellipse defaults, Shift and clearing selected fills passed');
} finally {
  await browser?.close();
  await server?.close();
  await rm(directory, { recursive: true, force: true });
}
