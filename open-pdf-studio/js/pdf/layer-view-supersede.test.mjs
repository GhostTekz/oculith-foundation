// A layer view change must let the worker pool drop the old view's queued
// work: every change announces the view's new generation on its own render
// lane, and the display requests carry the lane and the generation of the
// selection their visibility came from. Drives the real selection queue,
// invokeTileRegion and renderPdfPage with a stubbed native bridge.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
// The selection queue imports the renderer and panels; these hooks load them
// as thin stand-ins, with the platform bridge answered below.
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const calls = [];
const invoke = async (cmd, args) => {
  calls.push({ cmd, args });
  if (cmd === 'page_content_size') return 12_000_000;
  if (cmd === 'render_pdf_page_region' || cmd === 'render_pdf_page') return new Uint8Array(8);
  return null;
};
globalThis.__saverTest = { impl: { invoke, nativeRenderAvailable: () => true, isTauri: () => true, isMobile: () => false } };
globalThis.window.location ??= { search: '' };
globalThis.window.__TAURI__ = { os: { type: () => 'linux' }, core: { invoke } };

const { state } = await import('../core/state.js');
const selection = await import('./native-ocg-selection.js');
const { invokeTileRegion } = await import('./progressive-render.js');
const { renderPdfPage } = await import('./engine-router.js');

// A PDF.js-like document with two indirect layers.
function layeredDoc(filePath) {
  const config = new Map([
    ['12R', { visible: true, name: 'E-POWER' }],
    ['14R', { visible: true, name: 'E-TRAY' }],
  ]);
  config.setVisibility = () => {};
  const pdfDoc = { numPages: 1, getOptionalContentConfig: async () => config };
  return { id: `doc-${Math.random()}`, filePath, pdfDoc, annotations: [], pageRotations: {} };
}

// Selection changes re-render only the active document; keep these inactive.
async function inactive(change) {
  const active = state.activeDocumentIndex;
  state.activeDocumentIndex = -1;
  try { return await change(); } finally { state.activeDocumentIndex = active; }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const notes = () => calls.filter((c) => c.cmd === 'note_render_generation').map((c) => c.args);

test('every layer view change announces its generation on the view\'s own lane', async () => {
  const doc = layeredDoc('/drawings/a.pdf');
  const other = layeredDoc('/drawings/b.pdf');
  state.documents = [doc, other];
  await inactive(async () => {
    await selection.initializeNativeOcgSelection(doc);
    await selection.initializeNativeOcgSelection(other);
    calls.length = 0;
    // Hide, reset, then A -> B -> A.
    await selection.setNativeOcgVisibility(doc, '12R', false);
    await selection.resetNativeOcgSelection(doc);
    await selection.soloNativeOcg(doc, '12R');
    await selection.soloNativeOcg(doc, '14R');
    await selection.soloNativeOcg(doc, '12R');
    await settle();
  });
  const lane = selection.nativeOcgSelectionForDocument(doc).lane;
  assert.equal(typeof lane, 'string');
  assert.notEqual(lane, selection.nativeOcgSelectionForDocument(other).lane, 'each view has its own lane');
  assert.deepEqual(notes(), [1, 2, 3, 4, 5].map((generation) => ({ lane, generation })));
  // The current view carries the newest generation: it is never behind.
  assert.deepEqual(selection.nativeOcgRenderTicket(selection.nativeOcgSelectionForDocument(doc)),
    { layerLane: lane, layerGeneration: 5 });
  // An unchanged view announces nothing.
  calls.length = 0;
  await inactive(() => selection.soloNativeOcg(doc, '12R'));
  await settle();
  assert.deepEqual(notes(), []);
});

test('a document without a layer view carries no ticket', () => {
  assert.deepEqual(selection.nativeOcgRenderTicket(selection.nativeOcgSelectionForDocument(null)), {});
  assert.deepEqual(selection.nativeOcgRenderTicket(undefined), {});
});

test('tiles and whole pages carry the ticket of their own selection to PDFium', async () => {
  const ticket = { layerLane: 'load:layers:7', layerGeneration: 3 };
  const hidden = [{ object_number: 12, generation: 0, visible: false }];
  calls.length = 0;
  await invokeTileRegion({ path: '/drawings/c.pdf', pageIndex: 0, scale: 0.2, rotation: 0,
    regionXPt: 0, regionYPt: 0, regionWPt: 10, regionHPt: 10, annotAppearance: null,
    ocgVisibility: hidden, layerTicket: ticket, renderLane: 'load:progressive', renderGeneration: 9 });
  const region = calls.find((c) => c.cmd === 'render_pdf_page_region').args;
  assert.equal(region.layerLane, 'load:layers:7');
  assert.equal(region.layerGeneration, 3);
  assert.equal(region.renderLane, 'load:progressive');
  assert.equal(region.renderGeneration, 9);
  assert.equal('layerTicket' in region, false);
  assert.deepEqual(region.ocgVisibility, hidden);

  calls.length = 0;
  await renderPdfPage({ path: '/drawings/c.pdf', pageIndex: 0, scale: 0.1, ocgVisibility: hidden,
    annotAppearance: null, layerTicket: ticket });
  const page = calls.find((c) => c.cmd === 'render_pdf_page').args;
  assert.equal(page.layerLane, 'load:layers:7');
  assert.equal(page.layerGeneration, 3);

  // Without a ticket (exports, print), nothing can drop the request.
  calls.length = 0;
  await renderPdfPage({ path: '/drawings/c.pdf', pageIndex: 0, scale: 0.1, ocgVisibility: hidden, annotAppearance: null });
  const plain = calls.find((c) => c.cmd === 'render_pdf_page').args;
  assert.equal('layerLane' in plain, false);
});
