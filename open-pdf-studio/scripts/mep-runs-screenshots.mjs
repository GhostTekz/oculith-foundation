// Screenshots of the run objects (conduit, tray, wireway, pipe, duct) on a
// synthetic 1/4" = 1'-0" sheet, in the Foundation editor in Chromium with a
// stubbed desktop shell (the pattern of scripts/snapshot-paste-smoke.mjs):
// the sheet, a 100% detail, the Properties panel of a run with marks, the
// takeoff, the options bar per run kind and the bar with a coarse pointer
// (tablet). A visual check, not a test: nothing is asserted.
//
//   node scripts/mep-runs-screenshots.mjs <step1|step2|step3|step4> <output-dir>
//
// scripts/mep-runs-scenarios/<step>.js draws the runs (its "// META" line
// names the bars to capture). Set CHROMIUM_PATH when Chromium is not at
// /usr/bin/chromium.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTcpServer } from 'node:net';
import { PDFDocument, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const step = process.argv[2] || 'step1';
const out = process.argv[3];
if (!out) throw new Error('Usage: node scripts/mep-runs-screenshots.mjs <step> <output-dir>');
const { readFileSync } = await import('node:fs');
const scenSrc = readFileSync(new URL(`./mep-runs-scenarios/${step}.js`, import.meta.url), 'utf8');
const metaLine = scenSrc.split('\n').find((l) => l.startsWith('// META '));
const meta = metaLine ? JSON.parse(metaLine.slice(8)) : {};
process.env.OCUDRAW_EDITION = 'community';
const temp = await mkdtemp(join(tmpdir(), 'mep-shots-'));
const tcp = createTcpServer();
await new Promise((r, j) => tcp.once('error', j).listen(0, '127.0.0.1', r));
const port = tcp.address().port;
await new Promise((r) => tcp.close(r));
const server = await createServer({ cacheDir: join(temp, 'vite-cache'),
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

// A synthetic 24" x 18" sheet (1728 x 1296 pt) with a light grid and a title.
const sheet = async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([1728, 1296]);
  for (let x = 72; x < 1728; x += 72) p.drawLine({ start: { x, y: 36 }, end: { x, y: 1260 }, thickness: 0.3, color: rgb(0.85, 0.85, 0.85) });
  for (let y = 36; y < 1296; y += 72) p.drawLine({ start: { x: 36, y }, end: { x: 1692, y }, thickness: 0.3, color: rgb(0.85, 0.85, 0.85) });
  p.drawText('SYNTHETIC TEST SHEET  SCALE 1/4" = 1\'-0"', { x: 40, y: 40, size: 14 });
  return Array.from(await doc.save());
};

const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: async (c) => (c === 'edition_plugins' ? [] : null) }, event: { listen: async () => () => {} } };
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title.includes('Oculith Draw'), null, { timeout: 60_000 });
  const bytes = await sheet();
  await page.evaluate(async ({ bytes, step, scenSrc }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('mep-test-sheet.pdf');
    await loadPDF('mep-test-sheet.pdf', index, new Uint8Array(bytes));
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    doc.measureScale = { pixelsPerUnit: 18, unit: 'ft' }; // 1/4" = 1'-0"
    const { invalidateScaleRegionCache } = await import('/js/annotations/scale-region.js');
    invalidateScaleRegionCache();
    const AsyncFn = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFn('doc', 'step', scenSrc)(doc, step);
    const { recalculateAllMeasurements } = await import('/js/annotations/measurement.js');
    recalculateAllMeasurements();
    const { redrawAnnotations } = await import('/js/annotations/rendering.js');
    redrawAnnotations();
  }, { bytes, step, scenSrc });
  await page.waitForTimeout(1500);
  const shot = async (name, opts = {}) => { await page.screenshot({ path: join(out, `${step}-${name}.png`), ...opts }); console.log('shot', name); };
  // Fit the sheet.
  await page.evaluate(async () => { const { runCommand } = await import('/js/solid/commands/registry.js'); runCommand('view.fitPage'); });
  await page.waitForTimeout(1200);
  await shot('sheet');
  // Zoom to 100% for detail.
  await page.evaluate(async () => { const { runCommand } = await import('/js/solid/commands/registry.js'); runCommand('view.actualSize'); });
  await page.waitForTimeout(1200);
  await shot('detail');
  // Properties of a run with marks.
  await page.evaluate(async () => {
    const { state } = await import('/js/core/state.ts');
    const doc = state.documents[state.activeDocumentIndex];
    const ann = doc.annotations.find((a) => a.raceway && a.raceway.marks && Object.keys(a.raceway.marks).length >= 2) || doc.annotations[0];
    doc.selectedAnnotations = [ann];
    const { showProperties } = await import('/js/ui/panels/properties-panel.js');
    showProperties(ann);
    const { runCommand } = await import('/js/solid/commands/registry.js');
    try { runCommand('window.panel.properties'); } catch { /* none */ }
  });
  await page.waitForTimeout(1000);
  await shot('properties');
  // The schedule in the Measurements panel (whole document).
  await page.evaluate(async () => {
    const { runCommand } = await import('/js/solid/commands/registry.js');
    runCommand('window.panel.measurements');
  });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    const r = [...document.querySelectorAll('input[name="raceway-schedule-scope"], input[name="run-schedule-scope"]')].at(-1);
    r?.click();
    document.querySelector('#measurements-raceway-schedule, #measurements-run-schedule')?.scrollIntoView();
  });
  await page.waitForTimeout(800);
  await shot('schedule');
  if (meta.tabs) {
    for (const k of ['raceway', 'piping', 'duct', 'all']) {
      const ok = await page.evaluate((k) => { const b = document.querySelector(`[data-run-schedule="${k}"]`); b?.click(); return !!b; }, k);
      if (!ok) continue;
      await page.waitForTimeout(500);
      await shot(`schedule-${k}`, { clip: { x: 0, y: 160, width: 700, height: 880 } });
    }
    // The CSV the Export CSV button writes, for the whole document.
    const csv = await page.evaluate(async () => {
      const { state } = await import('/js/core/state.ts');
      const { runTakeoff, runTakeoffCsv } = await import('/js/quantities/run-schedule.js');
      return runTakeoffCsv(runTakeoff(state.documents[state.activeDocumentIndex].annotations));
    });
    (await import('node:fs')).writeFileSync(join(out, `${step}-takeoff.csv`), csv);
    console.log('csv', csv.split('\n').length - 1, 'rows');
    // Place the takeoff on the page and show it.
    await page.evaluate(() => document.querySelector('#measurements-place-raceway-schedule')?.click());
    await page.waitForTimeout(800);
    await page.evaluate(async () => { const { runCommand } = await import('/js/solid/commands/registry.js'); runCommand('view.fitPage'); });
    await page.waitForTimeout(1000);
    await shot('placed-table');
  }
  // The tool bar for each kind.
  for (const cmd of (meta.bars || ['tools.raceway.conduit', 'tools.raceway.cableTray', 'tools.raceway.wireway'])) {
    await page.evaluate(async (cmd) => { const { runCommand } = await import('/js/solid/commands/registry.js'); await runCommand(cmd); }, cmd);
    await page.waitForTimeout(700);
    const box = await page.locator('.raceway-bar').boundingBox().catch(() => null);
    if (box) await shot(`bar-${cmd.split('.').pop()}`, { clip: { x: Math.max(0, box.x - 4), y: box.y - 4, width: Math.min(1800, box.width + 8), height: box.height + 8 } });
  }
  // Tablet: a coarse pointer at 1280 x 800.
  const tab = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: false });
  await tab.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: async (c) => (c === 'edition_plugins' ? [] : null) }, event: { listen: async () => () => {} } };
    const mm = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q.includes('pointer: coarse') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q));
  });
  const tp = await tab.newPage();
  tp.on('pageerror', (e) => errors.push(`tablet: ${e.message}`));
  await tp.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await tp.waitForFunction(() => document.title.includes('Oculith Draw'), null, { timeout: 60_000 });
  await tp.evaluate(async ({ bytes, cmd }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('t.pdf');
    await loadPDF('t.pdf', index, new Uint8Array(bytes));
    const { runCommand } = await import('/js/solid/commands/registry.js');
    await runCommand(cmd);
  }, { bytes, cmd: meta.tablet || 'tools.raceway.conduit' });
  await tp.waitForTimeout(1200);
  await tp.screenshot({ path: join(out, `${step}-tablet-bar.png`) });
  console.log('shot tablet-bar');
} finally {
  console.log('errors:', JSON.stringify(errors.slice(0, 20), null, 1));
  await browser.close();
  await server.close();
}
