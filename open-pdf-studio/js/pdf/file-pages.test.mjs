// Pages of the opened file (file-pages.js, range-document.js readRangePages):
// a small PDF of chosen pages, read by range. Each page reads back with the
// same content, resources, boxes, rotation and user unit as in the whole
// file (inherited values written on the page), without its markups or the
// other pages, and without reading the rest of the file. Generated PDFs only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import { PagesTooLarge, readRangePages } from './range-document.js';
import { openedFile } from './file-pages.js';
import { geometryDrawing, memorySource } from './file-pages.testhulp.mjs';

const N = (name) => PDFName.of(name);
const GEOMETRY = ['MediaBox', 'CropBox', 'Rotate', 'UserUnit'];

function contents(pdf, page) {
  const raw = page.node.get(N('Contents'));
  const value = raw instanceof PDFRef ? pdf.context.lookup(raw) : raw;
  const streams = value instanceof PDFRawStream ? [value] : value.asArray().map((ref) => pdf.context.lookup(ref));
  return streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode()));
}

// A value with its references followed: what a reader of the page sees.
function resolved(pdf, value, depth = 0) {
  if (depth > 32 || value === undefined) return value === undefined ? undefined : '…';
  if (value instanceof PDFRef) return resolved(pdf, pdf.context.lookup(value), depth + 1);
  if (value instanceof PDFRawStream) {
    return { dict: resolved(pdf, value.dict, depth + 1), data: Buffer.from(value.contents).toString('hex') };
  }
  if (value?.entries && value.asArray === undefined) {
    return Object.fromEntries(value.entries().map(([k, v]) => [k.asString(), resolved(pdf, v, depth + 1)]));
  }
  if (value?.asArray) return value.asArray().map((v) => resolved(pdf, v, depth + 1));
  return String(value);
}

for (const objectStreams of [true, false]) {
  test(`one page reads back as in the whole file (${objectStreams ? 'object streams' : 'classic table'})`, async () => {
    const bytes = await geometryDrawing({ objectStreams, pages: 6 });
    const whole = await PDFDocument.load(bytes);
    for (let p = 0; p < 6; p++) {
      const made = await readRangePages(memorySource(bytes), [p]);
      const one = await PDFDocument.load(made.bytes);
      assert.equal(one.getPageCount(), 1);
      const [page] = one.getPages();
      const original = whole.getPages()[p];
      assert.deepEqual(contents(one, page), contents(whole, original), `page ${p + 1} content`);
      for (const key of GEOMETRY) {
        assert.deepEqual(resolved(one, page.node.get(N(key))), resolved(whole, original.node.getInheritableAttribute(N(key))), `page ${p + 1} ${key}`);
      }
      assert.deepEqual(resolved(one, page.node.get(N('Resources'))), resolved(whole, original.node.getInheritableAttribute(N('Resources'))));
      assert.equal(page.node.get(N('Annots')), undefined, 'markups are not geometry');
    }
  });
}

test('the turned, cropped page keeps its form XObject and the inherited page its tree values', async () => {
  const bytes = await geometryDrawing({ pages: 3 });
  const turned = await PDFDocument.load((await readRangePages(memorySource(bytes), [1])).bytes);
  const page = turned.getPages()[0];
  assert.equal(page.getRotation().angle, 90);
  assert.deepEqual(page.getCropBox(), { x: 50, y: 60, width: 450, height: 340 });
  const form = page.node.Resources().lookup(N('XObject')).lookup(N('F1'));
  assert.equal(String(form.dict.get(N('Subtype'))), '/Form');
  const inherited = await PDFDocument.load((await readRangePages(memorySource(bytes), [2])).bytes);
  const page3 = inherited.getPages()[0];
  assert.equal(page3.getRotation().angle, 270);
  assert.deepEqual(page3.getMediaBox(), { x: 0, y: 0, width: 700, height: 520 });
  // A boolean of an inline graphics state survives, copied as stored.
  const gs = page3.node.Resources().lookup(N('ExtGState')).lookup(N('GI'));
  assert.equal(String(gs.get(N('AIS'))), 'false');
});

test('several pages come in the order asked, and the rest of the file is not read', async () => {
  const bytes = await geometryDrawing({ pages: 30 });
  const source = memorySource(bytes);
  const made = await readRangePages(source, [7, 2]);
  const pdf = await PDFDocument.load(made.bytes);
  const whole = await PDFDocument.load(bytes);
  assert.deepEqual(pdf.getPages().map((p) => contents(pdf, p)), [7, 2].map((p) => contents(whole, whole.getPages()[p])));
  assert.ok(source.bytesRead < bytes.length, `read ${source.bytesRead} of ${bytes.length}`);
});

test('a page past the limit is refused with its size, an unknown page with a range error', async () => {
  const bytes = await geometryDrawing({ pages: 3 });
  await assert.rejects(readRangePages(memorySource(bytes), [1], { maxBytes: 200 }), (e) => e instanceof PagesTooLarge && e.size > 200);
  await assert.rejects(readRangePages(memorySource(bytes), [3]), RangeError);
});

test('an encrypted file is not followed', async () => {
  const bytes = await geometryDrawing({ objectStreams: false, pages: 2 });
  const text = Buffer.from(bytes).toString('latin1').replace(/trailer\s*<</, 'trailer\n<< /Encrypt 1 0 R ');
  assert.equal(await readRangePages(memorySource(new Uint8Array(Buffer.from(text, 'latin1'))), [0]), null);
});

test('openedFile: one handle per version of the file, with a stable fingerprint', async () => {
  const bytes = await geometryDrawing({ pages: 4 });
  const source = memorySource(bytes);
  const doc = { filePath: '/drawings/set.pdf', _rangeSource: source };
  const file = await openedFile(doc);
  assert.equal(file, await openedFile(doc));
  assert.equal(file.length, bytes.length);
  const fingerprint = await file.fingerprint();
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(await file.fingerprint(), fingerprint);
  const changed = await geometryDrawing({ pages: 5 });
  const other = await openedFile({ filePath: '/drawings/set.pdf', _rangeSource: memorySource(changed) });
  assert.notEqual(await other.fingerprint(), fingerprint);
  const one = await PDFDocument.load((await file.pagesPdf([3])).bytes);
  assert.equal(one.getPageCount(), 1);
  assert.equal(await openedFile({ filePath: null }), null);
});
