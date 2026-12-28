// On a tablet (Android, iOS) pages render in the WebView: there is no worker
// pool, so a layer view change must not announce its generation to one, and
// must ask the WebView renderers for the same pictures as before. Drives the
// real selection queue and the real thumbnail strip with a mobile platform;
// the page renderer and the PDFium web rasterizer are recording stand-ins.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url, { data: { real: ['/js/ui/panels/left-panel.js', '/js/bridge.ts'] } });
register('./saver-test-hooks.mjs', import.meta.url, {
  data: { stub: ['js/pdf/renderer.js', 'js/pdf/pdfium-web/pdfium-web-rasterizer.js'] },
});
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

// The PDF.js thumbnail path races a 10 s timer; it must not hold the run open.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...args) => {
  const timer = realSetTimeout(...args);
  timer?.unref?.();
  return timer;
};

const ipc = [];
const requests = [];
const invoke = async (cmd, args) => { ipc.push(cmd); return null; };
const platform = {
  invoke,
  isTauri: () => true,
  isMobile: () => true,
  nativeRenderAvailable: () => false,
  nativePathAccess: () => false,
};
// Every other stubbed export (the page renderer, the web rasterizer, the
// loader) is recorded by name, in order.
globalThis.__saverTest = {
  impl: new Proxy(platform, {
    get(target, name) {
      if (name in target) return target[name];
      if (typeof name !== 'string') return undefined;
      return (...args) => { requests.push(name); };
    },
  }),
};
globalThis.window.location ??= { search: '' };
globalThis.window.__TAURI__ = { os: { type: () => 'android' }, core: { invoke } };
const context2d = new Proxy({}, { get: (t, name) => (name in t ? t[name] : () => {}), set: (t, name, v) => { t[name] = v; return true; } });
globalThis.document.createElement = () => ({ width: 0, height: 0, getContext: () => context2d, toDataURL: () => 'data:image/jpeg;base64,' });

const { state } = await import('../core/state.js');
const selection = await import('./native-ocg-selection.js');
const thumbnails = await import('../ui/panels/left-panel.js');

// A one-page PDF.js-like document with two indirect layers. PDF.js page
// renders (the WebView thumbnail) are recorded with the layer view they used.
function layeredDoc(filePath) {
  const config = new Map([
    ['12R', { visible: true, name: 'E-POWER' }],
    ['14R', { visible: true, name: 'E-TRAY' }],
  ]);
  config.setVisibility = () => {};
  const page = {
    rotate: 0,
    getViewport: ({ scale = 1 } = {}) => ({ width: 3024 * scale, height: 2160 * scale }),
    render: () => { requests.push('pdfjs.render'); return { promise: Promise.resolve() }; },
  };
  const pdfDoc = { numPages: 1, getPage: async () => page, getOptionalContentConfig: async () => config };
  return { id: 'tablet-doc', filePath, pdfDoc, annotations: [], pageRotations: {}, currentPage: 1, viewMode: 'single' };
}

const settle = () => new Promise((resolve) => realSetTimeout(resolve, 60));

test('on a tablet a layer change, a reset and a thumbnail refresh make no new native call', async () => {
  state.documents = [layeredDoc('content://drawings/a.pdf')];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  await selection.initializeNativeOcgSelection(doc);
  await thumbnails.generateThumbnails();
  await settle();
  ipc.length = 0;
  requests.length = 0;

  await selection.setNativeOcgVisibility(doc, '12R', false);
  await settle();
  await selection.resetNativeOcgSelection(doc);
  await settle();
  thumbnails.invalidateDocumentThumbnails(doc);
  await settle();

  assert.deepEqual(ipc.filter((cmd) => cmd === 'note_render_generation'), []);
  // No native call at all: no render_pdf_page*, no other new command.
  assert.deepEqual(ipc, []);
  // The WebView renderers are asked for the same pictures, in the same
  // order, as before the worker pool learned about layer views: the hide
  // (after its support check) and the reset each clear the page caches and
  // render the page, and each refresh asks the PDFium web worker for the
  // thumbnail (it cannot draw a layer choice) and draws it through PDF.js.
  assert.deepEqual(requests, [
    'pdfLibCatalog',
    'clearBitmapJSCacheForFile', 'clearLowResCache', 'renderPage', 'webRasterizerFor', 'pdfjs.render',
    'clearBitmapJSCacheForFile', 'clearLowResCache', 'renderPage', 'webRasterizerFor', 'pdfjs.render',
    'webRasterizerFor', 'pdfjs.render',
  ]);
});
