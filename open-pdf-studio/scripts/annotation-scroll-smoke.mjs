// Scroll an annotation to the centre of the editor, including the second
// page of a spread and narrower sheets centred under a wider one.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { waitUntil } from './wait-until.mjs';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const directory = await mkdtemp(join(tmpdir(), 'annotation-scroll-'));
const pdf = await PDFDocument.create();
for (const size of [[1400, 900], [1180, 820], [1224, 792], [1760, 1040]]) {
  pdf.addPage(size).drawCircle({ x: 620, y: size[1] - 360, size: 6 });
}
const file = join(directory, 'mixed.pdf');
await writeFile(file, await pdf.save());
const server = await createServer({ cacheDir: join(directory, 'cache'), logLevel: 'error',
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false,
    fs: { allow: [process.cwd(), await realpath('node_modules')] } } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.continue() : route.abort());
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.draw-open-button').click();
  await (await chooser).setFiles(file);
  await page.locator('#pdf-container.visible').waitFor();

  for (const [mode, zoom, rotation] of [['facing', 1.5, 0], ['book', 2, 90], ['continuous', 1.75, 0], ['single', 2, 90]]) {
    await page.evaluate(async ({ mode, zoom, rotation }) => {
      const { getActiveDocument } = await import('/js/core/state.ts');
      const { goToPage, setViewMode, setZoom } = await import('/js/pdf/renderer.js');
      const { scrollToAnnotation } = await import('/js/ui/panels/annotations-list.js');
      const doc = getActiveDocument();
      doc.viewRotation = rotation;
      await setViewMode(mode);
      await goToPage(mode === 'facing' ? 2 : 3);
      await setZoom(zoom);
      scrollToAnnotation({ type: 'box', x: 614, y: 354, width: 12, height: 12, page: 3 });
    }, { mode, zoom, rotation });
    // Allow native smooth scrolling to finish. Read the drawn page's
    // position in CSS pixels, independent of the scroll-offset calculation.
    await waitUntil(page, async ({ mode, zoom, rotation }) => {
      const { getActiveDocument } = await import('/js/core/state.ts');
      const { paginaNaarClient, paginaOorsprong } = await import('/js/pdf/weergave-ruimte.js');
      const doc = getActiveDocument();
      const layout = doc.facingSpread ? 'facing' : doc.bookSpread ? 'book' : doc.viewMode;
      if (layout !== mode || doc.viewRotation !== rotation || paginaOorsprong(3)?.schaal !== zoom) return false;
      const centre = paginaNaarClient(3, 620, 360);
      const view = document.getElementById('pdf-container');
      const r = view.getBoundingClientRect();
      return centre && Math.abs(centre.x - r.left - view.clientLeft - view.clientWidth / 2) < 2
        && Math.abs(centre.y - r.top - view.clientTop - view.clientHeight / 2) < 2;
    }, { mode, zoom, rotation }, { timeout: 4_000, what: `centred annotation in ${mode} at ${zoom * 100}% rotated ${rotation}°` });
    if (mode === 'facing') {
      // Pan farther across the right page than the original canvas margin.
      // The clipped overlay must follow the page with the left page
      // remaining the navigation anchor for this spread.
      await page.evaluate(() => {
        const view = document.getElementById('pdf-container');
        view.scrollLeft = view.scrollWidth;
      });
      await waitUntil(page, async () => {
        const { getActiveDocument } = await import('/js/core/state.ts');
        const { paginaNaarClient } = await import('/js/pdf/weergave-ruimte.js');
        const target = paginaNaarClient(3, 1170, 360);
        const view = document.getElementById('pdf-container').getBoundingClientRect();
        const canvas = document.querySelector('#continuous-container [data-page="3"] .annotation-canvas');
        const clip = canvas?.getBoundingClientRect();
        return getActiveDocument().currentPage === 2 && target && clip && target.x > view.left && target.x < view.right &&
          target.x > clip.left && target.x < clip.right && target.y > clip.top && target.y < clip.bottom;
      }, null, { timeout: 4_000, what: 'right-page overlay covers a panned annotation and the facing spread stays on page 2' });
    }
  }
  assert.deepEqual(errors, []);
  console.log('Annotation scroll smoke passed in facing, book, continuous and single-page views.');
} finally {
  await browser?.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
