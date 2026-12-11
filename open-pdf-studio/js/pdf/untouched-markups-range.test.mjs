// A markup save by range (saver/range-save.js) keeps the untouched markups of
// other programs as the whole-file and incremental saves do
// (saver/untouched-markups.js). The same edits are saved by range twice: with
// the loader's record of those markups, and without it (what the saver did
// before it kept them). A page never read is left alone either way; on a read
// page only the untouched markups' objects differ between the two.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFString, PDFArray } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { convertAndPushAnnotations } = await import('./loader/convert-page.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
const N = (s) => PDFName.of(s);

let uuidCount = 0;
globalThis.crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++uuidCount).padStart(12, '0')}`;

/** A three-sheet set with another program's markups: a Square and a takeoff Line on sheet 1, a FreeText on sheet 3. */
async function vendorSet() {
  const lib = await PDFDocument.load(await H.drawingSet({ pages: 3, contentBytes: 120_000, imageBytes: 40_000 }));
  const ctx = lib.context;
  const [p1, , p3] = lib.getPages();
  const form = (text, bbox) => ctx.register(ctx.flateStream(Buffer.from(text, 'latin1'), { Type: 'XObject', Subtype: 'Form', BBox: bbox }));
  const square = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [800, 500, 900, 560], C: [0, 0, 1], F: 4, Border: [0, 0, 2],
    NM: PDFString.of('VENDOR-SQ-0001'), T: PDFString.of('Vendor'), M: PDFString.of('D:20260101120000Z'),
    AP: { N: form('q 0 0 1 RG 2 w 1 1 98 58 re S 1 1 m 99 59 l S Q', [0, 0, 100, 60]) }, XYZ_Vendor: { Rev: 3 },
  }));
  const line = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Line', Rect: [299, 298, 445, 302], L: [300, 300, 444, 300], C: [1, 0, 0], F: 4,
    NM: PDFString.of('persist-AB-0001'), T: PDFString.of('Estimator'), Contents: PDFString.of('8.0000 ft'),
    IT: N('LineDimension'), M: PDFString.of('D:20260101120000Z'), AP: { N: form('q 1 0 0 RG 1 w 1 2 m 145 2 l S Q', [0, 0, 146, 4]) },
    Measure: { Type: 'Measure', Subtype: 'RL', R: PDFString.of('1 in = 4 ft'),
      X: [{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1 / 18, D: 10000 }],
      D: [{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1, D: 10000 }],
      A: [{ Type: 'NumberFormat', U: PDFString.of('sq ft'), C: 1, D: 100 }] },
  }));
  p1.node.lookup(N('Annots'), PDFArray).push(square);
  p1.node.lookup(N('Annots'), PDFArray).push(line);
  const ft = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [500, 400, 700, 440], F: 4, DA: PDFString.of('0 g /Helv 12 Tf'),
    NM: PDFString.of('VENDOR-FT-0003'), T: PDFString.of('Vendor'), Contents: PDFString.of('RFI 443'),
    M: PDFString.of('D:20260101120000Z'), AP: { N: form('q 0 0.5 0 rg 0 0 200 40 re f Q', [0, 0, 200, 40]) },
  }));
  p3.node.set(N('Annots'), ctx.obj([ft]));
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

/** The markups of `pages` as the app reads them, with the loader's record of other programs' markups. */
async function read(bytes, pages) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = { id: 'read', annotations: [], pageRotations: {}, _annotationPagesReady: new Set(pages), textEdits: [] };
  try {
    const lib = await PDFDocument.load(bytes.slice());
    for (const n of pages) {
      const page = await pdf.getPage(n);
      await convertAndPushAnnotations(await page.getAnnotations(), n, page.getViewport({ scale: 1 }), new Map(),
        await extractAnnotationColors(n, lib), doc);
    }
  } finally {
    await task.destroy();
  }
  return doc;
}

async function saveByRange(bytes, annotations, extra) {
  const source = H.bytesSource(bytes, 'read-1');
  let result = null;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole, writeBinaryFileAtomic: whole, writeBinaryFile: whole,
    mobileDocumentAppend: async (_uri, _token, increment, check) => {
      result = { bytes: H.concatBytes(bytes, increment), increment, check };
      return { file: 'read-2.pdf', size: result.bytes.length, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc, _previous, generation) => {
      doc._rangeSource = H.bytesSource(result.bytes, generation.token);
      doc.pdfDoc = {};
    },
  } };
  state.documents = [{ id: `range-${Math.random()}`, filePath: 'content://provider/document/set.pdf', pdfDoc: {},
    currentPage: 1, annotations, pageRotations: {}, pageScales: {}, textEdits: [], _rangeSource: source, ...extra }];
  state.activeDocumentIndex = 0;
  uuidCount = 0;
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true }), true, 'the save by range wrote');
  return result;
}

/** Object numbers an increment defines. */
const written = (increment) => new Set([...Buffer.from(increment).toString('latin1').matchAll(/(?:^|[\r\n])(\d+) 0 obj/g)].map((m) => Number(m[1])));

/** Object numbers of a page's dictionary, its /Annots and every object its annotations reach. */
async function pageObjects(bytes, index) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = lib.context;
  const page = lib.getPages()[index];
  const out = new Set([page.ref.objectNumber]);
  const walk = (v) => {
    if (v?.objectNumber !== undefined) {
      if (out.has(v.objectNumber) || v.objectNumber === page.ref.objectNumber) return;
      out.add(v.objectNumber);
      walk(ctx.lookup(v));
    } else if (v instanceof PDFArray) v.asArray().forEach(walk);
    else if (v?.entries) for (const [k, x] of v.entries()) { if (!['/P', '/Parent'].includes(String(k))) walk(x); }
    else if (v?.dict) walk(v.dict);
  };
  walk(page.node.get(N('Annots')));
  return out;
}

const tag = (entry) => JSON.stringify(entry);


test('save by range: a never-read sheet is left alone; on a read sheet only the untouched markups differ, kept instead of rewritten', async () => {
  const src = await vendorSet();
  const doc = await read(src, [1, 2]);
  assert.ok(doc._untouchedSources?.has('VENDOR-SQ-0001') && doc._untouchedSources.has('persist-AB-0001'));
  const box = createAnnotation({ author: 'Field engineer', page: 2, type: 'box', x: 300, y: 300, width: 40, height: 20,
    color: '#275ca1', strokeColor: '#275ca1', lineWidth: 1 });
  const models = [...doc.annotations, box];
  const keep = await saveByRange(src, structuredClone(models), { _annotationPagesReady: new Set([1, 2]), _untouchedSources: doc._untouchedSources });
  const before = await saveByRange(src, structuredClone(models), { _annotationPagesReady: new Set([1, 2]) });
  for (const r of [keep, before]) {
    assert.deepEqual(r.bytes.subarray(0, src.length), src, 'only appended');
    const q = H.tool('qpdf') ? H.qpdfCheck(r.bytes) : { status: 0 };
    assert.equal(q.status, 0, `qpdf --check ${q.stderr || ''}`);
  }
  const page1 = await pageObjects(src, 0);
  const page3 = await pageObjects(src, 2);
  const inKeep = written(keep.increment);
  const inBefore = written(before.increment);

  // Sheet 3 was never read: neither save writes any of its objects, so the
  // file's bytes for it are the source's, byte for byte, both ways.
  for (const n of page3) {
    assert.equal(inKeep.has(n), false, `sheet 3 object ${n} not written (kept)`);
    assert.equal(inBefore.has(n), false, `sheet 3 object ${n} not written (before)`);
  }
  // Sheet 1 was read, nothing on it changed: kept, none of its objects is
  // written; before, its /Annots and the two markups were written anew.
  for (const n of page1) assert.equal(inKeep.has(n), false, `sheet 1 object ${n} not written`);
  assert.ok([...page1].some((n) => inBefore.has(n)), 'before: sheet 1 was written');
  assert.ok(inKeep.size < inBefore.size, `fewer objects written: ${inKeep.size} < ${inBefore.size}`);
  assert.equal(keep.check.freed, 0, 'nothing replaced, nothing freed');
  assert.ok(before.check.freed >= 2, 'before: the two rewritten markups freed');

  // What a reader sees: sheets 2 and 3 and the catalog the same both ways;
  // sheet 1 as the source when kept, and before only its two vendor markups
  // differed (written from the model).
  const [S, K, B] = [await H.savedContent(src), await H.savedContent(keep.bytes), await H.savedContent(before.bytes)];
  assert.deepEqual(K.catalog, B.catalog);
  assert.deepEqual(K.pages[1], B.pages[1], 'sheet 2 (the new box) the same both ways');
  assert.deepEqual(K.pages[2], S.pages[2], 'sheet 3 as the source (kept)');
  assert.deepEqual(B.pages[2], S.pages[2], 'sheet 3 as the source (before)');
  assert.deepEqual(K.pages[0], S.pages[0], 'sheet 1 exactly as the source');
  const { Annots: sa, ...s0 } = S.pages[0];
  const { Annots: ba, ...b0 } = B.pages[0];
  assert.deepEqual(b0, s0, 'before: sheet 1 itself unchanged');
  const nm = (name) => `s:${Buffer.from(name, 'latin1').toString('base64')}`;
  const vendor = new Set([nm('VENDOR-SQ-0001'), nm('persist-AB-0001')]);
  const gone = sa.filter((e) => !ba.map(tag).includes(tag(e)));
  const came = ba.filter((e) => !sa.map(tag).includes(tag(e)));
  assert.deepEqual(gone.map((e) => e.NM).sort(), [...vendor].sort(), 'before: exactly the two vendor markups were replaced');
  assert.deepEqual(came.map((e) => e.NM).sort(), [...vendor].sort(), 'by their rewrites');
});

/** The moment of a save in its bytes (PDF dates, ISO times), zeroed: the same length, so offsets stay. */
const zonderTijd = (bytes) => Buffer.from(bytes).toString('latin1')
  .replace(/D:\d{14}Z/g, (m) => 'D:' + '0'.repeat(14) + 'Z')
  .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (m) => '0'.repeat(m.length));

test('save by range of a set with only the editor\'s own markups: the increment is what the saver wrote before', async () => {
  const blank = await H.drawingSet({ pages: 2, contentBytes: 60_000, imageBytes: 20_000 });
  const own = [
    createAnnotation({ author: 'Field engineer', page: 1, type: 'box', x: 80, y: 100, width: 120, height: 60, color: '#2563eb', strokeColor: '#2563eb' }),
    createAnnotation({ author: 'Field engineer', page: 1, type: 'measureDistance', startX: 100, startY: 300, endX: 700, endY: 300,
      strokeColor: '#ff0000', measureValue: 10, measureUnit: 'm', measureText: '10.00 m' }),
    createAnnotation({ author: 'Field engineer', page: 2, type: 'textbox', x: 300, y: 300, width: 200, height: 40, text: 'PDU-3',
      color: '#000000', strokeColor: '#000000', fontSize: 12, fontFamily: 'Helvetica' }),
  ];
  // The editor's own set: saved by the editor (whole file).
  let src;
  globalThis.__saverTest = { impl: { getCachedPdfBytes: () => blank, writeBinaryFileAtomic: (_p, d) => { src = new Uint8Array(d); return true; },
    writeBinaryFile: (_p, d) => { src = new Uint8Array(d); return true; } } };
  state.documents = [{ id: 'own', filePath: 'C:/range/own.pdf', pdfDoc: {}, currentPage: 1, annotations: own, pageRotations: {},
    pageScales: {}, textEdits: [], _annotationPagesReady: new Set([1, 2]) }];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);

  const doc = await read(src, [1, 2]);
  assert.equal(doc.annotations.length, 3);
  assert.equal(doc._untouchedSources?.size ?? 0, 0, 'the editor\'s own markups are not recorded');
  const box = createAnnotation({ author: 'Field engineer', page: 1, type: 'box', x: 400, y: 500, width: 40, height: 20,
    color: '#275ca1', strokeColor: '#275ca1', lineWidth: 1 });
  const models = [...doc.annotations, box];
  // With the loader's record (this change) and without it (the saver before it): the same edit.
  const now = await saveByRange(src, structuredClone(models), { _annotationPagesReady: new Set([1, 2]), _untouchedSources: doc._untouchedSources });
  const before = await saveByRange(src, structuredClone(models), { _annotationPagesReady: new Set([1, 2]) });
  assert.equal(now.increment.length, before.increment.length, 'the same number of bytes appended');
  assert.equal(zonderTijd(now.increment), zonderTijd(before.increment), 'the same bytes appended, apart from the moment of the save');
  assert.equal(now.check.freed, before.check.freed);
});
