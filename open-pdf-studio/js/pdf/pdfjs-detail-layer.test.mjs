import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detailNodig, zichtbaarDeel, planUitsnede, dektZichtbaar, maakOperatieFilter, viewportSig, padIndex, bouwIndex, indexVoor, opsKloppen, uitsnedeInPdf,
  DETAIL_MAX_PIXELS, PDFJS_DETAIL_BASE_MAX_AXIS_PX, PdfJsDetailLayer,
} from './pdfjs-detail-layer.js';
import { pdfJsBitmapRatio } from './pdfjs-canvas-render.js';

// A 42" x 30" the external editor sheet (3024 x 2160 pt).
const BLAD = { w: 3024, h: 2160 };

test('the detail layer is needed exactly when the base bitmap is below the dpr', () => {
  for (const [zoom, dpr, nodig] of [[0.28, 1, false], [1, 1, false], [1, 2, true], [1.35, 1, false], [2, 1, true], [8, 2, true]]) {
    const k = pdfJsBitmapRatio(BLAD.w * zoom, BLAD.h * zoom, dpr, PDFJS_DETAIL_BASE_MAX_AXIS_PX);
    assert.equal(detailNodig(k, dpr), nodig, `zoom ${zoom} dpr ${dpr}`);
  }
});

test('visible part of the page, in page CSS px', () => {
  const pagina = { left: -5000, top: -3000, width: 24192, height: 17280 };
  const container = { left: 340, top: 100, right: 1564, bottom: 700 };
  assert.deepEqual(zichtbaarDeel(pagina, container), { minX: 5340, minY: 3100, maxX: 6564, maxY: 3700 });
  assert.equal(zichtbaarDeel({ left: 2000, top: 0, width: 100, height: 100 }, container), null, 'page out of view');
});

test('the detail area adds a margin, stays on the page and within the pixel budget', () => {
  const zicht = { minX: 5340, minY: 3100, maxX: 6564, maxY: 3700 };
  const a = planUitsnede(zicht, { width: 24192, height: 17280 }, 2);
  assert.ok(a.minX < zicht.minX && a.minY < zicht.minY, 'margin before');
  assert.ok(a.minX + a.width > zicht.maxX && a.minY + a.height > zicht.maxY, 'margin after');
  assert.ok(a.width * a.height * 4 <= DETAIL_MAX_PIXELS * 1.01, 'pixel budget at dpr 2');
  assert.ok(dektZichtbaar(a, zicht));
  // Against the page edge: no area outside the page.
  const rand = planUitsnede({ minX: 0, minY: 0, maxX: 800, maxY: 500 }, { width: 900, height: 600 }, 1);
  assert.deepEqual([rand.minX, rand.minY], [0, 0]);
  assert.ok(rand.minX + rand.width <= 900 && rand.minY + rand.height <= 600);
  // A huge window: the area is shrunk around its centre to the budget.
  const groot = planUitsnede({ minX: 0, minY: 0, maxX: 5000, maxY: 4000 }, { width: 50000, height: 40000 }, 2);
  assert.ok(groot.width * groot.height * 4 <= DETAIL_MAX_PIXELS * 1.01);
});

test('a scrolled view outside the drawn area asks for a new detail render', () => {
  const a = { minX: 100, minY: 100, width: 1000, height: 600 };
  assert.ok(dektZichtbaar(a, { minX: 300, minY: 200, maxX: 900, maxY: 600 }));
  assert.ok(!dektZichtbaar(a, { minX: 600, minY: 200, maxX: 1200, maxY: 600 }));
  assert.ok(!dektZichtbaar(null, { minX: 0, minY: 0, maxX: 1, maxY: 1 }));
});

test('path index: painted paths get a page-space box; state, clips, text and groups are always kept', () => {
  // pdf.js OPS codes: save 10, restore 11, transform 12, setLineWidth 2,
  // constructPath 91 (args [paintOp, data, minMax]), stroke 20, fill 22,
  // endPath 28, clip 29, showText 44, beginGroup 76, endGroup 77.
  const fn = [10, 12, 2, 91, 91, 11, 29, 91, 91, 44, 76, 91, 77, 91];
  const args = [
    [], [2, 0, 0, 2, 100, 0], [4], [20, null, [0, 0, 10, 10]], [22, null, [50, 50, 60, 60]], [],
    [], [22, null, [0, 0, 5, 5]], [22, null, [0, 0, 5, 5]], [[]], [{}], [22, null, [0, 0, 1, 1]], [], [20, null, [300, 300, 310, 310]],
  ];
  const { boxen } = padIndex(fn, args);
  const box = (i) => Array.from(boxen.slice(i * 4, i * 4 + 4));
  // Stroke under scale 2 + offset 100, line width 4 (half = 2 user units) and 0.5 pt slack.
  assert.deepEqual(box(3), [100 - 4 - 0.5, -4 - 0.5, 100 + 24 + 0.5, 24 + 0.5]);
  assert.deepEqual(box(4), [200 - 0.5, 100 - 0.5, 220 + 0.5, 120 + 0.5], 'fill: no line-width margin');
  for (const i of [0, 1, 2, 5, 6, 9, 10, 11, 12]) assert.ok(Number.isNaN(boxen[i * 4]), `op ${i} always runs`);
  assert.ok(Number.isNaN(boxen[7 * 4]), 're W f: the painted path that carries a clip always runs');
  assert.deepEqual(box(8), [-0.5, -0.5, 5.5, 5.5], 'the next path is filterable again');
  assert.deepEqual(box(13), [300 - 0.5 - 0.5, 300 - 1, 310 + 1, 310 + 1], 'after restore: identity CTM, line width 1');
  const f = maakOperatieFilter(boxen, { minX: 190, minY: 90, maxX: 230, maxY: 130 });
  assert.deepEqual(fn.map((_, i) => f(i)), [true, true, true, false, true, true, true, true, false, true, true, true, true, false]);
});

test('path index in chunks equals one pass, and is cached per page and key', async () => {
  const fn = [], args = [];
  for (let i = 0; i < 1000; i++) { fn.push(i % 50 === 0 ? 12 : 91); args.push(i % 50 === 0 ? [1, 0, 0, 1, 1, 1] : [20, null, [i, i, i + 1, i + 1]]); }
  const een = padIndex(fn, args).boxen;
  const page = {};
  const stuk = await bouwIndex(page, 'k', { fnArray: fn, argsArray: args, lastChunk: true }, { stuk: 37, pauze: async () => {} });
  assert.deepEqual(Array.from(stuk), Array.from(een));
  assert.equal(indexVoor(page, 'k'), stuk);
  assert.equal(indexVoor(page, 'anders'), null);
  assert.equal(await bouwIndex({}, 'k', { fnArray: fn, argsArray: args, lastChunk: false }), null, 'incomplete list: no index');
  assert.ok(opsKloppen({ save: 10, constructPath: 91, stroke: 20 }));
  assert.ok(!opsKloppen({ save: 10, constructPath: 92 }), 'other pdf.js op codes: no filter');
});

test('detail area to PDF space goes through the viewport (rotation and origin)', () => {
  // 90-degree viewport: PDF (x, y) -> CSS (y, x) at scale 1, as a stand-in.
  const vp = { convertToPdfPoint: (x, y) => [y - 1512, x - 1080] };
  assert.deepEqual(uitsnedeInPdf(vp, { minX: 10, minY: 20, width: 100, height: 50 }), { minX: -1492, minY: -1070, maxX: -1442, maxY: -970 });
});

test('viewport signature: same size/rotation/dpr = same, any change differs', () => {
  const v = { width: 6048, height: 4320, rotation: 0 };
  assert.equal(viewportSig(v, 2), viewportSig({ ...v }, 2));
  assert.notEqual(viewportSig(v, 2), viewportSig({ ...v, rotation: 90 }, 2));
  assert.notEqual(viewportSig(v, 2), viewportSig(v, 1));
  assert.notEqual(viewportSig(v, 2), viewportSig({ ...v, width: 6049 }, 2));
});

test('detail layer: renders the visible area at device resolution and positions it on the page', async () => {
  const oldDocument = globalThis.document;
  const gemaakt = [];
  globalThis.document = { createElement: () => {
    const c = { width: 0, height: 0, style: {}, dataset: {}, setAttribute() {},
      getContext: () => ({ fillRect() {}, drawImage() {}, setTransform() {} }) };
    gemaakt.push(c);
    return c;
  } };
  try {
    const renders = [];
    const page = { render: (p) => { renders.push(p); return { promise: Promise.resolve(), cancel() {} }; } };
    const zicht = { style: {}, dataset: {}, parentElement: null, width: 0, height: 0, getContext: () => ({ drawImage() {} }) };
    const parent = { querySelector: () => zicht };
    zicht.parentElement = parent;
    const base = { parentElement: parent, offsetLeft: 0, offsetTop: 0, width: 4096, height: 2925,
      getBoundingClientRect: () => ({ left: -4000, top: -3000, width: 24192, height: 17280 }) };
    const container = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 600 }) };
    const laag = new PdfJsDetailLayer({ getBaseCanvas: () => base, getContainer: () => container });
    const viewport = { width: 24192, height: 17280, rotation: 0 };
    laag.zetPagina({ page, viewport, viewportVoor: (s) => ({ width: 3024 * s, height: 2160 * s, rotation: 0 }),
      dpr: 2, baseRatio: 4096 / 24192, sleutel: 'k' });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const detail = renders.find((p) => p.transform);
    assert.ok(detail, 'a detail render with a transform');
    assert.equal(detail.transform[0], 2, 'device resolution');
    assert.equal(zicht.style.display, 'block');
    const left = parseFloat(zicht.style.left), top = parseFloat(zicht.style.top);
    assert.ok(left <= 4000 && left + parseFloat(zicht.style.width) >= 5200, 'covers the visible columns');
    assert.ok(top <= 3000 && top + parseFloat(zicht.style.height) >= 3600, 'covers the visible rows');
    assert.equal(zicht.width, Math.round(parseFloat(zicht.style.width) * 2));
    // Low zoom: base is sharp enough, the layer hides.
    laag.zetPagina({ page, viewport: { width: 1512, height: 1080, rotation: 0 }, viewportVoor: () => ({ width: 1, height: 1 }),
      dpr: 2, baseRatio: 2, sleutel: 'k' });
    assert.equal(zicht.style.display, 'none');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('continuous view: a layer per page uses a class canvas in its page container and frees it out of view', async () => {
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 0, height: 0, style: {}, dataset: {}, setAttribute() {},
    getContext: () => ({ fillRect() {}, drawImage() {} }) }) };
  try {
    let gemaakt = null;
    const parent = { querySelector: (sel) => { assert.equal(sel, ':scope > canvas.pdf-detail-canvas'); return gemaakt; } };
    let rect = { left: -2000, top: -1000, width: 12096, height: 8640 };
    const base = { parentElement: parent, isConnected: true, offsetLeft: 0, offsetTop: 0, style: { width: '12096px' },
      getBoundingClientRect: () => rect,
      insertAdjacentElement: (_w, el) => { gemaakt = el; } };
    const container = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 600 }) };
    const page = { render: () => ({ promise: Promise.resolve(), cancel() {} }) };
    const laag = new PdfJsDetailLayer({ getBaseCanvas: () => base, getContainer: () => container, canvasClass: 'pdf-detail-canvas' });
    laag.zetPagina({ page, viewport: { width: 12096, height: 8640, rotation: 0 }, viewportVoor: () => ({ width: 1, height: 1 }),
      dpr: 2, baseRatio: 4096 / 12096, sleutel: 'k' });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(gemaakt.className, 'pdf-detail-canvas');
    assert.equal(gemaakt.style.display, 'block');
    assert.ok(laag.inBeeld());
    rect = { left: 5000, top: 0, width: 12096, height: 8640 };
    assert.ok(!laag.inBeeld(), 'page scrolled out of view');
    laag.vrijgeven();
    assert.deepEqual([gemaakt.width, gemaakt.height, gemaakt.style.display], [0, 0, 'none']);
  } finally {
    globalThis.document = oldDocument;
  }
});

// ── Zoom without losing the sharp picture (tablet route: one PDFium worker) ──

import { stukkenVoorUitsnede, stukMetOverlap, verplaatsUitsnede } from './pdfjs-detail-layer.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A rasterizer whose renders land when the test says so. */
function uitgesteldeRasteraar() {
  const vragen = [];
  return {
    naam: 'pdfium',
    vragen,
    renderUitsnede: (o) => new Promise((resolve) => vragen.push({ ...o, land: () => resolve({ width: o.breedte, height: o.hoogte }) })),
  };
}

/**
 * A detail layer over a page at `vp` (CSS px), with the view 1200 x 600 at
 * (4000, 3000) of the page. The base canvas is at `offset` in its parent.
 * The layer's clock stands still, so the render time it records
 * (`dataset.renderMs`) is exactly 0 however slow the machine is: with the
 * real clock a loaded test runner took a millisecond and recorded '1'.
 */
function opzet({ offset = 0 } = {}) {
  const tekeningen = [];
  const zicht = { style: {}, dataset: {}, width: 0, height: 0, parentElement: null,
    getContext: () => ({ drawImage: (r, ...a) => tekeningen.push(a.length === 8 ? [a[2], a[3], a[4], a[5], a[0], a[1], r] : [r.width, r.height, a[0], a[1], 0, 0, r]), putImageData() {} }) };
  const parent = { querySelector: () => zicht };
  zicht.parentElement = parent;
  const st = { left: -4000, top: -3000 };
  const base = { parentElement: parent, offsetLeft: offset, offsetTop: offset, style: {},
    getBoundingClientRect: () => ({ left: st.left, top: st.top, width: 1e6, height: 1e6 }) };
  const container = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 600 }) };
  const laag = new PdfJsDetailLayer({ getBaseCanvas: () => base, getContainer: () => container, now: () => 0 });
  return { laag, zicht, base, st, tekeningen };
}

const VP = (w, rotation = 0) => ({ width: w, height: w * 2160 / 3024, rotation, scale: w / 3024 });
const bron = (page, vp, rz, sleutel = '1|0|0|0||pdfium') => ({ page, viewport: vp, viewportVoor: () => vp, dpr: 2,
  baseRatio: 4096 / vp.width, sleutel, rasterizer: rz });

/** Lands every piece asked for so far, and those it leads to. */
async function landAlles(rz) {
  for (let n = 0; n < 20; n++) {
    const open = rz.vragen.filter((v) => !v.geland);
    if (!open.length) return;
    for (const v of open) { v.geland = true; v.land(); }
    await tick();
  }
}

test('A: a second update while the cut-out is on its way does not draw it again', async () => {
  const { laag } = opzet();
  const rz = uitgesteldeRasteraar();
  const page = {};
  laag.zetPagina(bron(page, VP(24192), rz));
  assert.equal(rz.vragen.length, 1, 'the visible part is asked for');
  // pinchEnd's scroll event: planBijwerken -> werkBij while the first is in flight.
  laag.werkBij();
  laag.planBijwerken(0);
  await tick();
  assert.equal(rz.vragen.length, 1, 'no second render of the same view');
  // A second render of the same view (an open and the fit after it) neither.
  laag.zetPagina(bron(page, VP(24192), rz));
  assert.equal(rz.vragen.length, 1, 'the same view again: the render on its way lands');
  rz.vragen[0].land();
  await tick();
  assert.equal(laag._canvas.style.display, 'block', 'and it is shown');
  await landAlles(rz);
  const n = rz.vragen.length;
  laag.zetPagina(bron(page, VP(24192), rz));
  assert.equal(rz.vragen.length, n, 'a landed cut-out of the same view is kept as it is');
});

test('A: the guard still throws away a cut-out of a page or document that is gone', async () => {
  const { laag, zicht } = opzet();
  const rz = uitgesteldeRasteraar();
  const page = {};
  laag.zetPagina(bron(page, VP(24192), rz));
  // Another document: the same page number and key, another page object.
  const ander = {};
  laag.zetPagina(bron(ander, VP(24192), rz));
  assert.equal(rz.vragen.length, 2);
  rz.vragen[0].land();
  await tick();
  assert.equal(zicht.dataset.renderMs, undefined, 'nothing of the old document lands');
  assert.equal(zicht.style.display, 'none', 'not shown');
  rz.vragen[1].land();
  await tick();
  assert.equal(zicht.style.display, 'block');
  // A page change announced before the render's first await: the shown
  // cut-out goes at once and the one on its way is thrown away.
  await landAlles(rz);
  const n = rz.vragen.length;
  laag.planBijwerken(0);
  laag._uitsnede = null;
  laag.werkBij();
  assert.equal(rz.vragen.length, n + 1, 'a render on its way');
  laag.alleenVoorPagina({}, 0);
  assert.equal(zicht.style.display, 'none', 'gone at once');
  zicht.dataset.renderMs = '';
  rz.vragen[n].land();
  await tick();
  assert.equal(zicht.style.display, 'none', 'the late render does not land');
  assert.equal(zicht.dataset.renderMs, '');
});

test('B: a zoom keeps the sharp cut-out up, placed for the new zoom, until the new one lands', async () => {
  const { laag, zicht } = opzet({ offset: 40 });
  const rz = uitgesteldeRasteraar();
  const page = {};
  laag.zetPagina(bron(page, VP(24192), rz));
  await landAlles(rz);
  assert.equal(zicht.style.display, 'block');
  const voor = ['left', 'top', 'width', 'height'].map((k) => parseFloat(zicht.style[k]));
  const n = rz.vragen.length;
  // Twice the zoom, same content.
  laag.zetPagina(bron(page, VP(48384), rz));
  assert.equal(zicht.style.display, 'block', 'still shown while the new one is drawn');
  const na = ['left', 'top', 'width', 'height'].map((k) => parseFloat(zicht.style[k]));
  assert.deepEqual(na, [40 + (voor[0] - 40) * 2, 40 + (voor[1] - 40) * 2, voor[2] * 2, voor[3] * 2], 'its page area at the new zoom');
  assert.equal(laag._uitsnede, null, 'not taken for a cut-out of the new zoom');
  assert.equal(rz.vragen.length, n + 1, 'the new one is asked for');
  // The new zoom's cut-out lands and takes the old one's place.
  zicht.dataset.renderMs = '';
  rz.vragen[n].land();
  await tick();
  assert.equal(zicht.dataset.renderMs, '0', 'the new zoom\'s cut-out replaced it');
  assert.equal(laag._uitsnede.vpSig, viewportSig(VP(48384), 2));
});

test('B: a render for the zoom before never lands over the new zoom', async () => {
  const { laag, zicht } = opzet();
  const rz = uitgesteldeRasteraar();
  const page = {};
  laag.zetPagina(bron(page, VP(24192), rz));
  await landAlles(rz);
  laag.zetPagina(bron(page, VP(30000), rz));
  const n = rz.vragen.length;
  laag.zetPagina(bron(page, VP(36000), rz));
  zicht.dataset.renderMs = '';
  rz.vragen[n - 1].land();
  await tick();
  assert.equal(zicht.dataset.renderMs, '', 'the 30000 render is thrown away');
  assert.equal(parseFloat(zicht.style.width) > 0, true);
});

/** A shown cut-out; returns what a change does to it before anything lands. */
async function getoond() {
  const o = opzet();
  const rz = uitgesteldeRasteraar();
  const page = {};
  o.laag.zetPagina(bron(page, VP(24192), rz, '1|0|0|0|ap1|pdfium'));
  await landAlles(rz);
  assert.equal(o.zicht.style.display, 'block');
  return { ...o, rz, page };
}

test('B: a markup moved, added or deleted under the cut-out (/AP set) takes it away at once', async () => {
  const { laag, zicht, page } = await getoond();
  // The new key is known before the base render starts.
  laag.alleenVoorSleutel(page, '1|0|0|0|ap2|pdfium');
  assert.equal(zicht.style.display, 'none');
  const o = await getoond();
  // Also when it reaches zetPagina first, at the same zoom.
  o.laag.zetPagina(bron(o.page, VP(24192), o.rz, '1|0|0|0|ap2|pdfium'));
  assert.equal(o.zicht.style.display, 'none', 'not kept until the new one lands');
});

test('B: a native layer (OCG) toggle takes the cut-out away at once', async () => {
  const { laag, zicht, page } = await getoond();
  laag.alleenVoorSleutel(page, '1|0|1|0|ap1|pdfjs');
  assert.equal(zicht.style.display, 'none');
  const o = await getoond();
  o.laag.zetPagina(bron(o.page, VP(48384), o.rz, '1|0|1|0|ap1|pdfium'));
  assert.equal(o.zicht.style.display, 'none', 'also with a zoom: never placed with other layers');
});

test('B: a rotation takes the cut-out away at once', async () => {
  const { laag, zicht, page } = await getoond();
  laag.alleenVoorPagina(page, 90);
  assert.equal(zicht.style.display, 'none');
  const o = await getoond();
  o.laag.zetPagina(bron(o.page, VP(24192, 90), o.rz, '1|90|0|0|ap1|pdfium'));
  assert.equal(o.zicht.style.display, 'none', 'never placed in another rotation');
  assert.equal(verplaatsUitsnede({ minX: 1, minY: 1, width: 1, height: 1 }, VP(10), VP(20, 90)), null);
});

test('B: a page change or document switch takes the cut-out away at once', async () => {
  const { laag, zicht } = await getoond();
  laag.alleenVoorPagina({}, 0);
  assert.equal(zicht.style.display, 'none', 'another page object');
  const o = await getoond();
  o.laag.alleenVoorSleutel(o.page, '2|0|0|0|ap1|pdfium');
  assert.equal(o.zicht.style.display, 'none', 'another page number');
  const p = await getoond();
  const n = p.rz.vragen.length;
  p.laag.zetPagina(bron({}, VP(48384), p.rz, '1|0|0|0|ap1|pdfium'));
  assert.equal(p.zicht.style.display, 'none', 'another document at another zoom: not kept');
  assert.equal(p.rz.vragen.length, n + 1);
});

test('D: the visible part is drawn first, then the margin; the pieces tile the cut-out', async () => {
  const u = { minX: 3700, minY: 2850, width: 1800, height: 900 };
  const zicht = { minX: 4000, minY: 3000, maxX: 5200, maxY: 3600 };
  for (const dpr of [1, 2, 2.4, 3]) {
    const st = stukkenVoorUitsnede(u, zicht, dpr);
    const W = Math.round(u.width * dpr), H = Math.round(u.height * dpr);
    // The first piece covers the visible part.
    const [v] = st;
    assert.ok(v.x <= (zicht.minX - u.minX) * dpr && v.x + v.w >= (zicht.maxX - u.minX) * dpr - 1e-9, `dpr ${dpr} x`);
    assert.ok(v.y <= (zicht.minY - u.minY) * dpr && v.y + v.h >= (zicht.maxY - u.minY) * dpr - 1e-9, `dpr ${dpr} y`);
    // Whole device pixels, no gap and no overlap.
    const bedekt = new Uint8Array(W * H);
    for (const s of st) {
      for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isInteger(s[k]));
      for (let y = s.y; y < s.y + s.h; y++) for (let x = s.x; x < s.x + s.w; x++) bedekt[y * W + x]++;
    }
    assert.ok(bedekt.every((c) => c === 1), `dpr ${dpr}: each pixel exactly once`);
  }
  assert.equal(stukkenVoorUitsnede(u, null, 2).length, 1, 'nothing in view: one piece');
  // The overlap stays inside the cut-out.
  assert.deepEqual(stukMetOverlap({ x: 0, y: 0, w: 100, h: 50 }, 300, 200), { x: 0, y: 0, w: 116, h: 66 });
  assert.deepEqual(stukMetOverlap({ x: 200, y: 150, w: 100, h: 50 }, 300, 200), { x: 184, y: 134, w: 116, h: 66 });
  assert.equal(stukkenVoorUitsnede(u, { minX: 0, minY: 0, maxX: 1e5, maxY: 1e5 }, 2).length, 1, 'all in view: one piece');

  const { laag, zicht: canvas, tekeningen } = opzet();
  const rz = uitgesteldeRasteraar();
  laag.zetPagina(bron({}, VP(24192), rz));
  const eerste = rz.vragen[0];
  // The view is (4000, 3000) to (5200, 3600) of the page.
  assert.ok(eerste.uitsnede.minX <= 4000 && eerste.uitsnede.minX + eerste.uitsnede.width >= 5200);
  assert.ok(eerste.uitsnede.width < 1300, 'only the visible part first');
  eerste.land();
  await tick();
  assert.equal(canvas.style.display, 'block', 'shown after the first piece');
  assert.ok(canvas.dataset.renderMs !== undefined);
  assert.equal(canvas.width, Math.round(parseFloat(canvas.style.width) * 2), 'the canvas has the whole cut-out\'s size');
  await landAlles(rz);
  assert.ok(rz.vragen.length > 1, 'the margin follows');
  const opp = tekeningen.reduce((a, [w, h]) => a + w * h, 0);
  assert.equal(opp, canvas.width * canvas.height, 'the pieces fill the canvas');
  // Margin pieces are drawn with an overlap past their inner edges, which is cut off.
  for (const [w, h, x, y, sx, sy, r] of tekeningen.slice(1)) {
    assert.ok(r.width >= w && r.height >= h && sx >= 0 && sy >= 0 && sx + w <= r.width && sy + h <= r.height);
    assert.ok(r.width > w || r.height > h, 'an overlap on an inner edge');
    assert.ok(x >= 0 && y >= 0 && x + w <= canvas.width && y + h <= canvas.height);
  }
  // Each piece's corner sits on the cut-out's pixel grid.
  const u0 = laag._uitsnede;
  for (const v of rz.vragen) {
    const dx = (v.uitsnede.minX - u0.minX) * 2, dy = (v.uitsnede.minY - u0.minY) * 2;
    assert.ok(Math.abs(dx - Math.round(dx)) < 1e-6 && Math.abs(dy - Math.round(dy)) < 1e-6);
  }
});

test('closing the last drawing releases the detail rasterizer and its pixels even after canvas removal', async () => {
  const { register } = await import('node:module');
  register('../core/app-test-hooks.mjs', import.meta.url);
  register('./saver-test-hooks.mjs', import.meta.url);
  const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
  installeerBrowserStubs();
  const { clearPdfView, getPdfJsDetailLayer } = await import('./renderer.js');
  const layer = getPdfJsDetailLayer();
  const bytes = new Uint8Array([1, 2, 3]);
  layer.zetPagina({ page: {}, viewport: {}, dpr: 1, baseRatio: 1, sleutel: 'closed',
    rasterizer: { renderPagina: () => bytes } });
  assert.equal(layer._bron.rasterizer.renderPagina(), bytes);
  layer._canvas = { width: 800, height: 300, style: {} };
  clearPdfView();
  assert.equal(layer._bron, null);
  assert.equal(layer._canvas.width, 0);
  assert.equal(layer._canvas.height, 0);
});
