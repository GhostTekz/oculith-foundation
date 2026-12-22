import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderPdfJsPageToCanvas } from './pdfjs-canvas-render.js';

test('a superseded PDF.js render cannot resize or paint the visible canvas', async () => {
  const oldDocument = globalThis.document;
  const paints = [];
  globalThis.document = { createElement: () => ({
    getContext: () => ({ setTransform() {}, fillRect() {} }),
  }) };
  let finish;
  let current = true;
  const page = { render: () => ({ promise: new Promise(resolve => { finish = resolve; }) }) };
  const canvas = { width: 17, height: 19, style: { width: '17px', height: '19px' },
    getContext: () => ({ drawImage: (...args) => paints.push(args) }) };
  try {
    const pending = renderPdfJsPageToCanvas({ page, viewport: { width: 200, height: 100 },
      canvas, dpr: 2, isCurrent: () => current });
    current = false;
    finish();
    assert.equal(await pending, false);
    assert.deepEqual([canvas.width, canvas.height, canvas.style.width, canvas.style.height],
      [17, 19, '17px', '19px']);
    assert.equal(paints.length, 0);

    current = true;
    const fresh = renderPdfJsPageToCanvas({ page: { render: () => ({ promise: Promise.resolve() }) },
      viewport: { width: 200, height: 100 }, canvas, dpr: 2, isCurrent: () => current });
    assert.equal(await fresh, true);
    assert.deepEqual([canvas.width, canvas.height, canvas.style.width, canvas.style.height],
      [400, 200, '200px', '100px']);
    assert.equal(paints.length, 1);
  } finally {
    globalThis.document = oldDocument;
  }
});

test('deep zoom: the PDF.js bitmap is capped at 6144 px and CSS-stretched', async () => {
  const { pdfJsBitmapRatio, PDFJS_MAX_BITMAP_AXIS_PX } = await import('./pdfjs-canvas-render.js');
  assert.equal(pdfJsBitmapRatio(800, 600, 2), 2, 'normal zoom: the dpr');
  // A 24" x 16" sheet (1728 x 1152 pt) at 500 %: 8640 CSS px wide.
  assert.equal(pdfJsBitmapRatio(2538, 1785, 2), 2, 'a large sheet at 150 % on HiDPI stays sharp');
  const k = pdfJsBitmapRatio(8640, 5760, 2);
  assert.equal(Math.round(8640 * k), PDFJS_MAX_BITMAP_AXIS_PX);
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ setTransform() {}, fillRect() {} }) }) };
  try {
    const canvas = { width: 1, height: 1, style: {}, getContext: () => ({ drawImage() {} }) };
    await renderPdfJsPageToCanvas({ page: { render: () => ({ promise: Promise.resolve() }) },
      viewport: { width: 8640, height: 5760 }, canvas, dpr: 2 });
    assert.equal(canvas.width, PDFJS_MAX_BITMAP_AXIS_PX);
    assert.equal(canvas.style.width, '8640px', 'shown at the requested size');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('same page and render key past the cap: CSS resize only, no new PDF.js render', async () => {
  const oldDocument = globalThis.document;
  const opties = [];
  globalThis.document = { createElement: () => ({ getContext: (_t, o) => { opties.push(o); return { setTransform() {}, fillRect() {} }; } }) };
  try {
    let renders = 0;
    const page = { render: () => { renders++; return { promise: Promise.resolve() }; } };
    const canvas = { width: 1, height: 1, style: {}, getContext: () => ({ drawImage() {} }) };
    // 3024 pt sheet at 200 % and 400 %: both hit the 4096 px cap, same bitmap.
    await renderPdfJsPageToCanvas({ page, viewport: { width: 6048, height: 4320 }, canvas, dpr: 2, maxAxisPx: 4096, renderKey: 'p1|0' });
    assert.equal(renders, 1);
    assert.deepEqual(opties[0], { willReadFrequently: true }, 'PDF.js rasterises into a CPU canvas');
    const ok = await renderPdfJsPageToCanvas({ page, viewport: { width: 12096, height: 8640 }, canvas, dpr: 2, maxAxisPx: 4096, renderKey: 'p1|0' });
    assert.equal(ok, true);
    assert.equal(renders, 1, 'reused');
    assert.equal(canvas.style.width, '12096px');
    await renderPdfJsPageToCanvas({ page, viewport: { width: 12096, height: 8640 }, canvas, dpr: 2, maxAxisPx: 4096, renderKey: 'p1|90' });
    assert.equal(renders, 2, 'another key renders again');
    await renderPdfJsPageToCanvas({ page: { render: () => { renders++; return { promise: Promise.resolve() }; } }, viewport: { width: 12096, height: 8640 }, canvas, dpr: 2, maxAxisPx: 4096, renderKey: 'p1|90' });
    assert.equal(renders, 3, 'another page object (reloaded document) renders again');
  } finally {
    globalThis.document = oldDocument;
  }
});

// ── Base reuse near the size, and one render for two requests ──

const tellendeRasteraar = () => {
  const r = { renders: [], renderPagina: async (o) => { r.renders.push(o); await new Promise((x) => setTimeout(x, 0)); return { width: o.breedte, height: o.hoogte }; } };
  return r;
};
const doekje = () => ({ width: 1, height: 1, style: {}, getContext: () => ({ drawImage() {} }) });

test('C: a held base near the new zoom\'s size is reused when a sharp cut-out goes on top', async () => {
  const { baseReusable } = await import('./pdfjs-canvas-render.js');
  // 36" x 24" sheet on a 1412 x 1000 view at dpr 2.4: fit (3071 px, at the dpr)
  // and 200 % (past the cap: the budget gives 3151 px, below the dpr).
  const budget = 1412 * 1000 * 2.4 * 2.4;
  const rz = tellendeRasteraar();
  const canvas = doekje();
  const page = {};
  await renderPdfJsPageToCanvas({ page, viewport: { width: 1279.6, height: 853.1 }, canvas, dpr: 2.4, maxAxisPx: 4096, maxPixels: budget, renderKey: 'k', rasterizer: rz, reuseNear: true });
  assert.equal(rz.renders.length, 1);
  assert.equal(canvas.width, 3071);
  const ok = await renderPdfJsPageToCanvas({ page, viewport: { width: 2559.2, height: 1706.1 }, canvas, dpr: 2.4, maxAxisPx: 4096, maxPixels: budget, renderKey: 'k', rasterizer: rz, reuseNear: true });
  assert.equal(ok, true);
  assert.equal(rz.renders.length, 1, 'fit -> 200 %: the fit bitmap (2.6 % less dense) stays');
  assert.equal(canvas.style.width, '2559px');
  // Back to fit: the base is the final picture there and it is as dense as needed.
  await renderPdfJsPageToCanvas({ page, viewport: { width: 1279.6, height: 853.1 }, canvas, dpr: 2.4, maxAxisPx: 4096, maxPixels: budget, renderKey: 'k', rasterizer: rz, reuseNear: true });
  assert.equal(rz.renders.length, 1);
  // Only with the same page, rotation, layers and /AP set (the key).
  for (const key of ['k-rotated', 'k-other-layers', 'k-other-ap']) {
    const c = doekje();
    await renderPdfJsPageToCanvas({ page, viewport: { width: 1279.6, height: 853.1 }, canvas: c, dpr: 2.4, maxAxisPx: 4096, maxPixels: budget, renderKey: 'k', rasterizer: rz, reuseNear: true });
    const n = rz.renders.length;
    await renderPdfJsPageToCanvas({ page, viewport: { width: 2559.2, height: 1706.1 }, canvas: c, dpr: 2.4, maxAxisPx: 4096, maxPixels: budget, renderKey: key, rasterizer: rz, reuseNear: true });
    assert.equal(rz.renders.length, n + 1, `${key}: drawn again`);
  }
  // The rule itself.
  const r = (heldW, width, k) => baseReusable({ heldW, heldH: heldW / 1.5, width, height: width / 1.5, k, dpr: 2, tolerant: true });
  assert.equal(r(1000, 1000, 2), true, 'exact');
  assert.equal(r(900, 1000, 2), false, 'final picture (at the dpr): never less dense');
  assert.equal(r(1200, 1000, 2), true, 'final picture: a bit denser is fine');
  assert.equal(r(1300, 1000, 2), false, 'not much denser (thin lines alias)');
  assert.equal(r(850, 1000, 1.2), true, 'under a cut-out: 85 % is fine');
  assert.equal(r(750, 1000, 1.2), false, 'under a cut-out: not below 80 %');
  assert.equal(baseReusable({ heldW: 990, heldH: 660, width: 1000, height: 666, k: 1.2, dpr: 2 }), false, 'not without tolerant');
});

test('C: the open and the fit right after it share one base render', async () => {
  const rz = tellendeRasteraar();
  const canvas = doekje();
  const page = {};
  let gen = 0;
  const call = () => { const mine = ++gen; return renderPdfJsPageToCanvas({ page, viewport: { width: 1279.6, height: 853.1 }, canvas, dpr: 2.4,
    renderKey: 'k', rasterizer: rz, isCurrent: () => mine === gen, reuseNear: true }); };
  const eerste = call();
  const tweede = call();
  assert.deepEqual([await eerste, await tweede], [false, true], 'the newer request shows it');
  assert.equal(rz.renders.length, 1, 'drawn once');
  assert.equal(canvas.width, 3071);
  // Another key on the way: not shared.
  const derde = renderPdfJsPageToCanvas({ page, viewport: { width: 1279.6, height: 853.1 }, canvas: doekje(), dpr: 2.4, renderKey: 'a', rasterizer: rz });
  await derde;
  assert.equal(rz.renders.length, 2);
});

test('C: a base of the same content at a far zoom shows stretched and lets the cut-out go first', async () => {
  const volgorde = [];
  const rz = { renderPagina: async (o) => { volgorde.push(`base ${o.breedte}`); return { width: o.breedte, height: o.hoogte }; } };
  const canvas = doekje();
  const page = {};
  const budget = 1412 * 1000 * 2.4 * 2.4;
  const opts = (w, key, extra = {}) => ({ page, viewport: { width: w, height: w * 2 / 3 }, canvas, dpr: 2.4, maxAxisPx: 4096, maxPixels: budget,
    renderKey: key, rasterizer: rz, reuseNear: true, onStretched: () => volgorde.push(`stretched ${canvas.style.width}`), ...extra });
  await renderPdfJsPageToCanvas(opts(640, 'k'));
  assert.deepEqual(volgorde, ['base 1536'], 'nothing held: no stretch');
  await renderPdfJsPageToCanvas(opts(2560, 'k'));
  assert.deepEqual(volgorde.slice(1), ['stretched 2560px', 'base 3492'], 'the stretch comes before the new base is asked for');
  volgorde.length = 0;
  await renderPdfJsPageToCanvas(opts(2600, 'k'));
  assert.deepEqual(volgorde, [], 'reused: nothing to stretch');
  await renderPdfJsPageToCanvas(opts(640, 'k-other-layers'));
  assert.deepEqual(volgorde, ['base 1536'], 'other content: never shown stretched');
  await renderPdfJsPageToCanvas(opts(640, 'k'));
  volgorde.length = 0;
  await renderPdfJsPageToCanvas(opts(2560, 'k', { isCurrent: () => false }));
  assert.ok(!volgorde.some((v) => v.startsWith('stretched')), 'superseded: no stretch of a stale view');
  assert.equal(canvas.style.width, '640px');
});

test('a failed pixel transfer releases its bitmap and invalidates the old page', async () => {
  let closed = 0;
  let fail = false;
  const rasterizer = { renderPagina: async () => ({ width: 120, height: 60, close: () => closed++ }) };
  const canvas = { style: {}, getContext: () => ({ drawImage() { if (fail) throw Error('transfer'); } }) };
  const first = {};
  const draw = page => renderPdfJsPageToCanvas({ page, viewport: { width: 120, height: 60 },
    dpr: 1, rasterizer, canvas, renderKey: 'sheet' });
  assert.equal(await draw(first), true);
  fail = true;
  await assert.rejects(draw({}), /transfer/);
  assert.equal(closed, 2);
  assert.equal(canvas._pdfjsBitmap, null);
  fail = false;
  assert.equal(await draw(first), true);
  assert.equal(closed, 3, 'returning to the previous page drew fresh pixels');
});
