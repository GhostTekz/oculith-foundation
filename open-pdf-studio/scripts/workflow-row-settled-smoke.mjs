// Browser check of the tablet workflow row (WorkflowBar.jsx): the row a
// workflow tab drops down is painted only once it is fitted, so a button
// never moves under a finger in its first frames. In Chromium, tablet
// layout (?mobile) at 1280 x 800 with touch:
//
// - at text size 100, 115 and 150 %, every frame painted after the Markup
//   tab is tapped shows the Polygon button where it settles (the first visible
//   frame included, and no frame paints the row hidden while it is
//   measured), and the point where it settles is the Polygon button;
// - a tap at that point right after the row opens picks Polygon and folds the
//   row away;
// - a narrower window and a text size change re-fit the open row without a
//   frame in between: it stays visible, every frame shows it as it was or
//   as it settles, and after a text size change it is the row a fresh open
//   gets.
//
//   node scripts/workflow-row-settled-smoke.mjs   (PORT=<n> to pick the port)
//
// Set CHROMIUM_PATH when Chromium is not at /usr/bin/chromium.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

async function freePort() {
  if (process.env.PORT) return Number(process.env.PORT);
  const tcp = createTcpServer();
  await new Promise((r, j) => tcp.once('error', j).listen(0, '127.0.0.1', r));
  const port = tcp.address().port;
  await new Promise((r) => tcp.close(r));
  return port;
}

process.env.OCUDRAW_EDITION = 'community';
const temp = await mkdtemp(join(tmpdir(), 'row-settled-'));
const port = await freePort();
const server = await createServer({ cacheDir: join(temp, 'vite-cache'),
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

const POLYGON = '[data-command="tools.markup.polygon"]';
const rectOf = (r) => r && [r.x, r.y, r.w, r.h].join(',');

async function openApp(textScale) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  await context.addInitScript((prefs) => {
    if (!sessionStorage.getItem('row-settled')) {
      sessionStorage.setItem('row-settled', '1');
      localStorage.setItem('pdfEditorPreferences', prefs);
    }
    window.__TAURI__ = {
      core: { invoke: async (c) => (c === 'edition_plugins' ? [] : null) },
      event: { listen: async () => () => {} },
      os: { type: () => 'android' },
    };
    // What each frame painted: read after the frame's rendering step.
    window.__frames = { on: false, samples: [] };
    window.__sampleFrame = () => {
      const row = document.querySelector('#workflow-bar .wf-tools');
      const button = row?.querySelector('[data-command="tools.markup.polygon"]');
      const shown = !!row && row.getClientRects().length > 0 && getComputedStyle(row).visibility === 'visible';
      const r = button?.getBoundingClientRect();
      // Every tool on the row, where it is: the row's layout in one string.
      const layout = row ? [...row.querySelectorAll('.wf-tool')].map((b) => {
        const br = b.getBoundingClientRect();
        return br.width ? `${Math.round(br.x)}+${Math.round(br.width)}` : '-';
      }).join(' ') : '';
      const fitting = !!row && row.getClientRects().length > 0 && getComputedStyle(row).visibility === 'hidden';
      return { shown, fitting, layout, tool: r && r.width ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null };
    };
    window.__startFrames = () => {
      const f = window.__frames;
      f.on = true;
      f.samples = [];
      const loop = () => requestAnimationFrame(() => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => { f.samples.push(window.__sampleFrame()); if (f.on) loop(); };
        ch.port2.postMessage(0);
      });
      loop();
    };
    window.__stopFrames = () => { window.__frames.on = false; return window.__frames.samples; };
  }, JSON.stringify({ tabletTextScale: textScale }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/?mobile`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title.includes('Oculith Draw'), null, { timeout: 60_000 });
  const doc = await PDFDocument.create();
  doc.addPage([1224, 792]);
  const bytes = Array.from(await doc.save());
  await page.evaluate(async (b) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('row.pdf');
    await loadPDF('row.pdf', index, new Uint8Array(b));
  }, bytes);
  // Until it has gone, the launch screen takes the taps.
  await page.locator('#launch-screen').waitFor({ state: 'detached' });
  await page.waitForTimeout(800);
  return { context, page, errors };
}

const tapAt = (page, x, y) => page.touchscreen.tap(x, y);
async function tapMarkupTab(page) {
  const b = await page.locator('#workflow-bar [role="tab"][data-workflow="markup"]').boundingBox();
  await tapAt(page, b.x + b.width / 2, b.y + b.height / 2);
}
const rowOpen = (page) => page.evaluate(() => document.querySelector('#workflow-bar')?.classList.contains('wf-tablet-open'));
const tool = (page) => page.evaluate(async () => (await import('/js/core/state.ts')).state.currentTool);
async function closeRow(page) {
  if (await rowOpen(page)) await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
}

/** Frames painted while `act` runs and for `ms` after. */
async function framesDuring(page, act, ms = 600) {
  const toolShown = () => page.waitForFunction(() => window.__sampleFrame().tool, null, { timeout: 10_000 }).catch(() => {});
  await page.evaluate(() => window.__startFrames());
  await act();
  await toolShown(); // a busy computer opens the row late
  await page.waitForTimeout(ms);
  return page.evaluate(() => window.__stopFrames());
}

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`); }
};

try {
  for (const scale of [100, 115, 150]) {
    const { context, page, errors } = await openApp(scale);
    const frames = await framesDuring(page, () => tapMarkupTab(page));
    const settled = await page.evaluate(() => window.__sampleFrame().tool);
    const shown = frames.filter((f) => f.shown);
    check(`${scale} %: the row opens and Polygon settles`, () => {
      assert.ok(settled, 'no Polygon button on the open row');
      assert.ok(shown.length > 0, 'no frame showed the row');
    });
    check(`${scale} %: the row is fitted in the frame it first appears (no frame of it hidden)`, () => {
      assert.equal(frames.filter((f) => f.fitting).length, 0);
    });
    check(`${scale} %: Polygon at the first visible paint is where it settles`, () => {
      assert.equal(rectOf(shown[0]?.tool), rectOf(settled), `first visible ${JSON.stringify(shown[0]?.tool)}, settled ${JSON.stringify(settled)}`);
      const moved = shown.filter((f) => rectOf(f.tool) !== rectOf(settled));
      assert.equal(moved.length, 0, `Polygon elsewhere in ${moved.length} of ${shown.length} visible frames: ${JSON.stringify(moved.slice(0, 3))}`);
    });
    const cx = settled.x + settled.w / 2;
    const cy = settled.y + settled.h / 2;
    const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-command]')?.dataset.command, { x: cx, y: cy });
    check(`${scale} %: elementFromPoint at Polygon's settled centre is Polygon`, () => assert.equal(under, 'tools.markup.polygon'));

    // A tap at once after the row opens (no wait for it to settle).
    await closeRow(page);
    await tapMarkupTab(page);
    await tapAt(page, cx, cy);
    await page.waitForTimeout(300);
    const picked = await tool(page);
    const openAfter = await rowOpen(page);
    check(`${scale} %: a tap right after the row opens picks Polygon and folds the row`, () => {
      assert.equal(picked, 'polygon');
      assert.equal(openAfter, false);
    });
    await page.evaluate(async () => (await import('/js/tools/manager.js')).setTool('select'));
    check(`${scale} %: no page errors`, () => assert.deepEqual(errors, []));
    await context.close();
  }

  // Re-fits of the open row: a narrower window (Markup), then a larger
  // text size (Output, whose labels then no longer all fit at 1280).
  {
    const { context, page, errors } = await openApp(100);
    const layoutNow = () => page.evaluate(() => window.__sampleFrame().layout);
    await tapMarkupTab(page);
    await page.waitForTimeout(400);
    const before = await layoutNow();
    const resized = await framesDuring(page, () => page.setViewportSize({ width: 860, height: 800 }));
    const afterResize = await layoutNow();
    check('resize: the open row stays visible in every frame', () => {
      assert.ok(resized.length > 0);
      assert.equal(resized.filter((f) => !f.shown).length, 0, 'a frame hid the row');
    });
    check('resize: every frame shows the row as it was or as it settles', () => {
      const other = resized.filter((f) => ![before, afterResize].includes(f.layout));
      assert.equal(other.length, 0, `${other.length} frame(s) in between, e.g. Polygon at ${JSON.stringify(other[0]?.tool)}`);
    });

    await closeRow(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    await page.locator('#workflow-bar [role="tab"][data-workflow="output"]').tap();
    await page.waitForTimeout(400);
    const at100 = await layoutNow();
    const rescaled = await framesDuring(page, () => page.evaluate(async () => {
      const { state } = await import('/js/core/state.ts');
      state.preferences.tabletTextScale = 150;
      (await import('/js/solid/stores/tabletStore.js')).applyTabletPreferences();
    }));
    const at150 = await layoutNow();
    check('text size: the open row stays visible in every frame', () => {
      assert.equal(rescaled.filter((f) => !f.shown).length, 0, 'a frame hid the row');
    });
    check('text size: every frame shows the row as it was or as it settles', () => {
      const other = rescaled.filter((f) => ![at100, at150].includes(f.layout));
      assert.equal(other.length, 0, `${other.length} frame(s) in between`);
    });
    // The re-fitted row is the row a fresh open at 150 % gets.
    await closeRow(page);
    await page.locator('#workflow-bar [role="tab"][data-workflow="output"]').tap();
    await page.waitForTimeout(400);
    const reopened = await layoutNow();
    check('text size: the open row is re-fitted (equals a fresh open at 150 %)', () => {
      assert.equal(at150, reopened);
    });
    // Glove mode makes every button larger: the open row is re-fitted too.
    const gloved = await framesDuring(page, () => page.evaluate(async () => {
      const { state } = await import('/js/core/state.ts');
      state.preferences.gloveMode = true;
      (await import('/js/solid/stores/tabletStore.js')).applyTabletPreferences();
    }));
    const glovedLayout = await layoutNow();
    await closeRow(page);
    await page.locator('#workflow-bar [role="tab"][data-workflow="output"]').tap();
    await page.waitForTimeout(400);
    const glovedFresh = await layoutNow();
    check('glove mode: the open row stays visible and is re-fitted (equals a fresh open)', () => {
      assert.equal(gloved.filter((f) => !f.shown).length, 0, 'a frame hid the row');
      assert.notEqual(glovedLayout, reopened, 'glove mode changed nothing on the row');
      assert.equal(glovedLayout, glovedFresh);
    });
    check('re-fits: no page errors', () => assert.deepEqual(errors, []));
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('workflow row settled: all checks passed');
