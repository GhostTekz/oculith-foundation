// Automatic alignment in the Compare view, on real PDFs: page 1 moved on its
// sheet, page 2 is another drawing. The shift, the change list, the note, the
// batch and the return to a typed shift.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { waitUntil } from './wait-until.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PDFDocument, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const rooms = [[90, 560, 120, 90], [240, 540, 70, 150], [340, 600, 170, 60], [330, 420, 60, 110], [120, 330, 150, 75],
  [420, 300, 95, 120], [110, 200, 60, 70], [260, 170, 160, 55]];
const other = [[77, 411, 33, 201], [313, 97, 201, 47], [191, 633, 299, 21], [451, 353, 57, 157]];
const drawRooms = (page, list, dx, dy) => list.forEach(([x, y, width, height]) =>
  page.drawRectangle({ x: x + dx, y: y + dy, width, height, borderWidth: 1, borderColor: rgb(0, 0, 0) }));
const make = async (first, second) => {
  const pdf = await PDFDocument.create();
  for (const draw of [first, second]) draw(pdf.addPage([612, 792]));
  return Array.from(await pdf.save());
};
const oldBytes = await make(page => drawRooms(page, rooms, 0, 0), page => drawRooms(page, rooms, 0, 0));
// Up on the sheet is a negative dy on the screen; 1.5 display pixels per point.
const newBytes = await make(page => {
  drawRooms(page, rooms, 21.3, 10.2);
  page.drawRectangle({ x: 480, y: 130, width: 40, height: 30, color: rgb(0, 0, 0) });
}, page => drawRooms(page, other, 0, 0));

const server = await createServer({ cacheDir: join(tmpdir(), 'compare-auto-align-vite'),
  server: { host: '127.0.0.1', port: await freePort(), hmr: false }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.evaluate(async ({ oldBytes, newBytes }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    for (const [name, bytes] of [['earlier.pdf', oldBytes], ['current.pdf', newBytes]]) {
      const { index } = createTab(name);
      await loadPDF(name, index, Uint8Array.from(bytes));
    }
    const { state } = await import('/js/core/state.ts');
    const compare = await import('/js/compare/compare-store.js');
    const [oldDoc, newDoc] = state.documents.filter(doc => doc?.filePath && doc?.pdfDoc).slice(-2);
    compare.startCompare({ oldFilePath: oldDoc.filePath, newFilePath: newDoc.filePath, mode: 'overlay' });
  }, { oldBytes, newBytes });
  const settled = () => waitUntil(page, async () => {
    const compare = await import('/js/compare/compare-store.js');
    return !compare.compareDetecting() && (!compare.compareAutoAlign() || !!compare.comparePairMove());
  }, null, { timeout: 15000 });
  const read = () => page.evaluate(async () => {
    const compare = await import('/js/compare/compare-store.js');
    return { offset: compare.compareOffset(), status: compare.comparePairMove()?.status ?? null, auto: compare.compareAutoAlign(),
      changes: compare.compareChanges().map(({ type }) => type) };
  });

  await settled();
  const first = await read();
  assert.equal(first.status, 'moved');
  assert.ok(Math.abs(first.offset.dx - 31.95) < 0.5 && Math.abs(first.offset.dy + 15.3) < 0.5, JSON.stringify(first.offset));
  assert.deepEqual(first.changes, ['added'], 'only the new equipment is listed, not the move');
  const note = page.locator('.compare-align-note');
  assert.match(await note.innerText(), /Lined up automatically, \d+% of the linework agrees/u);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-moved.png` });

  // Page 2: nothing fits, so nothing is shifted and the note says so.
  await page.evaluate(async () => (await import('/js/compare/compare-store.js')).nextPagePair());
  await settled();
  const second = await read();
  assert.deepEqual([second.status, second.offset.dx, second.offset.dy], ['unsure', 0, 0]);
  assert.match(await note.innerText(), /Couldn't line up/u);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-unsure.png` });

  // Each pair of a batch gets its own shift, and paging keeps the results.
  await page.evaluate(async () => {
    const compare = await import('/js/compare/compare-store.js');
    compare.confirmCurrentPagePair();
    compare.prevPagePair();
    compare.confirmCurrentPagePair();
  });
  await settled();
  await page.locator('details:has(.compare-batch)').first().evaluate(el => { el.open = true; });
  await page.getByRole('button', { name: 'Compare confirmed pairs' }).click();
  const results = page.getByRole('table', { name: 'Batch comparison results' });
  await results.getByText('1 change · lined up automatically').waitFor();
  await results.getByText('could not be lined up, compared unshifted').waitFor();
  await page.evaluate(async () => (await import('/js/compare/compare-store.js')).nextPagePair());
  await settled();
  assert.equal(await results.locator('tbody tr').count(), 2, 'paging keeps the batch results');

  // A typed shift takes over for every pair; turning it on again starts over.
  await page.locator('#compare-align-dx').fill('80');
  await settled();
  const typed = await read();
  assert.deepEqual([typed.auto, typed.status, typed.offset.dx], [false, null, 80]);
  assert.equal(await note.count(), 0);
  await page.evaluate(async () => (await import('/js/compare/compare-store.js')).prevPagePair());
  assert.equal((await read()).offset.dx, 80, 'a typed shift stays on the next pair');
  await page.getByLabel('Line up pages automatically').check();
  await settled();
  const again = await read();
  assert.deepEqual([again.status, again.changes], ['moved', ['added']]);
  await page.getByLabel('Line up pages automatically').uncheck();
  await settled();
  const off = await read();
  assert.deepEqual([off.offset.dx, off.offset.dy, off.status], [0, 0, null]);
  assert.ok(off.changes.length >= 1 && off.changes.includes('modified') || off.changes.length > 1, 'unshifted, the move reads as changes');
  assert.deepEqual(errors, []);
  console.log('Compare automatic alignment smoke passed');
} finally {
  await browser?.close();
  await server.close();
}
