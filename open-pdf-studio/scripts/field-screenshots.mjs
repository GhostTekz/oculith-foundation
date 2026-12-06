// Screenshots of the tablet field features (js/mobile/, components/field/)
// in the Foundation editor in Chromium: the tablet layout (?mobile) at
// 1280 x 800 with a coarse pointer and touch, a stubbed shell whose field
// plugin calls are recorded (mobile_field_op), and synthetic sheets only.
// A visual check, not a test: a scenario may print what it saw.
//
//   node scripts/field-screenshots.mjs <scenario> <output-dir> [--light] [--portrait] [--size=WxH] [--screen=WxH] [--dpr=N]
//
// --size sets the window in CSS px (dp) instead of 1280 x 800 (or 800 x 1280
// with --portrait); --dpr the device pixel ratio (1 by default); --screen the
// device's screen when the window is smaller than it (split screen: the
// tablet editor in a compact window).
//
// scripts/field-scenarios/<scenario>.mjs exports
//   default async function (ctx) where ctx = { page, shot, run, app, sleep, fieldCalls }
// `app(fn, arg)` evaluates fn in the page; `run(id)` runs a command.
// Set CHROMIUM_PATH when Chromium is not at /usr/bin/chromium.
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTcpServer } from 'node:net';
import { PDFDocument, rgb, StandardFonts, degrees } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const scenario = args[0];
const out = args[1];
if (!scenario || !out) throw new Error('Usage: node scripts/field-screenshots.mjs <scenario> <output-dir> [--light] [--portrait]');
const light = args.includes('--light');
const portrait = args.includes('--portrait');
const sizeArg = /^--size=(\d+)x(\d+)$/u.exec(args.find((a) => a.startsWith('--size=')) || '');
const screenArg = /^--screen=(\d+)x(\d+)$/u.exec(args.find((a) => a.startsWith('--screen=')) || '');
const dprArg = Number((args.find((a) => a.startsWith('--dpr=')) || '').slice(6)) || 1;
await mkdir(out, { recursive: true });
process.env.OCUDRAW_EDITION = 'community';
const temp = await mkdtemp(join(tmpdir(), 'field-shots-'));
const tcp = createTcpServer();
await new Promise((r, j) => tcp.once('error', j).listen(0, '127.0.0.1', r));
const port = tcp.address().port;
await new Promise((r) => tcp.close(r));
const server = await createServer({ cacheDir: join(temp, 'vite-cache'),
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

/**
 * A synthetic electrical sheet: grid, a few rooms, device dots, a title
 * block with sheet number and scale text. `rotate` and `crop` make the
 * rotated and cropped variants for geometry checks.
 */
export async function syntheticSheet({ pages = 1, rotate = 0, crop = false, sheetPrefix = 'E-10', scaleText = '1/4" = 1\'-0"' } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([1728, 1296]);
    for (let x = 72; x < 1728; x += 72) p.drawLine({ start: { x, y: 36 }, end: { x, y: 1260 }, thickness: 0.3, color: rgb(0.88, 0.88, 0.88) });
    for (let y = 36; y < 1296; y += 72) p.drawLine({ start: { x: 36, y }, end: { x: 1692, y }, thickness: 0.3, color: rgb(0.88, 0.88, 0.88) });
    const room = (x, y, w, h, name) => {
      p.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 2 });
      p.drawText(name, { x: x + 10, y: y + h - 22, size: 12, font });
    };
    room(144, 720, 432, 432, 'OFFICE 101');
    room(576, 720, 432, 432, 'OFFICE 102');
    room(144, 288, 864, 432, 'OPEN AREA 103');
    room(1008, 288, 432, 864, 'ELEC 104');
    for (let k = 0; k < 6; k++) p.drawCircle({ x: 200 + k * 130, y: 760, size: 6, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    // Title block.
    p.drawRectangle({ x: 1476, y: 36, width: 216, height: 180, borderColor: rgb(0, 0, 0), borderWidth: 1.5 });
    p.drawText('SYNTHETIC TEST PROJECT', { x: 1484, y: 190, size: 9, font });
    p.drawText(`LIGHTING PLAN LEVEL ${i + 1}`, { x: 1484, y: 150, size: 10, font });
    p.drawText(`SCALE: ${scaleText}`, { x: 1484, y: 110, size: 9, font });
    p.drawText(`${sheetPrefix}${i + 1}`, { x: 1484, y: 52, size: 28, font });
    if (rotate) p.setRotation(degrees(rotate));
    if (crop) p.setCropBox(72, 72, 1584, 1152);
  }
  return Array.from(await doc.save());
}

const errors = [];
try {
  const viewport = sizeArg ? { width: Number(sizeArg[1]), height: Number(sizeArg[2]) }
    : portrait ? { width: 800, height: 1280 } : { width: 1280, height: 800 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: dprArg, hasTouch: true, colorScheme: light ? 'light' : 'dark',
    ...(screenArg ? { screen: { width: Number(screenArg[1]), height: Number(screenArg[2]) } } : {}) });
  await context.addInitScript(() => {
    window.__fieldCalls = [];
    window.__fieldAnswers = {};
    window.__TAURI__ = {
      core: {
        invoke: async (c, a) => {
          if (c === 'edition_plugins') return [];
          if (c === 'mobile_field_op') {
            window.__fieldCalls.push({ op: a?.op, args: a?.args });
            const fixed = window.__fieldAnswers[a?.op];
            if (typeof fixed === 'function') return fixed(a?.args);
            if (fixed !== undefined) return fixed;
            if (a?.op === 'shareBegin') return { token: `t${window.__fieldCalls.length}`, chunk: 2097152 };
            return {};
          }
          return null;
        },
      },
      event: { listen: async () => () => {} },
      os: { type: () => 'android' },
    };
    const mm = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q.includes('pointer: coarse') || q.includes('hover: none')
      ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q));
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(`${server.resolvedUrls.local[0]}?mobile`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title.includes('Oculith Draw'), null, { timeout: 60_000 });
  if (light) {
    await page.evaluate(async () => {
      const { state } = await import('/js/core/state.ts');
      state.preferences.theme = 'light';
      const { setCurrentTheme } = await import('/js/bridge.js');
      try { setCurrentTheme('light'); } catch { /* old themes */ }
      document.documentElement.dataset.theme = 'light';
    });
  }
  const tag = `${scenario}${light ? '-light' : ''}${portrait ? '-portrait' : ''}${sizeArg ? `-${sizeArg[1]}x${sizeArg[2]}` : ''}`;
  const ctx = {
    page,
    sleep: (ms) => page.waitForTimeout(ms),
    app: (fn, arg) => page.evaluate(fn, arg),
    run: (id, ...a) => page.evaluate(async ({ id, a }) => { const { runCommand } = await import('/js/solid/commands/registry.js'); return runCommand(id, ...a); }, { id, a }),
    shot: async (name, opts = {}) => { const path = join(out, `${tag}-${name}.png`); await page.screenshot({ path, ...opts }); console.log('shot', path); },
    fieldCalls: () => page.evaluate(() => window.__fieldCalls),
    openSheet: async (opts = {}, name = 'field-test-sheet.pdf') => {
      const bytes = await syntheticSheet(opts);
      await page.evaluate(async ({ bytes, name }) => {
        const { createTab } = await import('/js/ui/chrome/tabs.js');
        const { loadPDF } = await import('/js/pdf/loader.js');
        const { index } = createTab(name);
        await loadPDF(name, index, new Uint8Array(bytes));
      }, { bytes, name });
      await page.waitForTimeout(1200);
    },
    syntheticSheet,
    viewport,
    args,
  };
  const mod = await import(new URL(`./field-scenarios/${scenario}.mjs`, import.meta.url));
  await mod.default(ctx);
} finally {
  console.log('errors:', JSON.stringify(errors.slice(0, 20), null, 1));
  await browser.close();
  await server.close();
}
