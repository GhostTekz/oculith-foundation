// The zoom a sheet opens at on a page turn in a set of mixed sheet sizes
// (fit-carry.js), and where the single-page view and the computer's viewport
// apply it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { carriedFit, fitZoom, isFitted, sheetSizeKey, FIT_PAGE, FIT_WIDTH } from './fit-carry.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (p) => readFileSync(join(HERE, p), 'utf8');

// A drawing set as it comes: letter cover, 11 x 17, 36 x 24, 42 x 30 (points).
const LETTER = { width: 792, height: 612 };
const TABLOID = { width: 1224, height: 792 };
const D = { width: 2592, height: 1728 };
const E = { width: 3024, height: 2160 };
const AREA = { width: 1216, height: 597 }; // the gate tablet's page area, CSS px
const SET = [LETTER, TABLOID, D, D, E, D, TABLOID, LETTER];

/** Opens at Fit Page / Fit Width on `first`, as the open and the Fit commands note it. */
function fitted(mode, first) {
  const zoom = fitZoom(mode, first.width, first.height, AREA.width, AREA.height);
  return { scale: zoom, fittedScale: zoom, fitMode: mode, fittedFor: sheetSizeKey(first.width, first.height) };
}
/** One turn: what the render does before it draws the sheet. */
function turn(view, sheet) {
  const next = carriedFit(view, sheet, AREA);
  return next ? { ...view, ...next } : view;
}

test('fitted: every sheet of every size opens at its own fit page, forward and back', () => {
  let view = fitted(FIT_PAGE, LETTER);
  for (const sheet of [...SET, ...SET.slice().reverse()]) {
    view = turn(view, sheet);
    assert.ok(Math.abs(view.scale - Math.min(AREA.width / sheet.width, AREA.height / sheet.height)) < 1e-12, `${sheet.width}x${sheet.height}`);
    assert.ok(isFitted(view.scale, view.fittedScale));
  }
});

test('fit width is kept as fit width on every size', () => {
  let view = fitted(FIT_WIDTH, D);
  for (const sheet of SET) {
    view = turn(view, sheet);
    assert.ok(Math.abs(view.scale - AREA.width / sheet.width) < 1e-12);
    assert.equal(view.fitMode, FIT_WIDTH);
  }
});

test('a zoom the person set is kept as the same percentage on every sheet', () => {
  for (const zoom of [0.5, 1, 1.6, 4]) {
    let view = { ...fitted(FIT_PAGE, LETTER), scale: zoom };
    for (const sheet of SET) {
      view = turn(view, sheet);
      assert.equal(view.scale, zoom, `${zoom} on ${sheet.width}x${sheet.height}`);
    }
  }
});

test('the cover\'s fit is not carried onto a 36 x 24 sheet (the fault: zoomed in at the bitmap cap)', () => {
  const view = turn(fitted(FIT_PAGE, LETTER), D);
  assert.ok(view.scale < 0.35, `36 x 24 at ${view.scale}, the cover's fit was ${fitted(FIT_PAGE, LETTER).scale}`);
  // Its bitmap at dpr 2 is within the page area's pixels, far below the 4096 px cap.
  assert.ok(D.width * view.scale * 2 <= AREA.width * 2 + 1);
});

test('a sheet of the same size keeps the zoom exactly (no needless re-render)', () => {
  const view = fitted(FIT_PAGE, D);
  assert.equal(carriedFit(view, { ...D }, AREA), null);
});

test('a turned sheet (90°) is a sheet of another size on screen: fitted again', () => {
  const view = fitted(FIT_PAGE, D);
  const next = carriedFit(view, { width: D.height, height: D.width }, AREA);
  assert.ok(next && Math.abs(next.scale - AREA.height / D.width) < 1e-12);
});

test('fitted means within 0.1 % of the fit zoom; nothing without a fit or a size', () => {
  assert.equal(isFitted(1, 1), true);
  assert.equal(isFitted(1.0009, 1), true);
  assert.equal(isFitted(1.002, 1), false);
  assert.equal(isFitted(1, undefined), false);
  assert.equal(carriedFit({ scale: 1, fittedScale: undefined }, D, AREA), null);
  assert.equal(carriedFit(fitted(FIT_PAGE, LETTER), D, { width: 0, height: 0 }), null);
  assert.equal(carriedFit(fitted(FIT_PAGE, LETTER), { width: 0, height: 0 }, AREA), null);
});

test('the rule only changes the view: nothing of the document or its markups', () => {
  const view = Object.freeze(fitted(FIT_PAGE, LETTER));
  const next = carriedFit(view, D, AREA);
  assert.deepEqual(Object.keys(next).sort(), ['fittedFor', 'fittedScale', 'scale']);
  // The saver and the session never write the fit's fields.
  for (const file of ['saver.js']) {
    const text = source(file);
    for (const field of ['fittedScale', 'fittedFor', 'fitMode', 'fittedZoom']) assert.ok(!text.includes(field), `${file} mentions ${field}`);
  }
});

test('single page: the render carries the fit before it reads the zoom, on every path that turns a page', () => {
  const r = source('renderer.js');
  const impl = r.slice(r.indexOf('async function _renderPageImpl('));
  const carry = impl.indexOf('_carryFitTo(doc, page, pageNum)');
  const read = impl.indexOf('const scale = doc.scale;');
  assert.ok(carry > 0 && read > carry, 'carry before the zoom is read');
  assert.ok(!impl.slice(0, carry).includes('doc.scale'), 'no zoom read before the carry');
  // Next / Previous, the sheet index, links, Back / Forward and session restore go
  // through goToPage, which draws with renderPage; a find hit and page
  // insert / delete call renderPage themselves.
  const goTo = r.slice(r.indexOf('async function _goToPageImpl('), r.indexOf('// Zoom controls.'));
  assert.match(goTo, /await renderPage\(drawn\)/);
  assert.match(source('../search/find-bar.js'), /await renderPage\(result\.pageNum\)/);
  // Fit Page, Fit Width and the open's preset note the fit before they draw.
  assert.match(r, /_noteFit\(fit\.doc, FIT_WIDTH, newZoom/);
  assert.match(r, /_noteFit\(fit\.doc, FIT_PAGE, newZoom, fit\.pageW, fit\.pageH\)/);
  assert.match(r.slice(r.indexOf('export async function presetFitScale(')), /_noteFit\(fit\.doc, FIT_PAGE, zoom, fit\.pageW, fit\.pageH\)/);
  // The continuous view keeps one zoom for all pages (fit width on the widest).
  assert.match(r.slice(r.indexOf('function _carriedFitFor(')), /if \(doc\.viewMode === 'continuous' \|\| doc\.facingSpread\) return null;/);
});

test('the tablet refits a layout change in the mode of the last fit', () => {
  const shell = readFileSync(join(HERE, '../solid/components/tablet/TabletShell.jsx'), 'utf8');
  assert.match(shell, /m\.refitView\(\)/);
  assert.match(source('renderer.js'), /export function refitView\(\) \{\s*const doc = getActiveDocument\(\);\s*return doc\?\.fitMode === FIT_WIDTH \? fitWidth\(\) : fitPage\(\);/);
});

test('computer: the vector viewport carries the fit on a page change, keeps a set zoom', () => {
  const v = source('pdf-viewport.js');
  const setPage = v.slice(v.indexOf('export function setPage('), v.indexOf('export function computeFitZoom('));
  const order = ['vervolg', '_suppressNextFit', 'isNewDocument || isRotationChange', '_fitCarries()', 'keep the user\'s zoom'].map((k) => setPage.indexOf(k));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), `branches in order: ${order}`);
  const fit = v.slice(v.indexOf('export function fitToViewport('));
  assert.match(fit, /viewport\.fittedZoom = newZoom;/);
  assert.match(fit, /viewport\.fittedFor = sheetSizeKey\(fitW, fitH\);/);
});

test('tablet: a sheet fitted while the on-screen keyboard was up fits the whole area once it goes', () => {
  const shell = readFileSync(join(HERE, '../solid/components/tablet/TabletShell.jsx'), 'utf8');
  // The keyboard going (height grows) with nothing typed schedules the check.
  assert.match(shell, /const gone = r\.height > prev\.height;[\s\S]*if \(gone && !typingNow\(\)\) \{ clearTimeout\(timer\); timer = setTimeout\(refitAfterKeyboard, 250\); \}/);
  // Only while fitted, and only when the fit no longer matches the area.
  const fn = shell.slice(shell.indexOf('const refitAfterKeyboard'), shell.indexOf('let size ='));
  // Never while a field is being typed in (the sheet index's search, a text box, the zoom field) or a pinch runs.
  assert.match(fn, /if \(!doc\?\.pdfDoc \|\| typingNow\(\) \|\| pinchActief\(\)\) return;/);
  // Never a sheet the person zoomed (or panned at a zoom): only a view still at its fit.
  assert.match(fn, /shouldRefit\(\{ rotated: false, scale: doc\.scale, fittedScale: doc\.fittedScale \}\)/);
  assert.match(fn, /if \(await m\.fitIsOff\(\)\) await m\.refitView\(\);/);
  const r = source('renderer.js');
  assert.match(r.slice(r.indexOf('export async function fitIsOff(')), /return zoom > 0 && Math\.abs\(zoom - fit\.doc\.scale\) > zoom \* 1e-3;/);
});
