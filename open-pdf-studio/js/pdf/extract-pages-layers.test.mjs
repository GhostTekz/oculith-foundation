// Extract Pages keeps the markup layers: a page copied out of a drawing whose
// markups the real saver put on layers is a PDF whose markups are still on
// those layers, for this app and for other readers (/OCProperties, read here
// through pdf.js), with the hidden state and the app's own layer list. The
// layers of pages left behind do not come along, and a markup's /P does not
// pull the source's page tree into the extract.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFDict, PDFHexString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { leesAnnotatieLagen } = await import('./saver/annotatie-lagen.js');
const { addLayer } = await import('../annotations/annotatie-lagen.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { extractPdfLibPages } = await import('./extract-pages-core.js');

const N = (s) => PDFName.of(s);

async function save(bytes, model) {
  let saved;
  const annotations = model.annotations.map(annotation => ({ ...annotation }));
  const annotationLayers = model.annotationLayers?.map(layer => ({ ...layer }));
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  state.documents = [{ id: 'extract-layers', filePath: 'C:/layers/input.pdf', pdfDoc: {},
    annotations, annotationLayers, currentLayerId: model.currentLayerId, pageRotations: {},
    pageScales: model.pageScales, markupTextColumnName: model.markupTextColumnName,
    _annotationPagesReady: new Set([1, 2]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/layers/output.pdf', { zonderHandtekeningVraag: true }), true);
  return saved;
}

const line = (page, layer, x) => createAnnotation({ type: 'line', page,
  startX: x, startY: 120, endX: x + 100, endY: 180,
  color: '#e11d48', strokeColor: '#e11d48', lineWidth: 2, layer });

async function drawing() {
  const source = await PDFDocument.create();
  source.addPage([595, 842]);
  source.addPage([595, 842]);
  const model = { annotations: [] };
  const first = addLayer(model, { name: 'Level 1 fixtures' }).layer;
  const east = addLayer(model, { name: 'Area East', visible: false }).layer;
  const west = addLayer(model, { name: 'Area West' }).layer;
  model.annotations.push(line(1, first.id, 100), line(2, east.id, 100), line(2, west.id, 300));
  return { bytes: await save(await source.save(), model), first, east, west };
}

function ocgNames(pdf) {
  const oc = pdf.catalog.lookup(N('OCProperties'));
  if (!(oc instanceof PDFDict)) return [];
  return pdf.context.lookup(oc.get(N('OCGs'))).asArray()
    .map((ref) => pdf.context.lookup(ref).get(N('Name')).decodeText());
}

test('an extracted page keeps its markups on their layers, hidden state and all', async () => {
  const { bytes, east, west } = await drawing();
  const source = await PDFDocument.load(bytes);
  const extract = await PDFDocument.load(await (await extractPdfLibPages(source, [2])).save());

  assert.deepEqual(ocgNames(extract), ['Area East', 'Area West'], 'only the layers the page uses');
  const context = extract.context;
  const oc = extract.catalog.lookup(N('OCProperties'));
  const ocgs = context.lookup(oc.get(N('OCGs'))).asArray();
  const annots = context.lookup(extract.getPages()[0].node.get(N('Annots'))).asArray();
  assert.equal(annots.length, 2);
  for (const annot of annots) {
    assert.ok(ocgs.includes(context.lookup(annot).get(N('OC'))), 'each markup names a listed layer');
  }
  const d = context.lookup(oc.get(N('D')));
  assert.deepEqual(context.lookup(d.get(N('OFF'))).asArray(), [ocgs[0]], 'Area East stays hidden');
  assert.deepEqual(context.lookup(d.get(N('Order'))).asArray(), ocgs);

  const read = leesAnnotatieLagen(extract);
  assert.deepEqual(read.lagen.map(({ id, name, visible }) => ({ id, name, visible })), [
    { id: east.id, name: 'Area East', visible: false },
    { id: west.id, name: 'Area West', visible: true },
  ]);

  // Another reader's view of the same file.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: await extract.save(), isEvalSupported: false, verbosity: 0 });
  try {
    const reader = await task.promise;
    const config = await reader.getOptionalContentConfig();
    const groups = [...config].map(([, group]) => [group.name, group.visible]);
    assert.deepEqual(groups, [['Area East', false], ['Area West', true]]);
  } finally {
    await task.destroy();
  }
});

test('a markup /P points at the extracted page, not at a copy of the source tree', async () => {
  const { bytes } = await drawing();
  const source = await PDFDocument.load(bytes);
  for (const page of source.getPages()) {
    for (const ref of source.context.lookup(page.node.get(N('Annots'))).asArray()) {
      source.context.lookup(ref).set(N('P'), page.ref);
    }
  }
  const extract = await extractPdfLibPages(source, [2]);
  const page = extract.getPages()[0];
  for (const ref of extract.context.lookup(page.node.get(N('Annots'))).asArray()) {
    assert.equal(extract.context.lookup(ref).get(N('P')), page.ref);
  }
  const pages = extract.context.enumerateIndirectObjects()
    .filter(([, obj]) => obj instanceof PDFDict && String(obj.get(N('Type'))) === '/Page');
  assert.equal(pages.length, 1, 'no stray pages from the source');
  assert.deepEqual(ocgNames(extract), ['Area East', 'Area West']);
});

test('pages without layered markups extract as before', async () => {
  const source = await PDFDocument.create();
  source.addPage([595, 842]);
  source.addPage([595, 842]);
  const extract = await extractPdfLibPages(source, [2, 1]);
  assert.equal(extract.getPageCount(), 2);
  assert.equal(extract.catalog.get(N('OCProperties')), undefined);
  assert.equal(extract.catalog.get(N('OPS_AnnotLayers')), undefined);
});

test('unknown add-on catalog fields refuse extraction without an installed add-on', async () => {
  const source = await PDFDocument.create();
  source.addPage([200, 200]);
  source.addPage([200, 200]);
  const addonKey = N('ODX_missing_2eaddon_State');
  const ordinaryKey = N('OtherPublisherData');
  source.catalog.set(addonKey, PDFHexString.fromText('page-linked state'));
  source.catalog.set(ordinaryKey, PDFHexString.fromText('unrelated metadata'));
  const reopened = await PDFDocument.load(await source.save());

  await assert.rejects(extractPdfLibPages(reopened, [1]), /Cannot extract pages with add-on PDF data/);
  assert.equal(reopened.catalog.get(addonKey).decodeText(), 'page-linked state');
  assert.equal(reopened.getPageCount(), 2);

  reopened.catalog.delete(addonKey);
  const extract = await extractPdfLibPages(reopened, [2]);
  assert.equal(extract.getPageCount(), 1, 'unrelated catalog keys do not block extraction');
});

const load = bytes => PDFDocument.load(bytes, { updateMetadata: false });

async function linkedSheets() {
  const source = await PDFDocument.create();
  const ctx = source.context;
  const pages = Array.from({ length: 8 }, () => source.addPage([612, 792]));
  const notes = pages.map((page, i) => ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', P: page.ref, Rect: [0, 0, 30, 30], Contents: PDFHexString.fromText('Sheet ' + (i + 1)),
  })));
  for (const [i, page] of pages.entries()) {
    const next = pages[(i + 1) % pages.length];
    const link = { Type: 'Annot', Subtype: 'Link', Rect: [40, 40, 90, 90], P: page.ref };
    const direct = ctx.register(ctx.obj({ ...link, Dest: [next.ref, 'Fit'] }));
    const action = ctx.register(ctx.obj({ ...link, A: { S: 'GoTo', D: [next.ref, 'FitH', 20] } }));
    const local = ctx.register(ctx.obj({ ...link, Dest: [page.ref, 'Fit'] }));
    page.node.set(N('Annots'), ctx.obj([notes[i], direct, action, local]));
    page.node.set(N('Contents'), ctx.register(ctx.stream('q %sheet ' + (i + 1) + '\nQ\n')));
  }
  // The only route to the previous page's comment is /IRT.
  ctx.lookup(notes[2]).set(N('IRT'), notes[1]);
  ctx.lookup(notes[2]).set(N('RT'), N('R'));
  const { writePageLabels } = await import('./page-labels.js');
  writePageLabels(source, ['1', '2', 'E-103', 'E-104', 'E-105', 'E-106', 'E-107', 'E-108']);
  return load(await source.save());
}

test('one extracted sheet contains no other page, stream or comment through a link or a reply', async () => {
  const source = await linkedSheets();
  const extract = await load(await (await extractPdfLibPages(source, [3])).save());
  const objects = extract.context.enumerateIndirectObjects().map(([, obj]) => obj);
  assert.equal(extract.getPageCount(), 1);
  assert.equal(objects.filter(obj => obj instanceof PDFDict && obj.get(N('Type')) === N('Page')).length, 1);
  assert.deepEqual(objects.filter(obj => obj instanceof PDFDict && obj.get(N('Subtype')) === N('Text'))
    .map(obj => obj.lookup(N('Contents')).decodeText()), ['Sheet 3']);
  const streams = objects.filter(obj => obj.getContents).map(obj => Buffer.from(obj.getContents()).toString('ascii'));
  assert.deepEqual(streams.filter(s => s.includes('%sheet')), ['q %sheet 3\nQ\n']);
  const page = extract.getPage(0);
  const [note, direct, action, local] = page.node.lookup(N('Annots')).asArray().map(ref => extract.context.lookup(ref));
  assert.equal(note.get(N('P')), page.ref);
  assert.equal(note.has(N('IRT')), false);
  assert.equal(note.has(N('RT')), false);
  assert.equal(direct.has(N('Dest')), false);
  assert.equal(action.has(N('A')), false);
  assert.equal(local.lookup(N('Dest')).get(0), page.ref);
  const original = source.getPage(2).node.lookup(N('Annots'));
  assert.equal(original.lookup(0).get(N('IRT')), source.getPage(1).node.lookup(N('Annots')).get(0));
  assert.equal(original.lookup(1).lookup(N('Dest')).get(0), source.getPage(3).ref);
});

test('links and replies between selected sheets follow the reordered pages and keep explicit labels', async () => {
  const source = await linkedSheets();
  const bytes = await (await extractPdfLibPages(source, [4, 3, 2])).save();
  const extract = await load(bytes);
  const [fourth, third, second] = extract.getPages();
  const annots = third.node.lookup(N('Annots'));
  assert.equal(annots.lookup(0).get(N('IRT')), second.node.lookup(N('Annots')).get(0));
  assert.equal(annots.lookup(1).lookup(N('Dest')).get(0), fourth.ref);
  assert.equal(annots.lookup(2).lookup(N('A')).lookup(N('D')).get(0), fourth.ref);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, verbosity: 0 });
  try {
    const reader = await task.promise;
    assert.deepEqual(await reader.getPageLabels(), ['E-104', 'E-103', '3']);
    const links = (await (await reader.getPage(2)).getAnnotations()).filter(a => a.subtype === 'Link');
    assert.deepEqual(await Promise.all(links.map(a => reader.getPageIndex(a.dest[0]))), [0, 0, 1]);
  } finally { await task.destroy(); }
});

test('extracting a marked sheet keeps the calibrated scale, its column definitions and the original producer', async () => {
  const { readMarkupTextColumn } = await import('./markup-text-column.js');
  const { readMarkupChoiceColumn, saveMarkupChoiceColumn } = await import('./markup-choice-column.js');
  const { leesPdfViewports } = await import('./pdf-viewports.js');
  const { paginaSchaal } = await import('../annotations/schaal-op-punt.js');
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  pdf.addPage([612, 792]);
  const marker = Object.assign(line(2, undefined, 200), { markupTextValue: 'L-03' });
  const bytes = await save(await pdf.save(), {
    annotations: [marker], markupTextColumnName: 'Tag',
    pageScales: { 2: { pixelsPerUnit: 18, unit: 'ft', method: 'ratio', scaleRatio: '1:48', precision: 'fi16' } },
  });
  const source = await load(bytes);
  source.setProducer('Drawing editor');
  source.setAuthor('Other metadata');
  const choice = { version: 1, name: 'Review', options: ['New', 'Checked'] };
  saveMarkupChoiceColumn(source, choice);
  const extract = await load(await (await extractPdfLibPages(source, [2])).save());
  const scale = paginaSchaal({ pdfViewports: leesPdfViewports(extract) }, 1);
  assert.deepEqual([scale.unit, scale.pixelsPerUnit, scale.precision], ['ft', 18, 'fi16']);
  assert.equal(extract.getProducer(), 'Drawing editor');
  assert.equal(extract.getAuthor(), undefined);
  assert.equal(readMarkupTextColumn(extract), 'Tag');
  assert.deepEqual(readMarkupChoiceColumn(extract), choice);
  const marks = extract.getPage(0).node.lookup(N('Annots'));
  assert.equal(marks.size(), 1);
  assert.equal(marks.lookup(0).lookup(N('OPS_MarkupTextValue')).decodeText(), 'L-03');
  assert.ok(marks.lookup(0).lookup(N('AP')).lookup(N('N')).getContents().length > 0);
});
