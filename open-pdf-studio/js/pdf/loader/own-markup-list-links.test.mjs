// Hyperlinks in the own markup list (own-markup-list.js): a page of Links
// gives the list PDF.js getAnnotations() gives, without PDF.js's text under
// each link (`overlaidText`, which the editor does not use). A Link this
// reader does not reproduce makes the page fall back to PDF.js. Generated
// PDFs only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString, PDFHexString, PDFNull, PDFBool, StandardFonts } from 'pdf-lib';
import { ownMarkupList } from './own-markup-list.js';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

// The page receives the worker's answer as a structured clone: compare plain data.
const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Uint8ClampedArray ? [...x] : x)));

async function pdfjsList(bytes, pageNum) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    return await (await doc.getPage(pageNum)).getAnnotations();
  } finally {
    await task.destroy();
  }
}

async function linkSheet(links) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([800, 600]);
  const target = pdf.addPage([800, 600]);
  // Text under the links: PDF.js reads it into overlaidText.
  for (let i = 0; i < 12; i++) page.drawText(`SHEET ${i} SEE DETAIL`, { x: 20, y: 560 - i * 40, size: 14, font });
  const ctx = pdf.context;
  const refs = links(ctx, target.ref).map((dict, i) => ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [20, 555 - i * 40, 220, 575 - i * 40], ...dict,
  })));
  page.node.set(PDFName.of('Annots'), ctx.obj(refs));
  return new Uint8Array(await pdf.save());
}

test('a page of hyperlinks lists as PDF.js lists it, without the text under them', async () => {
  const bytes = await linkSheet((ctx, target) => [
    { A: { S: 'URI', URI: PDFString.of('https://example.com/a?b=1') }, Border: [0, 0, 0] },
    { A: { S: 'URI', URI: PDFString.of('www.example.com/x') }, BS: { W: 2, S: 'D', D: [3, 1] }, C: [0, 0, 1] },
    { A: { S: 'URI', URI: PDFString.of('mailto:office@example.com') }, H: 'O', NM: PDFString.of('link-3') },
    { A: { S: 'URI', URI: PDFString.of('notes/sheet-2.pdf') }, F: 4, M: PDFString.of('D:20260101120000Z') },
    { A: { S: 'GoTo', D: [target, 'XYZ', 10, 500, PDFNull] }, C: [1, 0, 0] },
    { A: { S: 'GoTo', D: [target, 'Fit'] } },
    { A: { S: 'GoTo', D: PDFString.of('sheet-index') } },
    { A: { S: 'GoToR', F: PDFString.of('Other Set.pdf'), NewWindow: PDFBool.True } },
    { A: { S: 'GoToR', F: ctx.obj({ Type: 'Filespec', F: PDFString.of('sub\\\\dir/part 2.pdf'), UF: PDFHexString.fromText('part twö.pdf') }), NewWindow: PDFBool.False } },
    { Dest: [target, 'FitH', 300] },
    { Dest: PDFName.of('chapter-1') },
    // NoView: left out by both.
    { A: { S: 'URI', URI: PDFString.of('https://example.com/hidden') }, F: 32 },
  ]);
  const fromPdfjs = await pdfjsList(bytes, 1);
  assert.equal(fromPdfjs.length, 11);
  assert.ok(fromPdfjs.some((a) => /SHEET/.test(a.overlaidText || '')), 'PDF.js read the text under the links');
  const own = ownMarkupList(await PDFDocument.load(bytes), 1);
  assert.ok(own, 'the page is read by pdf-lib');
  assert.deepEqual(plain(own), plain(fromPdfjs.map(({ overlaidText, ...rest }) => rest)));
  // The fields the editor reads from a Link.
  assert.deepEqual(own.map((a) => a.url ?? a.unsafeUrl ?? a.dest).slice(0, 4),
    ['https://example.com/a?b=1', 'http://www.example.com/x', 'mailto:office@example.com', 'notes/sheet-2.pdf']);
});

test('a link this reader does not reproduce leaves the page to PDF.js', async () => {
  const cases = [
    { A: { S: 'Launch', F: PDFString.of('tool.exe') } },
    { A: { S: 'GoToR', F: PDFString.of('Other.pdf'), D: PDFString.of('remote') } },
    { A: { S: 'Named', N: 'NextPage' } },
    { A: { S: 'URI', URI: PDFString.of('https://example.com') }, QuadPoints: [20, 575, 220, 575, 20, 555, 220, 555] },
    { A: { S: 'URI', URI: PDFString.of('https://example.com') }, AA: { U: { S: 'Named', N: 'NextPage' } } },
  ];
  for (const link of cases) {
    const bytes = await linkSheet(() => [{ A: { S: 'URI', URI: PDFString.of('https://example.com/ok') } }, link]);
    assert.equal(ownMarkupList(await PDFDocument.load(bytes), 1), null, JSON.stringify(Object.keys(link.A || link)));
  }
});

test('layer membership keeps link targets, group order and visibility identical to PDF.js', async () => {
  const bytes = await linkSheet((ctx, target) => {
    const group = name => ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of(name) }));
    const a = group('Shell'), b = group('Wiring');
    const entries = [
      { Type: 'OCMD', OCGs: a },
      { Type: 'OCMD', OCGs: [a, b], P: 'AnyOn' },
      ctx.register(ctx.obj({ Type: 'OCMD', OCGs: [b, a], P: 'AllOn' })),
      { Type: 'OCMD', OCGs: ctx.register(ctx.obj([b])), P: 'AnyOff' },
      { Type: 'OCMD', OCGs: [a, b], P: 'AllOff' },
    ];
    return entries.map(OC => ({ OC, A: { S: 'GoTo', D: [target, 'Fit'] } }));
  });
  const own = ownMarkupList(await PDFDocument.load(bytes), 1);
  const fromPdfjs = await pdfjsList(bytes, 1);
  assert.equal(fromPdfjs.length, 5);
  assert.deepEqual(plain(own), plain(fromPdfjs.map(({ overlaidText, ...rest }) => rest)));
  assert.deepEqual(own.map(a => a.oc.policy), [null, 'AnyOn', 'AllOn', 'AnyOff', 'AllOff']);
});

test('leave visibility expressions and ambiguous layer memberships to PDF.js', async () => {
  for (const membership of [
    a => ({ OCGs: [a], VE: ['Not', a] }),
    () => ({ OCGs: [{ Type: 'OCG' }] }),
    () => ({ OCGs: [] }),
    a => ({ OCGs: [a], P: 'Other' }),
    () => ({ OCGs: PDFString.of('Invalid') }),
  ]) {
    const bytes = await linkSheet((ctx, target) => {
      const a = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Shell') }));
      return [{ OC: { Type: 'OCMD', ...membership(a) }, Dest: [target, 'Fit'] }];
    });
    assert.equal(ownMarkupList(await PDFDocument.load(bytes), 1), null);
  }
});
