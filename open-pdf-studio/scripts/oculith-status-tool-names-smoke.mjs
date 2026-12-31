// The status bar names the active tool with the label its command has in the
// menus and workflow tabs: one name per tool, and never the internal tool id.
//
//   node scripts/oculith-status-tool-names-smoke.mjs      (from open-pdf-studio/)
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { waitUntil } from './wait-until.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const fixture = await PDFDocument.create();
fixture.addPage([612, 792]);
const input = Array.from(await fixture.save());

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-status-names-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(async bytes => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('status-names.pdf');
    await loadPDF('status-names.pdf', index, Uint8Array.from(bytes));
  }, input);
  await page.waitForSelector('#status-hint');
  // A passing message ("Ready" after loading) shows in place of the tool name
  // for a few seconds; wait until it has gone.
  await waitUntil(page, async () => !(await import('/js/core/state.ts')).state.statusMessageVisible, null, { timeout: 15000 });

  // Every command that only selects a tool, with its translated label.
  const tools = await page.evaluate(async () => {
    const { TOOL_OF_COMMAND, commandIdForTool } = await import('/js/solid/commands/tools.js');
    const { getCommand, commandLabel } = await import('/js/solid/commands/registry.js');
    const i18next = (await import('/js/i18n/config.js')).default;
    const t = key => i18next.t(key);
    const names = [...new Set([...Object.values(TOOL_OF_COMMAND), 'hand', 'editText'])];
    return names.map(tool => ({ tool, id: commandIdForTool(tool), label: commandLabel(getCommand(commandIdForTool(tool)), t) }));
  });
  assert.ok(tools.length >= 40, `expected the tool commands, got ${tools.length}`);

  const hint = async tool => {
    await page.evaluate(async name => { (await import('/js/tools/manager.js')).setTool(name); }, tool);
    await waitUntil(page, async name => (await import('/js/core/state.ts')).state.currentTool === name, tool);
    await page.waitForTimeout(40);
    const text = (await page.locator('#status-hint').textContent()).trim();
    // Length now teaches the third click as part of the status hint.
    // Verify the instructional prefix, then compare its tool name as before.
    if (tool === 'measureDistance') {
      assert.match(text, /^Length: click the start and the end, then click once more on the side for the dimension line/u);
      return text.split(':')[0];
    }
    return text;
  };

  const wrong = [];
  for (const { tool, label } of tools) {
    if (tool === 'calibrationPick') continue; // shows an instruction while it is active
    const shown = await hint(tool);
    if (shown !== label) wrong.push(`${tool}: status bar "${shown}", command "${label}"`);
    assert.notEqual(shown, tool === label ? '' : tool, `${tool}: the status bar shows the internal tool id`);
  }
  assert.deepEqual(wrong, [], 'the status bar and the command agree on every tool name');

  // Spot checks against the names the user sees on the tabs.
  assert.equal(await hint('hand'), 'Pan');
  assert.equal(await hint('draw'), 'Pen');
  assert.equal(await hint('circle'), 'Circle');
  assert.equal(await hint('measureDistance'), 'Length');
  assert.equal(await hint('count'), 'Count');
  assert.equal(await hint('selectText'), 'Select Text');
  assert.match(await hint('calibrationPick'), /^Calibrate: /u);
  assert.equal(await hint('select'), 'Ready');

  assert.deepEqual(errors, [], 'no page errors');
  console.log(`status tool names smoke passed (${tools.length} tools)`);
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
