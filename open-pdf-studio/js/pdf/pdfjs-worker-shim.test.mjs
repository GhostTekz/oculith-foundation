// PDF.js's worker starts through pdfjs-worker-shim.js, which hides
// OffscreenCanvas and ImageDecoder on WebKitGTK: moving the GPU-backed
// ImageBitmaps PDF.js builds there into the window crashed the web process.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { HIDDEN_WORKER_APIS, hideWorkerCanvasApis, isWebKitGtkAgent, pdfjsWorkerUrlFrom, standardAdditionsUrlFrom } from './pdfjs-worker-shim.js';
import { shimmedWorkerSrc } from './pdfjs-worker-src.js';
import { isWebKitGtk } from './page-canvas-context.js';

const bron = (pad) => readFileSync(new URL(pad, import.meta.url), 'utf8');

const UA = [
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  'Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  '',
];

test('the shim detects WebKitGTK exactly like the page canvases do', () => {
  for (const ua of UA) assert.equal(isWebKitGtkAgent(ua), isWebKitGtk(ua), ua);
  assert.equal(isWebKitGtkAgent(UA[0]), true);
  assert.equal(isWebKitGtkAgent(UA[2]), false);
});

test('OffscreenCanvas and ImageDecoder are hidden from the worker scope', () => {
  class OffscreenCanvas {}
  class ImageDecoder {}
  const scope = { OffscreenCanvas, ImageDecoder, fetch() {} };
  assert.deepEqual(hideWorkerCanvasApis(scope), ['OffscreenCanvas', 'ImageDecoder']);
  for (const name of HIDDEN_WORKER_APIS) assert.equal(typeof scope[name], 'undefined', name);
  assert.equal(typeof scope.fetch, 'function');
  // Nothing to hide: nothing reported.
  assert.deepEqual(hideWorkerCanvasApis({}), []);
});

test('a global that is a getter on the prototype is hidden too', () => {
  const proto = { get OffscreenCanvas() { return class {}; } };
  const scope = Object.create(proto);
  assert.deepEqual(hideWorkerCanvasApis(scope), ['OffscreenCanvas']);
  assert.equal(typeof scope.OffscreenCanvas, 'undefined');
});

test('the worker URL travels in the shim URL and must stay on its origin', () => {
  const src = shimmedWorkerSrc('/assets/pdfjs-worker-shim-1a2b.js', '/assets/pdf.worker-3c4d.mjs', 'tauri://localhost/index.html');
  assert.equal(src, 'tauri://localhost/assets/pdfjs-worker-shim-1a2b.js?worker=tauri%3A%2F%2Flocalhost%2Fassets%2Fpdf.worker-3c4d.mjs');
  assert.equal(pdfjsWorkerUrlFrom(src), 'tauri://localhost/assets/pdf.worker-3c4d.mjs');

  const dev = shimmedWorkerSrc('http://localhost:3041/js/pdf/pdfjs-worker-shim.js', '/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', 'http://localhost:3041/');
  assert.equal(pdfjsWorkerUrlFrom(dev), 'http://localhost:3041/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');

  assert.equal(pdfjsWorkerUrlFrom('tauri://localhost/assets/shim.js'), null);
  assert.equal(pdfjsWorkerUrlFrom('tauri://localhost/assets/shim.js?worker=https%3A%2F%2Fexample.com%2Fw.mjs'), null);
  assert.equal(pdfjsWorkerUrlFrom('http://localhost:3041/shim.js?worker=http%3A%2F%2Flocalhost%3A9999%2Fw.mjs'), null);
  assert.equal(pdfjsWorkerUrlFrom('not a url'), null);
});

test('the standard functions an older web view lacks travel in the shim URL too', () => {
  const src = shimmedWorkerSrc('/assets/pdfjs-worker-shim-1a2b.js', '/assets/pdf.worker-3c4d.mjs', 'tauri://localhost/index.html',
    '/assets/standard-additions-5e6f.js');
  assert.equal(src, 'tauri://localhost/assets/pdfjs-worker-shim-1a2b.js?worker=tauri%3A%2F%2Flocalhost%2Fassets%2Fpdf.worker-3c4d.mjs'
    + '&additions=tauri%3A%2F%2Flocalhost%2Fassets%2Fstandard-additions-5e6f.js');
  assert.equal(pdfjsWorkerUrlFrom(src), 'tauri://localhost/assets/pdf.worker-3c4d.mjs', 'the worker URL is read as before');
  assert.equal(standardAdditionsUrlFrom(src), 'tauri://localhost/assets/standard-additions-5e6f.js');

  const android = shimmedWorkerSrc('/assets/pdfjs-worker-shim-1a2b.js', '/assets/pdf.worker-3c4d.js', 'http://tauri.localhost/index.html',
    'http://tauri.localhost/assets/standard-additions-5e6f.js');
  assert.equal(standardAdditionsUrlFrom(android), 'http://tauri.localhost/assets/standard-additions-5e6f.js');

  // Without the parameter, or with one off this origin, nothing is loaded.
  assert.equal(standardAdditionsUrlFrom('tauri://localhost/assets/shim.js?worker=tauri%3A%2F%2Flocalhost%2Fw.mjs'), null);
  assert.equal(standardAdditionsUrlFrom('tauri://localhost/assets/shim.js?additions=https%3A%2F%2Fexample.com%2Fa.js'), null);
  assert.equal(standardAdditionsUrlFrom('http://localhost:3041/shim.js?additions=data%3Atext%2Fjavascript%2C1'), null);
  assert.equal(standardAdditionsUrlFrom('not a url'), null);
});

test('PDF.js\'s worker loads the standard functions before PDF.js', () => {
  const shim = bron('./pdfjs-worker-shim.js');
  const additions = shim.indexOf('if (additions) await import(additions);');
  const worker = shim.indexOf('await import(worker);');
  assert.ok(additions > 0 && worker > additions, 'the additions are imported, and before the worker');
  assert.match(bron('./pdfjs-worker-src.js'), /new URL\('\.\.\/core\/standard-additions\.js', import\.meta\.url\)/);
  // PDF.js's worker still calls both, and its own build still defines neither:
  // when that changes, the reason for loading them here has changed with it.
  const pdfWorker = bron('../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
  assert.match(pdfWorker, /Promise\.withResolvers\(\)/);
  assert.match(pdfWorker, /\.transferToFixedLength\(/);
  assert.doesNotMatch(pdfWorker, /core-js\/modules\/es\.promise\.with-resolvers/);
  assert.doesNotMatch(pdfWorker, /core-js\/modules\/es\.array-buffer\.transfer/);
});

test('the page and every worker of the app load the standard functions first', () => {
  const firstImport = (pad) => bron(pad).match(/^import\s[^;]*;/m)?.[0];
  assert.equal(firstImport('../boot.js'), "import './core/standard-additions.js';");
  assert.equal(firstImport('./pdf-lib-worker.js'), "import '../core/standard-additions.js';");
  assert.equal(firstImport('./pdfium-web/pdfium-web-worker.js'), "import '../../core/standard-additions.js';");
  assert.equal(firstImport('../tools/dynamic-fill/fill-worker.js'), "import '../../core/standard-additions.js';");
  assert.equal(firstImport('../tools/visual-search/visual-search-worker.js'), "import '../../core/standard-additions.js';");
});

test('every worker the app starts is one of those', async () => {
  // A new worker file has to load the standard functions as well.
  const { readdir, readFile } = await import('node:fs/promises');
  const root = new URL('../', import.meta.url);
  const started = new Set();
  const walk = async (dir) => {
    for (const entry of await readdir(new URL(dir, root), { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(`${dir}${entry.name}/`);
      else if (/\.(js|jsx|ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const text = await readFile(new URL(`${dir}${entry.name}`, root), 'utf8');
        for (const m of text.matchAll(/new (?:Shared)?Worker\(\s*new URL\('([^']+)'/g)) started.add(new URL(m[1], new URL(`${dir}${entry.name}`, root)).href.slice(root.href.length));
        assert.doesNotMatch(text, /new (?:Shared)?Worker\((?!\s*new URL\(')/, `${dir}${entry.name} starts a worker another way`);
      }
    }
  };
  await walk('');
  assert.deepEqual([...started].sort(), [
    'pdf/pdf-lib-worker.js',
    'pdf/pdfium-web/pdfium-web-worker.js',
    'tools/dynamic-fill/fill-worker.js',
    'tools/visual-search/visual-search-worker.js',
  ]);
});

test('PDF.js decides on OffscreenCanvas in its worker from the global, after load', () => {
  // The shim hides the globals before it imports the worker; this only works
  // while PDF.js tests the global lazily (FeatureTest getters).
  const worker = bron('../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
  assert.match(worker, /static get isOffscreenCanvasSupported\(\) \{\s*return shadow\(this, "isOffscreenCanvasSupported", typeof OffscreenCanvas !== "undefined"\);/);
  assert.match(worker, /static get isImageDecoderSupported\(\) \{\s*return shadow\(this, "isImageDecoderSupported", typeof ImageDecoder !== "undefined"\);/);
});

test('every PDF.js worker of the app starts through the shim', () => {
  const shim = bron('./pdfjs-worker-shim.js');
  assert.doesNotMatch(shim, /^\s*import\s/m, 'the shim is served unbundled and imports nothing statically');
  assert.match(bron('./loader.js'), /GlobalWorkerOptions\.workerSrc = pdfjsWorkerSrc\(\);/);
  assert.match(bron('../solid/components/PrintQueueWindow.jsx'), /GlobalWorkerOptions\.workerSrc = pdfjsWorkerSrc\(\);/);
  assert.match(bron('./pdfjs-worker-src.js'), /new URL\('\.\/pdfjs-worker-shim\.js', import\.meta\.url\)/);
});

test('a build keeps the shim a file (a data: URL has no query for the worker URL)', async () => {
  const { default: config } = await import('../../vite.config.js');
  const limit = config.build.assetsInlineLimit;
  assert.equal(typeof limit, 'function');
  assert.equal(limit('/app/js/pdf/pdfjs-worker-shim.js', Buffer.from('x')), false);
  // The same for the standard functions the worker imports by URL.
  assert.equal(limit('/app/js/core/standard-additions.js', Buffer.from('x')), false);
  assert.equal(limit('/app/assets/icon.svg', Buffer.from('x')), undefined);
});
