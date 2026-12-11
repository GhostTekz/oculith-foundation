// Run by range-big-object.test.mjs in a process of its own: PDF.js over a
// source whose longest request is 4 MiB, a sheet drawing a 6 MiB picture.
// Prints one line of JSON: how the sheet's text ended, what was said, the
// longest read, the next sheet's text, and the errors PDF.js left unhandled.
import { register } from 'node:module';

const loose = [];
process.on('unhandledRejection', (r) => loose.push(String(r?.message || r)));
register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
console.error = () => {};
const B = await import('./range-big-object.testhulp.mjs');
const { createRangeTransport } = await import('./file-range.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const MiB = 1024 * 1024;
const within = (promise, ms) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('still waiting')), ms))]);
const { bytes } = B.bigObjectSet({ bigBytes: 6 * MiB, where: 'page' });
const source = B.cappedSource(bytes, { largest: MiB });
source.largestRead = MiB;
source.largestRequest = 4 * MiB;
const told = [];
const task = pdfjs.getDocument({
  range: createRangeTransport(pdfjs, source, null, { onTooLong: (e) => told.push({ bytes: e.bytes, most: e.most }) }),
  rangeChunkSize: 64 * 1024, disableAutoFetch: true, disableStream: true, isEvalSupported: false, verbosity: 0,
});
const doc = await task.promise;
const firstAsk = await within((await doc.getPage(1)).getTextContent(), 20000)
  .then(() => 'answered', (e) => (/still waiting/u.test(e.message) ? 'waiting' : e.message.includes('range-refused-on-this-device') ? 'rejected' : `error: ${e.message}`));
const otherSheet = await within((await doc.getPage(2)).getTextContent(), 20000)
  .then((t) => t.items.map((i) => i.str).join(''), (e) => `error: ${e.message}`);
await within(task.destroy(), 10000).catch(() => {});
await new Promise((r) => setTimeout(r, 300));
process.stdout.write(`${JSON.stringify({ firstAsk, told, largestRead: source.largestReadDone, otherSheet, loose })}\n`);
process.exit(0);
