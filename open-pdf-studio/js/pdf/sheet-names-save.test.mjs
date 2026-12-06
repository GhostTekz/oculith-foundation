// Sheet names applied to a drawing are written by the normal save: the
// numbers as /PageLabels, number and title as one bookmark per sheet. The
// same on both ways of saving: the whole file, and the save by range of a
// large set (saver/range-save.js), which never reads the whole file and
// only appends. Read back with PDF.js as the editor reads a file it opens.
// Generated PDFs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { rangeSaveBlocker } = await import('./saver/range-save.js');
const { loadBookmarksFromPdf } = await import('./outline-bookmarks.js');
const { bladwijzerHandtekening } = await import('./saver/bookmarks.js');
const { namesFromDocument, bookmarksForNames, usableLabel } = await import('../sets/sheet-names.js');
const { writePageLabels, writePageLabelsIfChanged, readPageLabelRanges, labelsFromRanges } = await import('./page-labels.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};

function openDocument(extra) {
  state.documents = [{ id: `names-${Math.random()}`, filePath: 'content://provider/document/set.pdf', pdfDoc: {},
    currentPage: 1, annotations: [], pageRotations: {}, pageScales: {}, _annotationPagesReady: new Set([1]),
    textEdits: [], bookmarks: [], ...extra }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

async function saveWhole(bytes, extra) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  const doc = openDocument({ filePath: 'C:/names/whole.pdf', ...extra });
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true, 'the whole-file save wrote');
  return { bytes: new Uint8Array(saved), doc };
}

async function saveByRange(bytes, extra) {
  const source = H.bytesSource(bytes, 'read-1');
  let result = null;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole,
    writeBinaryFileAtomic: whole, writeBinaryFile: whole,
    mobileDocumentAppend: async (_uri, _token, increment) => {
      result = { bytes: H.concatBytes(bytes, increment), increment };
      return { file: 'read-2.pdf', size: result.bytes.length, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc, _previous, generation) => {
      doc._rangeSource = H.bytesSource(result.bytes, generation.token);
      doc.pdfDoc = {};
    },
  } };
  const doc = openDocument({ _rangeSource: source, ...extra });
  assert.equal(rangeSaveBlocker(doc), null, 'sheet names do not keep a save from going by range');
  const ok = await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true });
  return { ok, ...result, doc };
}

/** What a reopened file says about its sheets: the labels, the bookmarks and the names they give. */
async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const labels = await doc.getPageLabels();
    const bookmarks = await loadBookmarksFromPdf(doc);
    return { labels, bookmarks, pages: doc.numPages,
      names: namesFromDocument({ pageCount: doc.numPages, labels, bookmarks, fileName: 'set.pdf' }) };
  } finally {
    await task.destroy();
  }
}

/** The document state Apply leaves (sets/sheet-names-app.js), for a file read as `before`. */
function applied(before, names) {
  const usable = Array.from({ length: before.pages }, (_, i) => usableLabel(before.labels?.[i], i + 1));
  return { pageLabelEdit: names.numbers, bookmarks: bookmarksForNames(before.bookmarks, names, usable, before.pages, 't'),
    _bookmarksBron: bladwijzerHandtekening(before.bookmarks) };
}

const NAMES = {
  numbers: ['E-201', 'E 202', '', 'A1.01', 'M-001A'],
  titles: ['Lighting Plan Level 2', 'Power Plan – Level 2', '', '', 'Schedules (1 of 2)'],
};

test('the whole-file save writes the names, and the reopened file gives them back exactly', async () => {
  const source = await H.drawingSet({ pages: 5 });
  const before = await reopen(source);
  assert.equal(before.labels, null);
  const { bytes } = await saveWhole(source, applied(before, NAMES));
  const after = await reopen(bytes);
  assert.deepEqual(after.names, NAMES);
  assert.deepEqual(after.labels, ['E-201', 'E 202', '3', 'A1.01', 'M-001A'], 'a sheet without a name keeps its page number');
  assert.deepEqual(after.bookmarks.map((b) => [b.title, b.page]),
    [['E-201 Lighting Plan Level 2', 1], ['E 202 Power Plan – Level 2', 2], ['A1.01', 4], ['M-001A Schedules (1 of 2)', 5]]);
});

for (const [form, make] of [
  ['a cross-reference stream with object streams', async (b) => b],
  ['a classic cross-reference table', (b) => H.asTable(b)],
]) {
  test(`the save by range writes the same names without reading the whole file (${form})`, async () => {
    const source = await make(await H.drawingSet({ pages: 5, contentBytes: 60_000, imageBytes: 40_000 }));
    const before = await reopen(source);
    const whole = await reopen((await saveWhole(source, applied(before, NAMES))).bytes);
    const range = await saveByRange(source, applied(before, NAMES));
    assert.equal(range.ok, true);
    assert.ok(range.increment.length < source.length / 4, `only an update is appended (${range.increment.length} of ${source.length} bytes)`);
    assert.deepEqual(Array.from(range.bytes.subarray(0, source.length)), Array.from(source), 'the file as it was, then the update');
    const after = await reopen(range.bytes);
    assert.deepEqual(after.names, NAMES);
    assert.deepEqual(after.labels, whole.labels);
    assert.deepEqual(after.bookmarks.map((b) => [b.title, b.page, b.parentId]), whole.bookmarks.map((b) => [b.title, b.page, b.parentId]));
    // pdf-lib reads the appended file as a whole document.
    const check = await PDFDocument.load(range.bytes);
    assert.equal(check.getPageCount(), 5);
    assert.deepEqual(labelsFromRanges(readPageLabelRanges(check), 5), ['E-201', 'E 202', '3', 'A1.01', 'M-001A']);
  });
}

test('a set that already has labels and an outline: the names replace the labels, the outline stays, by range too', async () => {
  const plain = await PDFDocument.load(await H.drawingSet({ pages: 5 }));
  writePageLabels(plain, ['i', 'ii', 'OLD-3', '', '']);
  const { saveBookmarksToOutline } = await import('./saver/bookmarks.js');
  const outline = [{ id: 'a', title: 'General', page: 1, parentId: null, sortOrder: 0, expanded: true },
    { id: 'b', title: 'Power', page: 3, parentId: null, sortOrder: 1, expanded: true },
    { id: 'c', title: 'One-lines', page: 3, parentId: 'b', sortOrder: 0, expanded: true }];
  saveBookmarksToOutline(plain, { bookmarks: outline });
  const source = new Uint8Array(await plain.save());
  const before = await reopen(source);
  assert.deepEqual(before.labels, ['i', 'ii', 'OLD-3', '4', '5']);
  assert.deepEqual(before.bookmarks.map((b) => b.title), ['General', 'Power', 'One-lines']);
  for (const save of [saveWhole, saveByRange]) {
    const saved = await save(source, applied(before, NAMES));
    const after = await reopen(saved.bytes);
    assert.deepEqual(after.names, NAMES, save.name);
    assert.deepEqual(after.bookmarks.slice(0, 3).map((b) => [b.title, b.page]), [['General', 1], ['Power', 3], ['One-lines', 3]], save.name);
    assert.deepEqual(after.bookmarks.slice(3).map((b) => b.title),
      ['Sheets', 'E-201 Lighting Plan Level 2', 'E 202 Power Plan – Level 2', 'A1.01', 'M-001A Schedules (1 of 2)'], save.name);
  }
});

test('a markup and the names go in one save by range, and the markup is as saved', async () => {
  const source = await H.drawingSet({ pages: 5 });
  const before = await reopen(source);
  const box = createAnnotation({ author: 'Field engineer', page: 1, type: 'box', x: 80, y: 100, width: 120, height: 60,
    color: '#2563eb', strokeColor: '#2563eb', subject: 'Panel LP-2A' });
  const saved = await saveByRange(source, { ...applied(before, NAMES), annotations: [box] });
  assert.equal(saved.ok, true);
  const after = await reopen(saved.bytes);
  assert.deepEqual(after.names, NAMES);
  const check = await PDFDocument.load(saved.bytes);
  const annots = check.getPage(0).node.Annots().asArray().map((ref) => check.context.lookup(ref));
  const square = annots.find((a) => a.get(PDFName.of('Subtype')) === PDFName.of('Square'));
  assert.ok(square, 'the box is on sheet 1');
});

test('names taken back after a save are taken out of the file by the next save; unchanged labels are not rewritten', async () => {
  const source = await H.asTable(await H.drawingSet({ pages: 5 }));
  const before = await reopen(source);
  const named = (await saveByRange(source, applied(before, NAMES))).bytes;
  const now = await reopen(named);
  // Undo after the save: the labels the file had before, said in full, and its bookmarks.
  const undone = await saveByRange(named, { pageLabelEdit: ['', '', '', '', ''], bookmarks: [], _bookmarksBron: bladwijzerHandtekening(now.bookmarks) });
  const after = await reopen(undone.bytes);
  assert.equal(after.labels, null);
  assert.deepEqual(after.bookmarks, []);
  assert.deepEqual(after.names, { numbers: ['', '', '', '', ''], titles: ['', '', '', '', ''] });

  // Labels as the file has them: nothing to write.
  const same = await PDFDocument.load(named);
  const ref = same.catalog.get(PDFName.of('PageLabels'));
  assert.equal(writePageLabelsIfChanged(same, [...NAMES.numbers]), false);
  assert.equal(same.catalog.get(PDFName.of('PageLabels')), ref);
  assert.equal(writePageLabelsIfChanged(same, ['E-201', 'E 202', '3', 'A1.01', 'M-001A']), false, 'a page number is no label');
  assert.equal(writePageLabelsIfChanged(same, ['E-201', 'E 202']), false, 'a list for another page count is not written');
  assert.equal(writePageLabelsIfChanged(same, ['E-201', 'E 202', '', 'A1.01', 'M-001B']), true);
  // A document numbered 1, 2, 3 by its own label tree is left alone by names that name nothing.
  const numbered = await PDFDocument.load(source);
  numbered.catalog.set(PDFName.of('PageLabels'), numbered.context.obj({ Nums: [0, { S: 'D' }] }));
  assert.equal(writePageLabelsIfChanged(numbered, ['', '', '', '', '']), false);
  assert.ok(numbered.catalog.get(PDFName.of('PageLabels')));
});

// Names that are only shown on a tablet (found in the bookmarks, or kept on
// the device) are never written: a save of a markup leaves the PDF's page
// labels and its outline exactly as they were, on both ways of saving.
for (const [what, build] of [
  ['bookmarks one per page and no page labels', async () => {
    const pdf = await PDFDocument.load(await H.drawingSet({ pages: 5 }));
    const { saveBookmarksToOutline } = await import('./saver/bookmarks.js');
    saveBookmarksToOutline(pdf, { bookmarks: ['E-201 - LIGHTING PLAN', 'E-202 - POWER PLAN', 'E-203 GROUNDING', 'E-204', 'E-205 SCHEDULES']
      .map((title, i) => ({ id: `b${i}`, title, page: i + 1, parentId: null, sortOrder: i, expanded: true })) });
    return new Uint8Array(await pdf.save());
  }],
  ['page labels on two pages and an outline with children', async () => {
    const pdf = await PDFDocument.load(await H.drawingSet({ pages: 5 }));
    writePageLabels(pdf, ['i', 'ii', '', '', '']);
    const { saveBookmarksToOutline } = await import('./saver/bookmarks.js');
    saveBookmarksToOutline(pdf, { bookmarks: [
      { id: 'r', title: 'Electrical', page: 1, parentId: null, sortOrder: 0, expanded: true },
      ...['E-201 A', 'E-202 B', 'E-203 C', 'E-204 D', 'E-205 E'].map((title, i) => ({ id: `c${i}`, title, page: i + 1, parentId: 'r', sortOrder: i, expanded: true })),
    ] });
    return new Uint8Array(await pdf.save());
  }],
]) {
  test(`names only shown are never written: a markup saved on a file with ${what} leaves its labels and outline as they were`, async () => {
    const source = await build();
    const before = await reopen(source);
    assert.ok(before.names.numbers.filter(Boolean).length >= 4, 'the file gives names of its own through its bookmarks');
    const was = await H.savedContent(source);
    assert.ok(was.catalog.Outlines, 'it has an outline');
    const box = () => createAnnotation({ author: 'Field engineer', page: 1, type: 'box', x: 80, y: 100, width: 120, height: 60,
      color: '#2563eb', strokeColor: '#2563eb', subject: 'Panel LP-2A' });
    // The drawing as a tablet holds it: its bookmarks as read, the numbers
    // shown on screen, names kept on the device, and no labels to write.
    const held = () => ({
      bookmarks: before.bookmarks.map((b) => ({ ...b })), _bookmarksBron: bladwijzerHandtekening(before.bookmarks),
      pageLabels: [...before.names.numbers],
      _sheetNamesDevice: { key: 'k', pages: 5, check: 'c', dismissed: false,
        names: { numbers: ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'], titles: ['Tablet', '', '', '', ''], base: '' } },
      annotations: [box()],
    });
    for (const save of [saveWhole, saveByRange]) {
      const saved = await save(source, held());
      const now = await H.savedContent(saved.bytes);
      assert.deepEqual(now.catalog.PageLabels, was.catalog.PageLabels, `${save.name}: /PageLabels`);
      assert.deepEqual(now.catalog.Outlines, was.catalog.Outlines, `${save.name}: the outline`);
      const after = await reopen(saved.bytes);
      assert.deepEqual(after.labels, before.labels, save.name);
      assert.deepEqual(after.bookmarks.map((b) => [b.title, b.page, b.parentId]), before.bookmarks.map((b) => [b.title, b.page, b.parentId]), save.name);
      assert.equal(JSON.stringify(now).includes(Buffer.from('T-1').toString('base64')), false, `${save.name}: no name of the device is in the file`);
      const check = await PDFDocument.load(saved.bytes);
      assert.ok(check.getPage(0).node.Annots().asArray().map((ref) => check.context.lookup(ref))
        .some((a) => a.get(PDFName.of('Subtype')) === PDFName.of('Square')), `${save.name}: the markup is saved`);
      if (save === saveByRange) {
        assert.deepEqual(Array.from(saved.bytes.subarray(0, source.length)), Array.from(source), 'the file as it was, then the update');
        const text = Buffer.from(saved.increment).toString('latin1');
        assert.equal(/\/PageLabels\s*<</u.test(text) || /\/Type\s*\/Outlines/u.test(text), false, 'the update holds no label tree and no outline');
      }
    }
  });
}
