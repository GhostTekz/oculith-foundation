// Run by refused-ranges.test.mjs in a process of its own (PDF.js leaves a
// refused request's error unhandled once more when a document closes; the
// app only records such errors, main.js). PDF.js over a source whose
// longest request is 4 MiB, wired as loader.js wires it: a 6 MiB picture
// drawn by sheets 1 and 3, an attached file of 6 MiB. Prints one line of
// JSON with how long each read took and how it ended.
import { register } from 'node:module';
import { createRequire } from 'node:module';

const loose = [];
process.on('unhandledRejection', (r) => loose.push(String(r?.message || r)));
register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
// PDF.js paces a render by frames.
globalThis.window.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
globalThis.window.cancelAnimationFrame ??= (id) => clearTimeout(id);
console.error = () => {};
console.warn = () => {};
const B = await import('./range-big-object.testhulp.mjs');
const { createRangeTransport } = await import('./file-range.js');
const { rememberRangeSource, guardAfterRefusal, isRefusal } = await import('./refused-ranges.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
let napi = null;
try { napi = createRequire(import.meta.url)('@napi-rs/canvas'); } catch { /* no canvas: no render step */ }

const MiB = 1024 * 1024;
const within = (promise, ms) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('still waiting')), ms))]);
const told = [];
async function open(bytes) {
  const source = B.cappedSource(bytes, { largest: MiB });
  source.largestRead = MiB;
  source.largestRequest = 4 * MiB;
  source.path = 'content://set';
  const said = new Set();
  const task = pdfjs.getDocument({
    range: createRangeTransport(pdfjs, source, null, { onTooLong: (e) => {
      guardAfterRefusal(source).catch(() => {});
      if (!said.has(source.path)) { said.add(source.path); told.push({ bytes: e.bytes, most: e.most }); }
    } }),
    rangeChunkSize: 64 * 1024, disableAutoFetch: true, disableStream: true, isEvalSupported: false, verbosity: 0,
  });
  const doc = rememberRangeSource(await task.promise, source);
  return { task, doc, source };
}
// How a read ended, and in how many ms.
async function timed(fn) {
  const t = Date.now();
  const how = await within(Promise.resolve().then(fn), 15000)
    .then((v) => (typeof v === 'string' ? v : 'answered'), (e) => (isRefusal(e) ? 'refused' : /still waiting/u.test(e.message) ? 'waiting' : `error: ${e.message}`));
  return { how, ms: Date.now() - t };
}
const text = (doc, n) => async () => (await (await doc.getPage(n)).getTextContent()).items.map((i) => i.str).join('');
const streamed = (doc, n) => async () => {
  const reader = (await doc.getPage(n)).streamTextContent().getReader();
  for (;;) { const { done } = await reader.read(); if (done) return 'answered'; }
};
const rendered = (doc, n) => async () => {
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale: 0.2 });
  const canvas = napi.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport, annotationMode: 0 }).promise;
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let ink = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 128) ink++;
  return `drawn ${ink}`;
};

const out = { told, loose };
{
  const { bytes } = B.bigObjectSet({ bigBytes: 6 * MiB, where: 'page', drawnBy: [1, 3] });
  const { task, doc, source } = await open(bytes);
  out.wrappedBefore = (await doc.getPage(2)).getTextContent.name === 'guarded';
  out.firstFind = await timed(text(doc, 1));
  await new Promise((r) => setTimeout(r, 200)); // the guard is in place (guardAfterRefusal)
  out.secondFind = await timed(text(doc, 1));
  out.thirdFind = await timed(text(doc, 1));
  out.streamed = await timed(streamed(doc, 1));
  out.sharedSheet = await timed(text(doc, 3));
  out.otherSheet = await timed(text(doc, 2));
  out.otherSheetText = await within(text(doc, 2)(), 15000).catch((e) => e.message);
  out.wrappedAfter = (await doc.getPage(2)).getTextContent.name === 'guarded';
  out.render = napi ? await timed(rendered(doc, 2)) : { how: 'no canvas' };
  out.renderRefused = napi ? await timed(rendered(doc, 1)) : { how: 'no canvas' };
  out.refusedRanges = source.refusedRanges;
  out.largestRead = source.largestReadDone;
  await within(task.destroy(), 10000).catch(() => {});
}
{
  const { bytes } = B.bigObjectSet({ bigBytes: 6 * MiB, where: 'attachment' });
  const { task, doc } = await open(bytes);
  const file = () => doc.getAttachmentContent('scan-E-201.tif').then(() => 'answered');
  out.firstFile = await timed(file);
  await new Promise((r) => setTimeout(r, 200));
  out.secondFile = await timed(file);
  out.thirdFile = await timed(file);
  await within(task.destroy(), 10000).catch(() => {});
}
await new Promise((r) => setTimeout(r, 300));
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
