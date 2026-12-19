// The scale scan of a page reads the page's text through the PDFium workers
// when the drawing qualifies (native-page-text.js), and through PDF.js when
// it does not or the worker cannot give the page exactly: the same items
// either way, so the same scale.
import assert from 'node:assert/strict';
import test from 'node:test';

const calls = [];
let reply = null;
globalThis.window = { location: { search: '' }, __TAURI__: { core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return reply(args); } } } };
const { scanPageScales } = await import('./scale-proposals.js');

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
