// The scale scan of a page reads the page's text through the PDFium workers
// when the drawing qualifies (native-page-text.js), and through PDF.js when
// it does not or the worker cannot give the page exactly: the same items
// either way, so the same scale.
import assert from 'node:assert/strict';
import test from 'node:test';

const calls = [];
let reply = null;
globalThis.window = { location: { search: '' }, __TAURI__: { core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return reply(args); } } } };
const { scanPageScales, scanDisplayedPage } = await import('./scale-proposals.js');

const note = (str, x = 2200, y = 80) => ({ str, transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, dir: 'ltr', hasEOL: false });
const bytes = (o) => new TextEncoder().encode(JSON.stringify(o));
function drawing(items, { ranged = true } = {}) {
  const js = [];
  const pdfDoc = {
    numPages: 2,
    getPage: async (n) => ({ view: [0, 0, 2592, 1728], rotate: 0, pageNumber: n, _pageIndex: n - 1,
      getViewport: () => ({ width: 2592, height: 1728, convertToViewportPoint: (x, y) => [x, 1728 - y] }),
      getTextContent: async () => { js.push(n); return { items }; } }),
  };
  return { js, doc: { pdfDoc, filePath: '/jobs/set.pdf', ...(ranged ? { _rangeSource: { path: '/jobs/set.pdf', length: 1000 } } : {}) } };
}

test('a ranged desktop drawing is scanned through the workers, with the scale PDF.js would read', async () => {
  const items = [note('SCALE: 1/8" = 1\'-0"')];
  calls.length = 0;
  reply = () => bytes({ items: items.map(({ str, transform, width, height }) => ({ str, transform, width, height })), exact: true });
  const native = drawing(items);
  const a = await scanPageScales(native.doc, 1);
  assert.deepEqual(calls, [['pdf_page_text_native', { path: '/jobs/set.pdf', pageIndex: 0, expectLen: 1000 }]]);
  assert.deepEqual(native.js, [], 'PDF.js did not parse the page');
  const viaJs = drawing(items, { ranged: false });
  const b = await scanPageScales(viaJs.doc, 1);
  assert.deepEqual(viaJs.js, [1]);
  assert.equal(a.pageScale.text, b.pageScale.text);
  assert.equal(a.pageScale.ratio, b.pageScale.ratio);
  assert.equal(a.pageScale.ratio, 96);
});

test('a page the worker reads only inexactly is scanned through PDF.js', async () => {
  reply = () => bytes({ items: [], exact: false });
  const d = drawing([note('SCALE: 1/4" = 1\'-0"')]);
  const e = await scanPageScales(d.doc, 2);
  assert.deepEqual(d.js, [2]);
  assert.equal(e.pageScale.ratio, 48);
});

test('a page with next to no text of its own is marked as such, so "no scale" is not read as "none printed"', async () => {
  reply = () => bytes({ items: [], exact: false });
  // A scanned or outlined sheet: no text items at all.
  const blank = drawing([], { ranged: false });
  assert.equal((await scanPageScales(blank.doc, 1)).textless, true);
  // A few stray items (a stamp, a page number) are still next to none.
  const stamp = drawing(['A-101', 'REV 2', 'ISSUED FOR BID'].map((s, i) => note(s, 100 * i, 40)), { ranged: false });
  assert.equal((await scanPageScales(stamp.doc, 1)).textless, true);
  // A sheet with text that prints no scale is not.
  const words = Array.from({ length: 40 }, (_, i) => note(`NOTE ${i}`, 50 * i, 300));
  const typed = drawing(words, { ranged: false });
  const read = await scanPageScales(typed.doc, 1);
  assert.equal(read.textless, undefined);
  assert.equal(read.pageScale, null);
  // Words read from the page image (OCR) are its text: a scale among them is read, and the page is not textless.
  const scanned = drawing([], { ranged: false });
  scanned.doc.ocrResults = { 1: [{ text: 'SCALE:', left: 2000, top: 1640, width: 60, height: 12 },
    { text: '1/8"', left: 2070, top: 1640, width: 30, height: 12 }, { text: '=', left: 2105, top: 1640, width: 8, height: 12 },
    { text: "1'-0\"", left: 2118, top: 1640, width: 36, height: 12 }] };
  const ocr = await scanPageScales(scanned.doc, 1);
  assert.equal(ocr.textless, undefined);
});

test('a background scan publishes groups of sheets and leaves interactive reviews intact', async () => {
  const { createScaleScan } = await import('./scale-proposals.js');
  const { doc } = drawing([note('SCALE: 1/8" = 1\'-0"')], { ranged: false });
  doc.pdfDoc.numPages = 65;
  let publications = 0, proposals = {};
  Object.defineProperty(doc, 'scaleProposals', { get: () => proposals, set: v => { proposals = v; publications++; } });
  const scan = createScaleScan(doc);
  await scan.read(doc, 1);
  const interactive = await scanPageScales(doc, 1);
  interactive.pageScale.status = 'rejected';
  for (let p = 2; p <= 65; p++) await scan.read(doc, p);
  scan.flush();
  assert.ok(publications > 1 && publications < 10);
  assert.equal(Object.keys(proposals).length, 65);
  assert.equal(proposals[1].pageScale.status, 'rejected');
  assert.equal(proposals[65].pageScale.ratio, 96);
  assert.equal(proposals[65].pageScale.status, 'pending');
});

test('a scan publishes the pages read before Stop and discards a replaced drawing', async () => {
  const { createScaleScan } = await import('./scale-proposals.js');
  const { doc } = drawing([], { ranged: false });
  const scan = createScaleScan(doc);
  await scan.read(doc, 1);
  scan.flush();
  assert.equal(doc.scaleProposals[1].textless, true);
  await scan.read(doc, 2);
  doc.pdfDoc = drawing([]).doc.pdfDoc;
  doc.scaleProposals = {};
  scan.flush();
  await scan.read(doc, 1);
  scan.flush();
  assert.deepEqual(doc.scaleProposals, {});
});

test('the status bar waits for a staged first paint, then reads each displayed scale once', async () => {
  const { doc, js } = drawing([note('SCALE: 1:100')], { ranged: false });
  doc.filePath = 'content://provider/set.pdf';
  doc._rangeSource = { url: 'http://ocudoc.localhost/read-1.pdf' };
  doc._isLoading = true;
  doc._loadTimes = { firstPage: null };
  await scanDisplayedPage(doc);
  assert.deepEqual(js, []);
  doc._loadTimes.firstPage = 100;
  await scanDisplayedPage(doc);
  assert.deepEqual(js, [1]);
  assert.equal(doc.scaleProposals[1].pageScale.ratio, 100);
  doc._isLoading = false;
  await scanDisplayedPage(doc);
  doc.currentPage = 2;
  await scanDisplayedPage(doc);
  assert.deepEqual(js, [1, 2]);
  assert.equal(doc.scaleProposals[2].pageScale.status, 'pending');
});
