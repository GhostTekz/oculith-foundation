// readRangeDocument (range-document.js): the small file of what the
// open-time pdf-lib reads need, read by range. What those reads give from it
// is what they give from the whole file: the catalog fields, each page's
// markup data, the document's own catalog entries. The page content and
// resources are not read. Generated PDFs only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { readRangeDocument, pageImageBytes } from './range-document.js';
import { readCatalogFields } from './pdf-lib-catalog.js';
import { extractAnnotationColors } from './loader/color-extraction.js';
import { ownCatalogBytes } from './own-catalog.js';
import { toCloneable } from './pdf-lib-clone.js';
import { saveToolSequencesToCatalog } from './saver/tool-sequences-catalog.js';
import { saveMarkupTextColumn } from './markup-text-column.js';
import { saveMarkupChoiceColumn } from './markup-choice-column.js';

console.log = () => {};

// A noisy content stream and image per sheet: most of the file, as on a drawing set.
function noise(n, seed) {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}

async function drawingSet({ objectStreams = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const ctx = pdf.context;
  for (let p = 1; p <= 3; p++) {
    const page = pdf.addPage([800, 600]);
    page.drawText(`Sheet ${p}`, { x: 40, y: 560, size: 18, font });
    const image = ctx.register(ctx.stream(noise(120_000, p), {
      Type: 'XObject', Subtype: 'Image', Width: 200, Height: 200, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    const resources = page.node.Resources();
    resources.set(PDFName.of('XObject'), ctx.obj({ Im1: image }));
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(noise(300_000, 10 + p))));
    if (p !== 2) continue;
    // Sheet 2: a box with styling and a field of the editor, a text box with
    // its appearance, a stamp with a picture in its appearance.
    const square = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 300, 200], C: [1, 0, 0], IC: [0, 0, 1], CA: 0.5,
      NM: PDFString.of('box-1'), T: PDFString.of('Reviewer'), Contents: PDFHexString.fromText('Größe ✓'),
      BS: { W: 3, S: 'D', D: [4, 2] }, OPS_MarkupText: PDFHexString.fromText('row A'),
    }));
    const apFont = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
    const textAp = ctx.register(ctx.stream('BT /F1 12 Tf 2 2 Td (Note) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 30], Resources: { Font: { F1: apFont } },
    }));
    const freeText = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'FreeText', Rect: [400, 400, 520, 430], DA: PDFString.of('/Helv 12 Tf 0 0 1 rg'),
      Contents: PDFString.of('Note'), NM: PDFString.of('text-1'), AP: { N: textAp },
    }));
    const stampImage = ctx.register(ctx.stream(noise(4_000, 99), {
      Type: 'XObject', Subtype: 'Image', Width: 40, Height: 100, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    const stampAp = ctx.register(ctx.stream('q 40 0 0 100 0 0 cm /I0 Do Q', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 100], Resources: { XObject: { I0: stampImage } },
    }));
    const stamp = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Stamp', Rect: [600, 100, 640, 200], NM: PDFString.of('stamp-1'), AP: { N: stampAp },
    }));
    page.node.set(PDFName.of('Annots'), ctx.obj([square, freeText, stamp]));
  }
  // The editor's own catalog entries.
  saveToolSequencesToCatalog(pdf, { 'D-': 7 });
  saveMarkupTextColumn(pdf, 'Room');
  saveMarkupChoiceColumn(pdf, { name: 'Status', options: ['Open', 'Done'] });
  pdf.catalog.set(PDFName.of('OPS_StreamV1'), ctx.register(ctx.flateStream('{"rows":[1,2,3]}')));
  return new Uint8Array(await pdf.save({ useObjectStreams: objectStreams }));
}

function rangeSource(bytes) {
  const source = { length: bytes.length, read: async (a, b) => bytes.slice(a, Math.min(bytes.length, b)) };
  return source;
}

// What the worker sends back for a document (pdf-lib-worker.js).
async function reads(bytes) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const catalog = toCloneable(readCatalogFields(pdf), 'catalog');
  const pages = [];
  for (let p = 1; p <= pdf.getPageCount(); p++) {
    const map = await extractAnnotationColors(p, pdf, { storeSnippet: () => {}, deferRichText: true });
    pages.push(JSON.stringify(toCloneable(map, `page ${p}`), (k, v) => (v instanceof Map ? [...v] : v)));
  }
  const own = await ownCatalogBytes(pdf);
  return { catalog: JSON.stringify(catalog, (k, v) => (v instanceof Map ? [...v] : v)), pages, ownKeys: own?.keys?.sort() || null };
}

for (const objectStreams of [false, true]) {
  test(`the small file reads as the whole one (${objectStreams ? 'cross-reference stream' : 'classic table'})`, async () => {
    const bytes = await drawingSet({ objectStreams });
    const small = await readRangeDocument(rangeSource(bytes));
    assert.ok(small, 'the file is followed');
    // The sheets' content and images are not read.
    assert.ok(small.bytesRead < bytes.length * 0.2, `read ${small.bytesRead} of ${bytes.length}`);
    assert.ok(small.bytes.length < bytes.length * 0.1, `${small.bytes.length} of ${bytes.length}`);
    const whole = await reads(bytes);
    const part = await reads(small.bytes);
    assert.equal(part.catalog, whole.catalog);
    assert.deepEqual(part.pages, whole.pages);
    assert.deepEqual(part.ownKeys, whole.ownKeys);
    assert.match(whole.catalog, /Room/);
    assert.match(whole.pages[1], /box-1.*dashed/);
    // Same objects under the same numbers: an annotation keeps its id.
    const a = await PDFDocument.load(bytes);
    const b = await PDFDocument.load(small.bytes);
    assert.deepEqual(b.getPage(1).node.Annots().asArray().map(String), a.getPage(1).node.Annots().asArray().map(String));
  });
}

test('an incremental update is read as its newest version', async () => {
  const bytes = await drawingSet();
  const pdf = await PDFDocument.load(bytes);
  const ref = pdf.getPage(1).node.Annots().get(0);
  const prevAt = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(new TextDecoder('latin1').decode(bytes.subarray(-64)))[1];
  const enc = new TextEncoder();
  const objAt = bytes.length + 1;
  const body = `\n${ref.objectNumber} ${ref.generationNumber} obj\n<< /Type /Annot /Subtype /Square /Rect [10 10 50 50] /C [0 1 0] /NM (box-1) /T (Second) >>\nendobj\n`;
  const xrefAt = bytes.length + enc.encode(body).length;
  const root = pdf.context.trailerInfo.Root;
  const tail = `xref\n${ref.objectNumber} 1\n${String(objAt).padStart(10, '0')} ${String(ref.generationNumber).padStart(5, '0')} n\r\n`
    + `trailer\n<< /Size ${pdf.context.largestObjectNumber + 1} /Root ${root.objectNumber} 0 R /Prev ${prevAt} /ID [(a\\)b) <00ff>] >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  const updated = new Uint8Array([...bytes, ...enc.encode(body + tail)]);
  const small = await readRangeDocument(rangeSource(updated));
  assert.ok(small);
  const whole = await reads(updated);
  const part = await reads(small.bytes);
  assert.deepEqual(part.pages, whole.pages);
  assert.match(part.pages[1], /10,10,50,50/);
});

test('a file it does not follow is left to the whole read', async () => {
  const bytes = await drawingSet();
  const text = new TextDecoder('latin1').decode(bytes);
  // Optional content: the layer reader walks the pages' resources.
  const withLayers = await PDFDocument.load(bytes);
  const ocg = withLayers.context.register(withLayers.context.obj({ Type: 'OCG', Name: PDFString.of('A') }));
  withLayers.catalog.set(PDFName.of('OCProperties'), withLayers.context.obj({ OCGs: [ocg], D: { ON: [ocg] } }));
  assert.equal(await readRangeDocument(rangeSource(new Uint8Array(await withLayers.save({ useObjectStreams: false })))), null);
  // Encrypted.
  const at = text.lastIndexOf('trailer');
  const open = text.indexOf('<<', at) + 2;
  const latin = (t) => Uint8Array.from(t, (c) => c.charCodeAt(0));
  assert.equal(await readRangeDocument(rangeSource(latin(`${text.slice(0, open)} /Encrypt 1 0 R${text.slice(open)}`))), null);
  // No cross-reference to follow.
  assert.equal(await readRangeDocument(rangeSource(bytes.slice(0, bytes.length - 200))), null);
  // A stream it reads (an own catalog entry) whose /Length does not hold.
  const own = /\/OPS_StreamV1 (\d+) 0 R/.exec(text)[1];
  const objAt = text.indexOf(`\n${own} 0 obj`);
  const lenAt = text.indexOf('/Length ', objAt) + 8;
  const lenEnd = text.indexOf('\n', lenAt);
  const broken = text.slice(0, lenAt) + String(Number(text.slice(lenAt, lenEnd)) + 7) + text.slice(lenEnd);
  assert.notEqual(broken, text);
  assert.equal(await readRangeDocument(rangeSource(latin(broken))), null);
});

for (const objectStreams of [false, true]) {
  test(`a page's stored image bytes, read by range (${objectStreams ? 'cross-reference stream' : 'classic table'})`, async () => {
    const bytes = await drawingSet({ objectStreams });
    const source = rangeSource(bytes);
    // Each sheet names one 120,000-byte picture; the stamp's picture is in its appearance, not the sheet's resources.
    assert.deepEqual(await Promise.all([0, 1, 2].map((p) => pageImageBytes(source, p))), [120_000, 120_000, 120_000]);
    assert.equal(await pageImageBytes(source, 3), null, 'no fourth page');
  });
}

test('image bytes: resources inherited from the page tree count, forms and other kinds do not', async () => {
  const pdf = await PDFDocument.create();
  const ctx = pdf.context;
  const big = ctx.register(ctx.stream(noise(50_000, 3), { Type: 'XObject', Subtype: 'Image', Width: 250, Height: 200, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  const form = ctx.register(ctx.stream('0 0 m 1 1 l S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
  const inherits = pdf.addPage([200, 200]);
  inherits.node.delete(PDFName.of('Resources'));
  const own = pdf.addPage([200, 200]);
  own.node.set(PDFName.of('Resources'), ctx.obj({ XObject: { F0: form } }));
  const none = pdf.addPage([200, 200]);
  none.node.set(PDFName.of('Resources'), ctx.obj({}));
  pdf.catalog.Pages().set(PDFName.of('Resources'), ctx.obj({ XObject: { Im0: big } }));
  const source = rangeSource(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  assert.deepEqual(await Promise.all([0, 1, 2].map((p) => pageImageBytes(source, p))), [50_000, 0, 0]);
});

test('image bytes: an encrypted file is not read', async () => {
  const bytes = await drawingSet();
  const text = new TextDecoder('latin1').decode(bytes);
  const at = text.lastIndexOf('trailer');
  const open = text.indexOf('<<', at) + 2;
  const encrypted = Uint8Array.from(`${text.slice(0, open)} /Encrypt 1 0 R${text.slice(open)}`, (c) => c.charCodeAt(0));
  assert.equal(await pageImageBytes(rangeSource(encrypted), 0), null);
});
