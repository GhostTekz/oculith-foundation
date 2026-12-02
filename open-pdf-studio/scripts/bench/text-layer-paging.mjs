// Paging through heavy sheets in the browser: how long each next sheet takes
// to come on screen while the user moves on after looking at a sheet for a
// moment. A sheet's PDF.js text read and its text layer hold the PDF.js
// worker and the window, so this is the cost they put on paging.
//
// For each page change it records, from the call to goToPage():
//   bitmapMs  the new sheet is on screen (perf 'page.bitmap' in the desktop
//             raster path, 'page.paint' in a browser)
//   longestTaskMs  the longest task of the window meanwhile
// and, once at the end, the window's longest task over the whole run.
//
// Usage (from open-pdf-studio/):
//   node scripts/bench/text-layer-paging.mjs [file.pdf] [--sheets 6] [--pages 6]
//        [--from 1] [--dwell 1500] [--items 6000] [--segments 150000] [--out result.json]
// Without a file it makes a synthetic set (pdf-lib: vector linework and short
// text labels, no real drawing content). --dwell is how long each sheet stays
// on screen before the next one (the pointer stays off the sheet); --from is
// the first sheet shown, --pages how many sheets after it are paged to.
// Env: CHROMIUM_PATH (default /usr/bin/chromium).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PDFDocument, StandardFonts, pushGraphicsState, popGraphicsState } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const valueFlags = new Set(['--from', '--sheets', '--pages', '--dwell', '--items', '--segments', '--out']);
const file = args.find((a, i) => !a.startsWith('--') && !valueFlags.has(args[i - 1]));
const SHEETS = Number(opt('sheets', 6));
const FROM = Number(opt('from', 1));
const PAGES = Number(opt('pages', 5));
const DWELL = Number(opt('dwell', 1500));
const ITEMS = Number(opt('items', 6000));
const SEGMENTS = Number(opt('segments', 150000));
const OUT = opt('out', null);
const STEP_TIMEOUT = 120000;

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-text-paging-'));

async function syntheticSet() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32; };
  const [W, H] = [3024, 2160];
  for (let n = 1; n <= SHEETS; n++) {
    const sheet = pdf.addPage([W, H]);
    const ops = ['0.4 w'];
    for (let i = 0; i < SEGMENTS; i++) {
      const x = random() * W, y = random() * H;
      ops.push(`${x.toFixed(1)} ${y.toFixed(1)} m ${(x + random() * 40 - 20).toFixed(1)} ${(y + random() * 40 - 20).toFixed(1)} l S`);
    }
    const lines = pdf.context.flateStream(ops.join('\n'));
    sheet.node.addContentStream(pdf.context.register(lines));
    sheet.pushOperators(pushGraphicsState());
    for (let i = 0; i < ITEMS; i++) {
      sheet.drawText(`C-${n}${i % 97} ${i}`, { x: 20 + random() * (W - 80), y: 20 + random() * (H - 40), size: 5, font });
    }
    sheet.pushOperators(popGraphicsState());
    sheet.drawText(`SHEET ${n}`, { x: 60, y: H - 80, size: 36, font });
  }
  const path = join(directory, 'heavy-set.pdf');
  await writeFile(path, await pdf.save());
  return path;
}

const pdfPath = file ? resolve(file) : await syntheticSet();
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
const result = { file: file ? 'given' : { sheets: SHEETS, items: ITEMS, segments: SEGMENTS }, dwellMs: DWELL, steps: [] };
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message.slice(0, 200)));
  result.textLayerLog = [];
  page.on('console', (m) => { const t = m.text(); if (/^\[PERF\] text layer p\d+: \d+ items/.test(t)) result.textLayerLog.push(t.slice(7)); });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.__benchTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__benchTasks.push([e.startTime, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  });
  // Open through the file chooser, as a user does.
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Control+o');
  await (await chooser).setFiles(pdfPath);
  await page.evaluate(async () => {
    window.__benchShown = (snap) => Math.max(snap.ops['page.bitmap']?.count || 0, snap.ops['page.paint']?.count || 0);
    window.__bench = { ...(await import('/js/core/perf.js')), ...(await import('/js/core/state.ts')) };
  });
  await page.waitForFunction(() => {
    const doc = window.__bench.getActiveDocument();
    return !!doc?.pdfDoc && window.__benchShown(window.__bench.perfSnapshot()) >= 1;
  }, null, { timeout: STEP_TIMEOUT, polling: 100 });
  // Pointer off the sheet (the Navigation bar side).
  await page.mouse.move(5, 995);
  const numPages = await page.evaluate(async () => (await import('/js/core/state.ts')).getActiveDocument().pdfDoc.numPages);
  const last = Math.min(FROM + PAGES, numPages);
  if (FROM > 1) {
    await page.evaluate(async ({ from, timeout }) => {
      const { perfSnapshot } = await import('/js/core/perf.js');
      const before = window.__benchShown(perfSnapshot());
      (await import('/js/pdf/renderer.js')).goToPage(from);
      const t0 = performance.now();
      while ((window.__benchShown(perfSnapshot())) <= before && performance.now() - t0 < timeout) {
        await new Promise((r) => setTimeout(r, 50));
      }
    }, { from: FROM, timeout: STEP_TIMEOUT });
  }
  await page.waitForTimeout(DWELL);
  for (let target = FROM + 1; target <= last; target++) {
    const step = await page.evaluate(async ({ target, timeout }) => {
      const { perfSnapshot } = await import('/js/core/perf.js');
      const { goToPage } = await import('/js/pdf/renderer.js');
      const before = window.__benchShown(perfSnapshot());
      const t0 = performance.now();
      goToPage(target);
      while ((window.__benchShown(perfSnapshot())) <= before) {
        if (performance.now() - t0 > timeout) return { target, bitmapMs: null };
        await new Promise((r) => setTimeout(r, 20));
      }
      const bitmapMs = Math.round(performance.now() - t0);
      const tasks = window.__benchTasks.filter(([s]) => s >= t0);
      return { target, bitmapMs, longestTaskMs: Math.round(Math.max(0, ...tasks.map(([, d]) => d))) };
    }, { target, timeout: STEP_TIMEOUT });
    console.log(`page ${String(step.target).padStart(3)}  on screen ${String(step.bitmapMs).padStart(6)} ms  longest task ${String(step.longestTaskMs).padStart(5)} ms`);
    result.steps.push(step);
    await page.waitForTimeout(DWELL);
  }
  result.longestTaskMs = await page.evaluate(() => Math.round(Math.max(0, ...window.__benchTasks.map(([, d]) => d))));
  result.textLayerPerf = await page.evaluate(async () => {
    const ops = (await import('/js/core/perf.js')).perfSnapshot().ops;
    return { built: ops['page.textLayer'] || null };
  });
  const times = result.steps.map((s) => s.bitmapMs).filter((v) => v != null).sort((a, b) => a - b);
  result.medianMs = times[Math.floor(times.length / 2)] ?? null;
  result.maxMs = times.at(-1) ?? null;
  console.log(`median ${result.medianMs} ms, max ${result.maxMs} ms, longest task ${result.longestTaskMs} ms, text layers built: ${result.textLayerLog.length}`);
  for (const line of result.textLayerLog) console.log(`  ${line}`);
  if (OUT) await writeFile(OUT, JSON.stringify(result, null, 2));
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
