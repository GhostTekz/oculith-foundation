// Drag a region (Page Labels from a region, recognition picks) and scroll
// during the drag: the box's start corner stays on the sheet where the drag
// began, its far corner at the pointer, and the region returned is the sheet
// between them, in page points. The sheet is drawn by PDF.js in place of the
// native renderer, so the single-page view pans it as the app does.
//   node scripts/region-pick-pan-smoke.mjs
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(path.join(tmpdir(), 'region-pick-pan-'));
const server = await createServer({ root: app, cacheDir: temp,
  server: { host: '127.0.0.1', port: await freePort(), hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-proxy-server'] });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await context.addInitScript(() => {
    window.addEventListener('ocudraw:ready', () => { window.__testReady = true; }, { once: true });
    window.__TAURI__ = {
      core: { invoke: async (command, args) => {
        if (command === 'render_pdf_page') {
          const { getActiveDocument } = await import('/js/core/state.ts');
          const { renderPageOffscreen } = await import('/js/pdf/exporter.js');
          const canvas = await renderPageOffscreen(args.pageIndex + 1, args.scale, { doc: getActiveDocument(), markeringen: false });
          const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
          const out = new Uint8Array(8 + image.data.length), head = new DataView(out.buffer);
          head.setUint32(0, canvas.width, true); head.setUint32(4, canvas.height, true); out.set(image.data, 8);
          canvas.width = canvas.height = 0;
          return out;
        }
        return null;
      } },
      event: { listen: async () => () => {} },
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) pdf.addPage([1600, 1200]);
  const bytes = [...await pdf.save()];
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__testReady, null, { timeout: 60_000 });
  await page.evaluate(async (source) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { state } = await import('/js/core/state.ts');
    const { index } = createTab('region-pick.pdf');
    await loadPDF('/tmp/region-pick.pdf', index, new Uint8Array(source));
    state.documents[state.activeDocumentIndex].filePath = '/tmp/region-pick.pdf';
  }, bytes);
  await page.waitForFunction(() => window.__pdfViewport?.active && window.__pdfViewport.zoom > 0, null, { timeout: 60_000 });
  // The launch screen gives way once the drawing is open (its offers declined).
  await page.waitForFunction(() => {
    const screen = document.getElementById('launch-screen');
    if (!screen || getComputedStyle(screen).display === 'none') return true;
    for (const b of screen.querySelectorAll('button')) if (/^not now$/i.test(b.textContent.trim())) b.click();
    return false;
  }, null, { timeout: 60_000, polling: 500 });
  // Zoomed in, so the sheet can pan both ways.
  await page.evaluate(async () => {
    const { setZoom } = await import('/js/pdf/renderer.js').catch(() => ({}));
    if (setZoom) await setZoom(1.5);
  });
  await page.waitForTimeout(500);
  const view = () => page.evaluate(() => { const v = window.__pdfViewport; return { x: v.offsetX, y: v.offsetY, zoom: v.zoom, page: v.pageNum }; });
  const box = () => page.evaluate(() => document.getElementById('canvas-container').getBoundingClientRect().toJSON());
  const screen = async (x, y) => { const v = await view(), r = await box(); return { x: r.left + v.x + x * v.zoom, y: r.top + v.y + y * v.zoom }; };
  const sheet = async (sx, sy) => { const v = await view(), r = await box(); return { x: (sx - r.left - v.x) / v.zoom, y: (sy - r.top - v.y) / v.zoom }; };

  // Drags start in the middle of what the view shows (zoomed in, the sheet's corner is off screen).
  const mid = async () => { const r = await box(), p = await sheet(r.left + r.width / 2, r.top + r.height / 2); return { x: Math.round(p.x), y: Math.round(p.y) }; };
  // Plain drag, no scroll: the region is the sheet between the corners.
  const pick = () => page.evaluate(() => { window.__pick = import('/js/tools/region-pick.js').then((m) => m.pickPageRegion()); });
  const picked = () => page.evaluate(() => Promise.race([window.__pick, new Promise((_, no) => setTimeout(() => no(new Error('the pick did not finish')), 10_000))]));
  await pick();
  await page.locator('#region-pick-overlay-root [tabindex]').waitFor({ timeout: 10_000 });
  const m = await mid();
  let a = await screen(m.x - 60, m.y - 40), b = await screen(m.x + 60, m.y + 40);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  let r = await picked();
  const near = (u, v, tol, what) => assert.ok(Math.abs(u - v) <= tol, `${what}: ${u} vs ${v}`);
  near(r.rect.x, m.x - 60, 1, 'plain x'); near(r.rect.y, m.y - 40, 1, 'plain y'); near(r.rect.width, 120, 1.5, 'plain width'); near(r.rect.height, 80, 1.5, 'plain height');

  // Drag, scroll the wheel mid-drag, release where the pointer is.
  await pick();
  await page.locator('#region-pick-overlay-root [tabindex]').waitFor({ timeout: 10_000 });
  const s0 = await mid(), X = s0.x - 60, Y = s0.y - 40;
  a = await screen(X, Y); b = await screen(X + 120, Y + 80);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 });
  const before = await view();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  const after = await view();
  const panned = after.x !== before.x || after.y !== before.y || after.zoom !== before.zoom;
  // The box on screen: its start corner still on the sheet's (X, Y).
  if (panned && after.page === before.page) {
    const drawn = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#region-pick-overlay-root div')].find((d) => d.style.border.includes('dashed'));
      return el ? el.getBoundingClientRect().toJSON() : null;
    });
    const start = await screen(X, Y);
    assert.ok(drawn, 'the box is still drawn after the scroll');
    near(Math.min(drawn.left, drawn.right), Math.min(start.x, b.x), 2, 'box start x stays on the sheet');
    near(Math.min(drawn.top, drawn.bottom), Math.min(start.y, b.y), 2, 'box start y stays on the sheet');
  }
  const end = await sheet(b.x, b.y);
  await page.mouse.move(b.x + 1, b.y + 1); await page.mouse.up();
  r = await picked();
  if (after.page !== before.page) {
    assert.equal(r, null, 'the view turned the sheet mid-drag: the drag is dropped, not measured across sheets');
  } else {
    near(r.rect.x, Math.min(X, end.x), 1.5, 'scrolled x'); near(r.rect.y, Math.min(Y, end.y), 1.5, 'scrolled y');
    near(r.rect.x + r.rect.width, Math.max(X, end.x + 1 / after.zoom), 2, 'scrolled far x');
    near(r.rect.y + r.rect.height, Math.max(Y, end.y + 1 / after.zoom), 2, 'scrolled far y');
  }
  assert.deepEqual(errors, []);
  console.log(`Region pick: plain drag exact; a scroll during the drag (${panned ? `view moved ${Math.round(after.x - before.x)},${Math.round(after.y - before.y)} px` : 'view did not move'}) keeps the start on the sheet and the end at the pointer.`);
} finally {
  await browser.close();
  await server.close();
  await rm(temp, { recursive: true, force: true });
}
