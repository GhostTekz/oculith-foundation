// Public extraction entry point, real saver and real PDF bytes. Only the
// picker, file I/O and UI are stubbed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { degrees, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/page-manager.js'] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state, getActiveDocument } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { addLayer } = await import('../annotations/annotatie-lagen.js');
const { extractPages } = await import('./page-manager.js');
const { withHistoryLock } = await import('../core/history-lock.js');
const N = PDFName.of;

async function fixture({ range = false, compressed = true, incomplete = false } = {}) {
  const input = await PDFDocument.create();
  const first = input.addPage([500, 700]);
  const second = input.addPage([540, 780]);
  const third = input.addPage([580, 820]);
  const c = input.context;
  // Shared font inherited through /Pages, and large unrelated page contents.
  second.drawText('Selected sheet');
  first.drawText('Other sheet');
  const font = second.node.get(N('Resources'));
  third.node.delete(N('Resources'));
  second.node.delete(N('Resources'));
  input.catalog.Pages().set(N('Resources'), c.register(font));
  if (range) first.node.set(N('Contents'), c.register(c.stream(new Uint8Array(4 * 1024 * 1024))));
  if (incomplete) second.node.set(N('Contents'), PDFRef.of(500000));
  second.setRotation(degrees(90));
  third.node.set(N('Annots'), c.obj([c.register(c.obj({ Type: 'Annot', Subtype: 'Text',
    Rect: [4, 6, 28, 30], Contents: PDFString.of('Already on disk'), P: third.ref }))]));
  const bytes = await input.save({ useObjectStreams: compressed });
  const model = { annotations: [] };
  const layer = addLayer(model, { name: 'In progress' }).layer;
  model.annotations.push(createAnnotation({ type: 'line', page: 2, startX: 120, startY: 120,
    endX: 290, endY: 160, color: '#e11d48', strokeColor: '#e11d48', lineWidth: 2, layer: layer.id }));
  const calls = { writes: [], read: 0, whole: 0 };
  const source = range ? Object.freeze({ length: bytes.length, read: async (begin, end) => {
    calls.read += end - begin;
    return bytes.slice(begin, end);
  } }) : null;
  const impl = {
    getCachedPdfBytes: () => range ? undefined : bytes,
    getPdfBytes: () => { calls.whole++; throw new Error('Unexpected whole read'); },
    saveFileDialog: () => 'C:/plans/extracted.pdf',
    writeBinaryFileAtomic: (path, data) => { calls.writes.push({ path, data }); return true; },
  };
  globalThis.__saverTest = { impl };
  state.documents = [{ ...model, id: 'extract-current', filePath: 'C:/plans/input.pdf',
    fileName: 'input.pdf', pdfDoc: { numPages: 3 }, _rangeSource: source,
    pageScales: { 2: { pixelsPerUnit: 18, unit: 'ft' } }, pageRotations: { 2: 90 },
    _annotationPagesReady: new Set([1, 2]), textEdits: [], modified: true }];
  state.activeDocumentIndex = 0;
  return { calls, impl, doc: getActiveDocument(), bytes };
}

for (const [range, compressed] of [[false, true], [true, false], [true, true]]) {
  test(`single current sheet with layer, scale, rotation and inherited resources (range=${range}, compressed=${compressed})`, async () => {
    const { doc, calls } = await fixture({ range, compressed });
    const pdf = doc.pdfDoc;
    assert.equal(await extractPages([2], false, doc), true);
    assert.equal(calls.whole, 0);
    if (range) assert.ok(calls.read > 0 && calls.read < 1024 * 1024, `read ${calls.read} bytes`);
    assert.equal(calls.writes.length, 1);
    const [{ path, data }] = calls.writes;
    assert.equal(path, 'C:/plans/extracted.pdf');
    assert.ok(data.length < 20000);
    const out = await PDFDocument.load(data);
    assert.equal(out.getPageCount(), 1);
    const page = out.getPage(0);
    assert.deepEqual(page.getSize(), { width: 540, height: 780 });
    assert.equal(page.getRotation().angle, 180);
    assert.ok(page.node.Contents().lookup(0).getContents().length > 0);
    assert.equal(page.node.Resources().lookup(N('Font')).keys().length, 1);
    assert.equal(page.node.lookup(N('VP')).lookup(0).lookup(N('Measure')).lookup(N('R')).decodeText(), '1 in = 4 ft');
    const marks = page.node.Annots();
    assert.equal(marks.size(), 1);
    assert.equal(marks.lookup(0).get(N('Subtype')), N('Line'));
    assert.equal(marks.lookup(0).lookup(N('OC')).get(N('Name')).decodeText(), 'In progress');
    assert.equal(doc.pdfDoc, pdf);
    assert.equal(doc.modified, true);
    assert.equal(doc.annotations.length, 1);
  });
}

test('an unread page keeps its original annotation when a different sheet has a pending edit', async () => {
  const { calls } = await fixture({ range: true });
  assert.equal(await extractPages([3, 2], false), true);
  const out = await PDFDocument.load(calls.writes[0].data);
  assert.equal(out.getPageCount(), 2);
  const first = out.getPage(0);
  assert.equal(first.node.Annots().lookup(0).get(N('Contents')).decodeText(), 'Already on disk');
  assert.equal(first.node.Annots().lookup(0).get(N('P')), first.ref);
  assert.equal(out.getPage(1).node.Annots().lookup(0).get(N('Subtype')), N('Line'));
});

test('never substitutes the last saved drawing for an edit the saver cannot write', async () => {
  const { calls, doc } = await fixture();
  doc.annotations[0].type = 'parametricSymbol';
  doc.annotations[0].symbolId = 'absent-template';
  await assert.rejects(extractPages([2], true), /absent-template/);
  assert.equal(calls.writes.length, 0);
  assert.equal(doc.pdfDoc.numPages, 3);
});

test('cancel before reading, reject invalid pages and prevent overwriting the source', async () => {
  const { impl, calls } = await fixture({ range: true });
  impl.saveFileDialog = () => null;
  assert.equal(await extractPages([2], false), false);
  for (const pages of [[], [0], [4], [1, 1], [1.5]]) await assert.rejects(extractPages(pages, false));
  await assert.rejects(extractPages([1, 2, 3], true));
  impl.saveFileDialog = () => 'c:\\PLANS\\sub\\..\\input.pdf';
  await assert.rejects(extractPages([2], false), /destination|filename/i);
  assert.equal(calls.read + calls.whole + calls.writes.length, 0);
});

test('a failed write or a tab changed while choosing the destination never deletes a page', async () => {
  const { impl, calls, doc } = await fixture();
  impl.writeBinaryFileAtomic = () => false;
  await assert.rejects(extractPages([2], true), /write|save/i);
  assert.equal(doc.pdfDoc.numPages, 3);
  impl.saveFileDialog = () => { doc.pdfDoc = { numPages: 3 }; return 'output.pdf'; };
  await assert.rejects(extractPages([2], true), /changed/i);
  assert.equal(calls.writes.length, 0);
});

test('an unreadable range source never silently produces a partial or stale copy', async () => {
  const { calls, doc } = await fixture({ range: true });
  doc._rangeSource = Object.freeze({ length: 4000, read: async () => { throw new Error('Closed handle'); } });
  await assert.rejects(extractPages([2], false), /read|closed/i);
  assert.equal(calls.whole + calls.writes.length, 0);
});

test('missing drawing resources on a selected sheet abort instead of writing a blank sheet', async () => {
  const { calls } = await fixture({ range: true, incomplete: true });
  await assert.rejects(extractPages([2], false), /missing|incomplete/i);
  assert.equal(calls.writes.length, 0);
});

test('a memory-only file uses the memory key, without asking for an unnamed disk file', async () => {
  const { doc, calls, impl, bytes } = await fixture();
  doc.filePath = null;
  impl.getCachedPdfBytes = key => key === '__memory__extract-current' ? bytes : undefined;
  assert.equal(await extractPages([2], false), true);
  assert.equal(calls.writes.length, 1);
  assert.equal(calls.whole, 0);
});

test('staged targets and other open documents are protected before the saver runs', async () => {
  const { doc, calls, impl } = await fixture({ range: true });
  doc.saveTargetPath = 'C:/plans/original.pdf';
  state.documents.push({ filePath: 'C:/plans/other.pdf' });
  for (const path of ['C:/plans/ORIGINAL.pdf', 'C:/plans/./other.pdf']) {
    impl.saveFileDialog = () => path;
    await assert.rejects(extractPages([2], false), /destination|filename/i);
  }
  assert.equal(calls.read + calls.whole + calls.writes.length, 0);
});

test('a refused delete reports that the file was saved and keeps the original sheet', async () => {
  const { doc, calls } = await fixture();
  await withHistoryLock(() => assert.rejects(extractPages([2], true), /failedDelete|saved/i));
  assert.equal(calls.writes.length, 1);
  assert.equal(doc.pdfDoc.numPages, 3);
  assert.equal(doc.annotations.length, 1);
});

test('a new edit landing while the output is written prevents deletion', async () => {
  const { impl, doc } = await fixture();
  impl.writeBinaryFileAtomic = () => { doc.annotations[0].startX = 321; return true; };
  await assert.rejects(extractPages([2], true), /failedDelete|saved/i);
  assert.equal(doc.pdfDoc.numPages, 3);
  assert.equal(doc.annotations[0].startX, 321);
});

test('pending page text and a watermark are present without baking either into the original', async () => {
  const { doc, calls } = await fixture({ range: true });
  doc.textEdits = [{ page: 2, fontSize: 14, pdfX: 70, pdfY: 510, newText: 'Revised title' }];
  doc.watermarks = [{ enabled: true, type: 'textWatermark', text: 'DRAFT', fontSize: 24, position: 'center' }];
  assert.equal(await extractPages([2], false), true);
  assert.equal(doc.textEdits[0]._pendingBakeInfo, undefined);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const read = getDocument({ data: calls.writes[0].data, verbosity: 0 });
  try {
    const page = await (await read.promise).getPage(1);
    const text = (await page.getTextContent()).items.map(i => i.str).join(' ');
    for (const phrase of ['Selected sheet', 'Revised title', 'DRAFT']) assert.ok(text.includes(phrase), text);
    assert.ok(!text.includes('Other sheet'));
  } finally {
    await read.destroy();
  }
});

test('existing desktop paths including aliases are refused before reading and checked again before writing', async () => {
  const { impl, calls } = await fixture({ range: true });
  impl.isTauri = () => true;
  impl.saveFileDialog = (name, filters, options) => {
    assert.equal(options.throwOnError, true);
    return 'C:/linked/alias.pdf';
  };
  impl.fileExists = path => path === 'C:/linked/alias.pdf';
  await assert.rejects(extractPages([2], false), /destination|filename/i);
  assert.equal(calls.read + calls.whole + calls.writes.length, 0);
  let checks = 0;
  impl.fileExists = () => ++checks === 2;
  await assert.rejects(extractPages([2], false), /destination|filename/i);
  assert.equal(checks, 2);
  assert.equal(calls.writes.length, 0);
});

test('the raster layer choice also refuses a desktop alias before rendering', async () => {
  const { impl, calls, doc } = await fixture();
  impl.isTauri = () => true;
  impl.fileExists = () => true;
  const { initializeNativeOcgSelection } = await import('./native-ocg-selection.js');
  const { getDialogs, closeDialog } = await import('../solid/stores/dialogStore.js');
  doc.pdfDoc.getOptionalContentConfig = () => new Map([['6R', { visible: true }]]);
  const view = await initializeNativeOcgSelection(doc);
  view.overrides.set('6R', false);
  const { createRoot, createComputed } = await import('solid-js');
  const chooseRaster = createRoot(dispose => {
    createComputed(() => {
      const choice = getDialogs().find(dialog => dialog.name === 'layer-selection');
      if (!choice) return;
      assert.ok(choice.data.options.includes('raster'));
      closeDialog(choice.name);
      choice.data.resolve('raster');
    });
    return dispose;
  });
  try {
    await assert.rejects(extractPages([2], false), /destination|filename/i);
  } finally {
    chooseRaster();
  }
  assert.equal(calls.writes.length, 0);
});

test('the mobile picker can write its newly created document URI', async () => {
  const { impl, calls } = await fixture();
  impl.isTauri = impl.isMobile = () => true;
  impl.saveFileDialog = () => 'content://documents/new';
  impl.fileExists = () => true;
  assert.equal(await extractPages([2], false), true);
  assert.equal(calls.writes[0].path, 'content://documents/new');
});

test('only an explicit sharing copy leaves project records in the working file and never removes pages', async () => {
  const { doc, calls, impl, bytes } = await fixture();
  const full = await PDFDocument.load(bytes);
  const key = N('ODX_test_Project');
  full.catalog.set(key, PDFString.of('private project value'));
  const original = await full.save();
  impl.getCachedPdfBytes = () => original;
  await assert.rejects(extractPages([2], false, doc), /add-on PDF data/);
  await assert.rejects(extractPages([2], false, doc, { pagesAndMarkupsOnly: 'false' }), /add-on PDF data/);
  await assert.rejects(extractPages([2], true, doc, { pagesAndMarkupsOnly: true }));
  assert.equal(calls.writes.length, 0);
  assert.equal(await extractPages([2], false, doc, { pagesAndMarkupsOnly: true }), true);
  assert.equal(calls.writes.length, 1);
  const out = await PDFDocument.load(calls.writes[0].data);
  assert.equal(out.getPageCount(), 1);
  assert.equal(out.catalog.has(key), false);
  const page = out.getPage(0).node;
  assert.equal(page.Annots().size(), 1);
  assert.equal(page.Annots().lookup(0).get(N('Subtype')), N('Line'));
  assert.ok(page.Annots().lookup(0).has(N('AP')));
  assert.ok(page.has(N('VP')));
  assert.equal(doc.modified, true);
  assert.equal(doc.pdfDoc.numPages, 3);
  assert.equal((await PDFDocument.load(original)).catalog.get(key).decodeText(), 'private project value');
});

// A set opened by range whose first sheet holds an object the range reader
// refuses. Other readers, and Save, open such a file.
async function refusedByRange({ damage }) {
  const made = await fixture({ range: true, compressed: false });
  const input = await PDFDocument.load(made.bytes);
  const c = input.context;
  damage(input, c);
  let bytes = await input.save({ useObjectStreams: false });
  // The marker's cross-reference offset is wrong by a few bytes.
  const text = Buffer.from(bytes).toString('latin1');
  const at = text.search(/\d+ 0 obj\n<<\s*\/OffsetIsWrong/);
  if (at >= 0) {
    const entry = `${String(at).padStart(10, '0')} 00000 n`;
    assert.ok(text.includes(entry));
    bytes = new Uint8Array(Buffer.from(text.replace(entry, `${String(at + 3).padStart(10, '0')} 00000 n`), 'latin1'));
  }
  const reads = { whole: 0 };
  made.doc._rangeSource = Object.freeze({ length: bytes.length,
    read: async (begin, end) => bytes.slice(begin, end),
    readAll: async () => { reads.whole++; return bytes.slice(); } });
  return { ...made, bytes, reads };
}
const wrongOffset = (input, c) => input.getPage(0).node.set(N('Annots'),
  c.obj([c.register(c.obj({ OffsetIsWrong: true, Type: 'Annot', Subtype: 'Text', Rect: [1, 1, 9, 9] }))]));

test('a damaged object on another sheet does not stop the extract, and unsaved markups stay in it', async () => {
  const { calls, reads, doc, bytes } = await refusedByRange({ damage: wrongOffset });
  const { readRangeSaveDocument } = await import('./range-document.js');
  const refused = await readRangeSaveDocument(doc._rangeSource, { extract: { numbers: [2], total: 3 } });
  assert.match(refused.reason, /not at its offset/);
  const source = doc._rangeSource;
  assert.equal(await extractPages([2], false), true);
  assert.equal(reads.whole, 1);
  assert.equal(calls.whole, 0);
  assert.equal(doc._rangeSource, source);
  assert.ok(calls.writes[0].data.length < bytes.length / 10);
  const page = (await PDFDocument.load(calls.writes[0].data)).getPage(0);
  assert.deepEqual(page.getSize(), { width: 540, height: 780 });
  assert.ok(page.node.Contents().lookup(0).getContents().length > 0);
  assert.equal(page.node.Annots().lookup(0).get(N('Subtype')), N('Line'));
});

test('a stream too long for one range read is extracted on a computer', async () => {
  const { calls, reads } = await refusedByRange({ damage: (input, c) =>
    input.getPage(1).node.set(N('Contents'), c.register(c.stream(new Uint8Array(65 * 1024 * 1024).fill(32)))) });
  assert.equal(await extractPages([2], false), true);
  assert.equal(reads.whole, 1);
  assert.ok(calls.writes[0].data.length > 65 * 1024 * 1024);
});

test('a refused set over the tablet limit is not read whole there, and a changed file still says so', async () => {
  const { calls, impl, reads, doc } = await refusedByRange({ damage: wrongOffset });
  const source = doc._rangeSource;
  impl.tooLargeToParseWhole = (asked) => asked === source;
  await assert.rejects(extractPages([2], false), /failedRead|read the original/i);
  assert.equal(reads.whole, 0);
  impl.tooLargeToParseWhole = () => false;
  doc._rangeSource = { ...source, readAll: async () => { throw new Error('file-changed-on-disk'); } };
  await assert.rejects(extractPages([2], false), /failedRead|read the original/i);
  assert.equal(calls.writes.length, 0);
});
