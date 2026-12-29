// The base bitmap of a large sheet zoomed in (single-page view, PDF.js /
// PDFium-web): past the 4096 px axis cap it gets the page area's pixels, and
// the detail layer draws the visible part sharp at the dpr on top.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfJsBitmapRatio } from './pdfjs-canvas-render.js';
import { basisPixelBudget, detailPixelBudget, detailNodig, planUitsnede, dektZichtbaar, PDFJS_DETAIL_BASE_MAX_AXIS_PX, BASIS_MIN_PIXELS, DETAIL_MAX_PIXELS, PdfJsDetailLayer } from './pdfjs-detail-layer.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const AREA = { w: 1216, h: 597 }; // the gate tablet's page area, CSS px, dpr 2
const DPR = 2;
const BUDGET = basisPixelBudget(AREA.w, AREA.h, DPR);
const D = { w: 2592, h: 1728 }; // 36 x 24 in
const E = { w: 3024, h: 2160 }; // 42 x 30 in
const ratio = (sheet, zoom, budget = BUDGET) => pdfJsBitmapRatio(sheet.w * zoom, sheet.h * zoom, DPR, PDFJS_DETAIL_BASE_MAX_AXIS_PX, budget);
const pixels = (sheet, zoom, budget = BUDGET) => { const k = ratio(sheet, zoom, budget); return Math.floor(sheet.w * zoom * k) * Math.floor(sheet.h * zoom * k); };

test('the budget is the page area in device pixels, with a floor', () => {
  assert.equal(BUDGET, 1216 * 597 * 4);
  assert.equal(basisPixelBudget(0, 0, 2), BASIS_MIN_PIXELS);
  assert.equal(basisPixelBudget(100, 100, 0), BASIS_MIN_PIXELS);
});

test('a sheet whose whole bitmap fits under the cap is drawn at the dpr, as before (no detail layer added)', () => {
  for (const [sheet, zoom] of [[D, 0.345], [D, 0.6], [D, 0.79], [E, 0.27], [E, 0.67], [{ w: 792, h: 612 }, 0.975], [{ w: 792, h: 612 }, 2.5]]) {
    const k = ratio(sheet, zoom);
    assert.equal(k, DPR, `${sheet.w} at ${zoom}`);
    assert.equal(detailNodig(k, DPR), false);
    // Same as without the budget.
    assert.equal(k, ratio(sheet, zoom, Infinity));
  }
});

test('past the cap: the base costs the page area (what a fitted sheet costs), not the 4096 px cap', () => {
  const fitted = pixels(D, Math.min(AREA.w / D.w, AREA.h / D.h));
  for (const [sheet, zoom] of [[D, 0.975], [D, 1.6], [D, 4], [E, 1], [E, 8]]) {
    const capped = pixels(sheet, zoom, Infinity);
    const budgeted = pixels(sheet, zoom);
    assert.ok(budgeted <= BUDGET * 1.001, `${sheet.w} at ${zoom}: ${budgeted}`);
    assert.ok(budgeted < capped, `${sheet.w} at ${zoom}: below the cap's ${capped}`);
    assert.ok(budgeted <= fitted * 1.5, `${sheet.w} at ${zoom}: about a fitted sheet (${fitted})`);
    // Held still, the visible part is drawn sharp at the dpr by the detail layer.
    assert.equal(detailNodig(ratio(sheet, zoom), DPR), true);
  }
});

test('the N7 case: a 36 x 24 sheet at the cover\'s zoom, 4096 x 2730 before, the area\'s pixels now', () => {
  const zoom = 0.9753;
  const k0 = ratio(D, zoom, Infinity);
  assert.deepEqual([Math.floor(D.w * zoom * k0), Math.floor(D.h * zoom * k0)], [4096, 2730]);
  const k = ratio(D, zoom);
  const w = Math.floor(D.w * zoom * k), h = Math.floor(D.h * zoom * k);
  assert.ok(w * h <= BUDGET && w * h > BUDGET * 0.99, `${w} x ${h}`);
});

test('every zoom past the cap gets the same base bitmap (a zoom step only changes its CSS size)', () => {
  const size = (zoom) => { const k = ratio(E, zoom); return `${Math.floor(E.w * zoom * k)}x${Math.floor(E.h * zoom * k)}`; };
  assert.equal(size(2), size(3));
  assert.equal(size(3), size(7.5));
});

test('the single page view passes the budget; the continuous view and the native path do not', () => {
  const r = readFileSync(join(HERE, 'renderer.js'), 'utf8');
  const single = r.slice(r.indexOf('// Basisbitmap tot PDFJS_DETAIL_BASE_MAX_AXIS_PX'), r.indexOf('_zetDetail(_opLijst);'));
  assert.match(single, /maxPixels: _basePixelBudget\(\)/);
  assert.equal((r.match(/maxPixels: _basePixelBudget\(/g) || []).length, 1);
  assert.match(r.slice(r.indexOf('function _basePixelBudget(')), /return basisPixelBudget\(area\?\.clientWidth, area\?\.clientHeight, getCanvasDPR\(\)\);/);
  // A sheet drawn ahead has the size its turn asks for, or it is never used.
  assert.match(r, /pageBitmapSize\(viewport, getCanvasDPR\(\), PDFJS_DETAIL_BASE_MAX_AXIS_PX, _basePixelBudget\(\)\)/);
});

test('a hidden cut-out lets its pixels go when the next sheet needs none', () => {
  const canvas = { width: 3648, height: 1792, style: { display: 'block' }, parentElement: {}, dataset: {} };
  const base = { parentElement: canvas.parentElement };
  const layer = new PdfJsDetailLayer({ getBaseCanvas: () => base, getContainer: () => null });
  layer._canvas = canvas;
  layer.zetPagina({ page: {}, viewport: { width: 895, height: 597, rotation: 0 }, viewportVoor: () => null, dpr: 2, baseRatio: 2, sleutel: 'k' });
  assert.equal(canvas.style.display, 'none');
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

test('the cut-out: twice the page area at most, always covering the visible part', () => {
  const budget = detailPixelBudget(AREA.w, AREA.h, DPR);
  assert.equal(budget, 2 * AREA.w * AREA.h * DPR * DPR);
  assert.equal(detailPixelBudget(5000, 4000, 2), DETAIL_MAX_PIXELS, 'never above the old maximum');
  // A 36 x 24 sheet at 100 %: the page fills the area; the view anywhere on the sheet.
  const page = { width: D.w, height: D.h };
  // Every corner and edge of the sheet and its middle: the view held there is covered.
  const X = [0, (D.w - AREA.w) / 2, D.w - AREA.w], Y = [0, (D.h - AREA.h) / 2, D.h - AREA.h];
  for (const [x, y] of [...X.flatMap((x) => Y.map((y) => [x, y])), [700, 500]]) {
    const visible = { minX: x, minY: y, maxX: x + AREA.w, maxY: y + AREA.h };
    const before = planUitsnede(visible, page, DPR);
    const now = planUitsnede(visible, page, DPR, { maxPixels: budget });
    assert.ok(dektZichtbaar(now, visible), `covers the view at ${x},${y}`);
    assert.ok(now.width * now.height * DPR * DPR <= budget * 1.01, 'within the budget (to the pixel rounding)');
    assert.ok(now.width * now.height <= before.width * before.height, 'not larger than before');
    assert.ok(now.minX >= 0 && now.minY >= 0 && now.minX + now.width <= D.w + 1 && now.minY + now.height <= D.h + 1, 'on the sheet');
    if (x === 700) assert.ok(now.width * now.height < 0.6 * before.width * before.height, `about half the pixels in the middle of the sheet: ${now.width}x${now.height} vs ${before.width}x${before.height}`);
  }
});

test('the detail layer takes its budget from the page area\'s box', () => {
  const src = readFileSync(join(HERE, 'pdfjs-detail-layer.js'), 'utf8');
  assert.match(src, /planUitsnede\(zichtbaar, bron\.viewport, bron\.dpr,\s*\{ maxPixels: detailPixelBudget\(vak\.right - vak\.left, vak\.bottom - vak\.top, bron\.dpr\) \}\)/);
});

test('the cut-out covers the view at every corner and edge of a 42 x 30 sheet at 100 %, 250 % and 800 %, and of a scan at 100 % on a wide screen', () => {
  for (const [area, dpr] of [[AREA, DPR], [{ w: 1696, h: 1020 }, 2.5]]) {
    const budget = detailPixelBudget(area.w, area.h, dpr);
    for (const zoom of [1, 2.5, 8]) {
      const page = { width: E.w * zoom, height: E.h * zoom };
      const X = [0, (page.width - area.w) / 2, page.width - area.w], Y = [0, (page.height - area.h) / 2, page.height - area.h];
      for (const x of X) for (const y of Y) {
        const visible = { minX: x, minY: y, maxX: x + area.w, maxY: y + area.h };
        const cut = planUitsnede(visible, page, dpr, { maxPixels: budget });
        assert.ok(dektZichtbaar(cut, visible), `${area.w} dpr ${dpr} zoom ${zoom} at ${Math.round(x)},${Math.round(y)}`);
      }
    }
  }
});
