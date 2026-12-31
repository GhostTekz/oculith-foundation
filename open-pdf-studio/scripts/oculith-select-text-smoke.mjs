// Select Text tool in a real browser, on a synthetic sheet: selection follows
// the position of the text, not the order the PDF stores it in.
//
//   node scripts/oculith-select-text-smoke.mjs      (from open-pdf-studio/)
//
// Page 1 has a two-column table written row by row (left cell, right cell),
// so the cells of one column are never neighbours in the file, a paragraph,
// and a heading. Page 2 is turned a quarter with a CropBox that does not start
// at the origin.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { waitUntil } from './wait-until.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const fixture = await PDFDocument.create();
const font = await fixture.embedFont(StandardFonts.Helvetica);
const first = fixture.addPage([612, 792]);
first.drawText('DRAWING INDEX', { x: 60, y: 720, size: 22, font });
const ROWS = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO'];
ROWS.forEach((name, i) => {
  const y = 660 - i * 16;
  first.drawText(`${name} LEFT`, { x: 60, y, size: 11, font });
  first.drawText(`${name} RIGHT`, { x: 360, y, size: 11, font });
});
['Conduit runs are shown', 'diagrammatically; verify', 'routing in the field.'].forEach((line, i) => {
  first.drawText(line, { x: 60, y: 520 - i * 14, size: 11, font });
});
const second = fixture.addPage([612, 792]);
second.setCropBox(36, 40, 540, 720);
second.setRotation(degrees(90));
second.drawText('ROTATED NOTE ONE', { x: 120, y: 600, size: 12, font });
second.drawText('ROTATED NOTE TWO', { x: 120, y: 584, size: 12, font });
second.drawText('FAR AWAY LABEL', { x: 330, y: 200, size: 12, font });
const input = Array.from(await fixture.save());

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-select-text-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(async bytes => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { index } = createTab('select-text.pdf');
    await loadPDF('select-text.pdf', index, Uint8Array.from(bytes));
  }, input);
  // The sheet is shown with an empty text layer: no text is built for it yet.
  await page.waitForFunction(() => !!document.querySelector('#canvas-container .textLayer[data-page="1"]'));
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.textLayer span:not(.markedContent)').length), 0,
    'the text layer is built only when a text tool needs it');

  // Where a run sits on screen; scrolls it into view first when asked.
  const run = (text, scroll = false) => page.evaluate(([wanted, bring]) => {
    const span = [...document.querySelectorAll('.textLayer span:not(.markedContent)')]
      .find(candidate => candidate.textContent.trim() === wanted);
    if (!span) return null;
    if (bring) span.scrollIntoView({ block: 'center', inline: 'center' });
    const r = span.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 };
  }, [text, scroll]);
  const selected = () => page.evaluate(async () => {
    const { getGeoSelection } = await import('/js/text/select-text-tool.js');
    const { state } = await import('/js/core/state.ts');
    const geo = getGeoSelection();
    return { text: geo ? geo.text : null, kind: geo?.kind || null, published: state.textSelection.selectedText,
      runs: document.querySelectorAll('.ocu-text-selection-run').length };
  });
  const drag = async (from, to, { alt = false } = {}) => {
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    if (alt) await page.keyboard.up('Alt');
  };

  // The I-beam button is its own tool now.
  await page.click('#nav-tool-select-text');
  await waitUntil(page, async () => (await import('/js/core/state.ts')).state.currentTool === 'selectText');
  await page.waitForFunction(() => document.querySelectorAll('.textLayer span:not(.markedContent)').length >= 14);

  // 1. Up the right column, from the middle of row 4 to the middle of row 2:
  //    the left cells, which lie between them in the file, stay out.
  await run('CHARLIE RIGHT', true);
  await page.waitForTimeout(300);
  const delta = await run('DELTA RIGHT');
  const bravo = await run('BRAVO RIGHT');
  await drag({ x: delta.cx, y: delta.cy }, { x: bravo.l - 30, y: bravo.cy });
  let got = await selected();
  assert.equal(got.kind, 'flow');
  assert.ok(got.text.startsWith('BRAVO RIGHT\nCHARLIE RIGHT\nDELTA'), `right column only, got ${JSON.stringify(got.text)}`);
  assert.equal(got.text.includes('LEFT'), false, 'no cell of the left column');
  assert.equal(got.published, got.text, 'the app state carries the same text');
  assert.equal(got.runs, 3, 'one highlight per selected line');

  // 2. Dragging far past the end of the column stops at its last cell.
  const alpha = await run('ALPHA RIGHT');
  await drag({ x: alpha.l + 1, y: alpha.cy }, { x: alpha.l + 400, y: alpha.cy + 600 });
  got = await selected();
  assert.equal(got.text, 'ALPHA RIGHT\nBRAVO RIGHT\nCHARLIE RIGHT\nDELTA RIGHT\nECHO RIGHT');

  // 3. A box that starts beside the text takes both columns of two rows as a table.
  const bravoLeft = await run('BRAVO LEFT');
  const charlieRight = await run('CHARLIE RIGHT');
  await drag({ x: bravoLeft.l - 20, y: bravoLeft.t - 3 }, { x: charlieRight.r + 20, y: charlieRight.b + 3 });
  got = await selected();
  assert.equal(got.kind, 'box');
  assert.equal(got.text, 'BRAVO LEFT\tBRAVO RIGHT\nCHARLIE LEFT\tCHARLIE RIGHT');
  await page.keyboard.press('Control+c');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), got.text, 'Ctrl+C copies the selection');

  // 4. Alt makes a box even when the drag starts on text; it cuts runs at the box.
  await drag({ x: bravoLeft.l + 1, y: bravoLeft.t - 2 }, { x: (bravoLeft.l + bravoLeft.r) / 2, y: bravoLeft.b + 2 }, { alt: true });
  got = await selected();
  assert.equal(got.kind, 'box');
  assert.ok(/^BRA/u.test(got.text) && got.text.length < 'BRAVO LEFT'.length, `part of the run, got ${JSON.stringify(got.text)}`);

  // 5. The paragraph: double click a word, triple click a line, drag across lines.
  const middle = await run('diagrammatically; verify');
  await page.mouse.dblclick(middle.l + 20, middle.cy);
  assert.equal((await selected()).text, 'diagrammatically;');
  await page.waitForTimeout(600);
  await page.mouse.click(middle.l + 20, middle.cy, { clickCount: 3 });
  assert.equal((await selected()).text, 'diagrammatically; verify');
  await page.waitForTimeout(600);
  const top = await run('Conduit runs are shown');
  const bottom = await run('routing in the field.');
  await drag({ x: top.l + 1, y: top.cy }, { x: bottom.r + 40, y: bottom.cy });
  assert.equal((await selected()).text, 'Conduit runs are shown\ndiagrammatically; verify\nrouting in the field.');

  // Shift+click extends from where the last press was; Ctrl+A takes the page.
  await page.waitForTimeout(600);
  await page.mouse.click(top.l + 1, top.cy);
  assert.equal((await selected()).text, null, 'a plain click selects nothing');
  await page.keyboard.down('Shift');
  await page.mouse.click(middle.r + 30, middle.cy);
  await page.keyboard.up('Shift');
  assert.equal((await selected()).text, 'Conduit runs are shown\ndiagrammatically; verify');
  // Right-click on the selection opens the text menu (copy, highlight, ...).
  await page.mouse.click(middle.l + 20, middle.cy, { button: 'right' });
  await waitUntil(page, async () => {
    const menu = await import('/js/solid/stores/contextMenuStore.js');
    return menu.visible() && menu.menuType() === 'textSelection';
  });
  got = await selected();
  assert.equal(got.text, 'Conduit runs are shown\ndiagrammatically; verify', 'the selection is still there with the menu open');
  // "Highlight Selection" makes one highlight markup over the two lines.
  await page.getByText('Highlight Selection', { exact: false }).first().click();
  const made = await page.evaluate(async () => {
    const { getActiveDocument, state } = await import('/js/core/state.ts');
    const doc = getActiveDocument();
    const marks = doc.annotations.filter(a => a.type === 'textHighlight');
    const out = { count: marks.length, quads: marks[0]?.quadPoints?.length || 0, tool: state.currentTool };
    doc.annotations = doc.annotations.filter(a => a.type !== 'textHighlight');
    return out;
  });
  assert.deepEqual(made, { count: 1, quads: 2, tool: 'selectText' }, 'one highlight, two lines, and the tool stays');
  assert.equal((await selected()).text, null, 'the selection is cleared once it is marked up');
  // A right-click beside the selection does not switch the tool away.
  await page.mouse.click(top.l - 40, top.t - 40, { button: 'right' });
  await page.waitForTimeout(300);
  await page.evaluate(async () => (await import('/js/ui/chrome/context-menus.js')).hideContextMenu());
  assert.equal(await page.evaluate(async () => (await import('/js/core/state.ts')).state.currentTool), 'selectText');
  await page.mouse.click(top.l - 40, top.t - 40);
  await page.keyboard.press('Control+a');
  got = await selected();
  assert.ok(got.text.startsWith('DRAWING INDEX\nALPHA LEFT\tALPHA RIGHT\n'), `the page, top to bottom, got ${JSON.stringify(got.text.slice(0, 60))}`);
  assert.ok(got.text.endsWith('routing in the field.'));
  assert.equal(got.text.split('\n').length, 9, 'heading, five rows, three paragraph lines');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  // 6. A text markup made from this selection lands where one made from the
  //    browser's own selection of the same line lands.
  const markupRects = () => page.evaluate(async () => {
    const { createTextMarkupAnnotation } = await import('/js/text/text-markup.js');
    const { getActiveDocument } = await import('/js/core/state.ts');
    const doc = getActiveDocument();
    const before = doc.annotations.length;
    createTextMarkupAnnotation('textHighlight', '#FFFF00', 0.3);
    const made = doc.annotations.slice(before);
    doc.annotations.length = before;
    return made.map(a => ({ page: a.page, quads: a.quadPoints, textDir: a.textDir ?? null }));
  });
  const compareWithNative = async (text, label) => {
    const at = await run(text, true);
    await page.waitForTimeout(300);
    const fresh = await run(text);
    await page.mouse.click(fresh.l + 10, fresh.cy, { clickCount: 3 });
    assert.equal((await selected()).text, text, `${label}: the line is selected`);
    const geo = await markupRects();
    await page.evaluate(async wanted => {
      (await import('/js/text/select-text-tool.js')).clearGeoSelection();
      const span = [...document.querySelectorAll('.textLayer span:not(.markedContent)')]
        .find(candidate => candidate.textContent.trim() === wanted);
      const range = document.createRange();
      range.selectNodeContents(span);
      const native = window.getSelection();
      native.removeAllRanges();
      native.addRange(range);
    }, text);
    const native = await markupRects();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    assert.equal(geo.length, 1, `${label}: one markup`);
    assert.equal(geo[0].page, native[0].page);
    assert.equal(geo[0].textDir, native[0].textDir, `${label}: same reading direction`);
    const a = geo[0].quads.flat();
    const b = native[0].quads.flat();
    assert.equal(a.length, b.length, `${label}: same number of quads`);
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= 1.5, `${label}: quad value ${i} differs (${v} vs ${b[i]})`));
    await page.waitForTimeout(600);
    return at;
  };
  await compareWithNative('ECHO RIGHT', 'upright page');

  // 7. The selection survives a zoom (the text layer is rebuilt).
  await run('Conduit runs are shown', true);
  await page.waitForTimeout(300);
  const line = await run('Conduit runs are shown');
  await page.mouse.click(line.l + 10, line.cy, { clickCount: 3 });
  const before = await selected();
  assert.equal(before.text, 'Conduit runs are shown');
  await page.evaluate(async () => {
    const { getActiveDocument } = await import('/js/core/state.ts');
    const renderer = await import('/js/pdf/renderer.js');
    const doc = getActiveDocument();
    await renderer.setZoom?.(doc.scale * 1.25);
  });
  await page.waitForFunction(() => document.querySelectorAll('.ocu-text-selection-run').length === 1, null, { timeout: 15000 });
  const after = await selected();
  assert.equal(after.text, before.text, 'the same text is selected after the zoom');
  // The highlight sits on the line at its new place and size.
  const moved = await run('Conduit runs are shown');
  const bar = await page.evaluate(() => { const r = document.querySelector('.ocu-text-selection-run').getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; });
  for (const side of ['l', 't', 'r', 'b']) assert.ok(Math.abs(bar[side] - moved[side]) <= 1.5, `highlight ${side} follows the zoom`);
  assert.ok(moved.r - moved.l > (line.r - line.l) * 1.15, 'the page really zoomed');

  // 8. The turned page with an offset CropBox.
  await page.evaluate(async () => { await (await import('/js/pdf/renderer.js')).goToPage(2); });
  await waitUntil(page, async () => (await import('/js/core/state.ts')).getActiveDocument()?.currentPage === 2);
  await page.waitForFunction(() => [...document.querySelectorAll('.textLayer span')].some(s => s.textContent.trim() === 'ROTATED NOTE TWO'));
  await page.waitForTimeout(500);
  await run('ROTATED NOTE ONE', true);
  await page.waitForTimeout(300);
  const one = await run('ROTATED NOTE ONE');
  const two = await run('ROTATED NOTE TWO');
  assert.ok(one.b - one.t > one.r - one.l, 'the note stands upright on the turned page');
  assert.ok(two.cx < one.cx, 'it reads top to bottom, so the second line is to the left of the first');
  // From the middle of line one to the middle of line two.
  await drag({ x: one.cx, y: one.cy }, { x: two.cx, y: two.cy });
  assert.equal((await selected()).text, 'NOTE ONE\nROTATED');
  // From the start of line one to past the end of line two.
  await drag({ x: one.cx, y: one.t + 1 }, { x: two.cx, y: two.b + 40 });
  got = await selected();
  assert.equal(got.text, 'ROTATED NOTE ONE\nROTATED NOTE TWO');
  assert.equal(got.runs, 2);
  // A box round both notes; the label elsewhere on the sheet stays out.
  await drag({ x: two.l - 15, y: two.t - 15 }, { x: one.r + 15, y: one.b + 15 });
  got = await selected();
  assert.equal(got.kind, 'box');
  assert.equal(got.text, 'ROTATED NOTE ONE\nROTATED NOTE TWO');
  await page.waitForTimeout(600);
  await compareWithNative('ROTATED NOTE TWO', 'turned page');

  // 9. Escape clears; leaving the tool removes its overlay.
  await page.mouse.click(two.cx, two.cy, { clickCount: 3 });
  await page.keyboard.press('Escape');
  assert.equal((await selected()).text, null);
  await page.click('#nav-tool-select');
  await waitUntil(page, async () => (await import('/js/core/state.ts')).state.currentTool === 'select');
  await page.waitForFunction(() => document.querySelectorAll('.ocu-text-selection').length === 0);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('select text smoke passed');
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
