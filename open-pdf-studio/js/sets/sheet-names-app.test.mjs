// Sheet names in an open drawing (sheet-names-app.js): what the PDF holds
// (all a stamp or an export carries), what a tablet shows on screen, what
// Apply changes (the PDF's labels and bookmarks as one undo step, or this
// device only), and that the device's record never attaches to another file.
// Real state store and undo manager.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { state } = await import('../core/state.js');
const undoManager = await import('../core/undo-manager.js');
const app = await import('./sheet-names-app.js');
const store = await import('./sheet-names-store.js');
const { fileIdentityKey, bytesSource, pageSizesCheck } = await import('./sheet-names-identity.js');
const { sheetNamesRevision } = await import('./sheet-names-state.js');
const { SHEETS_FOLDER_TITLE } = await import('./sheet-names.js');
const { sheetNamerForDocument } = await import('./sheet-name.js');
const { markupCsv } = await import('../annotations/markup-csv.js');
const { stampFieldContext } = await import('../annotations/stamps.js');
const { evaluateStampText } = await import('../annotations/stamp-templates.js');

// A PDF.js document as far as the names need it.
class FakePdf {
  constructor(numPages, labels = null, size = [1224, 792]) {
    this.numPages = numPages;
    this.labels = labels;
    this.size = size;
    this.fingerprints = ['same-for-every-file', null];
  }
  async getPageLabels() { return this.labels; }
  async getPage() { return { view: [0, 0, this.size[0], this.size[1]], rotate: 0 }; }
}

function memory() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
}

/** A file's bytes: the same first 4 KiB for every file, then noise from `seed`. */
function fileBytes(seed, length = 200_000) {
  const out = new Uint8Array(length);
  let x = 99;
  for (let i = 0; i < length; i++) {
    if (i === 4096) x = seed >>> 0;
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const files = new Map(); // document id -> the bytes it was opened from
app.setDocumentBytesSource(async (doc) => files.get(doc.id) || null);

function open({ pages = 6, labels = null, bookmarks = [], file = 1, bytes = null, fileName = 'Set.pdf', size, ...extra } = {}) {
  const pdfDoc = new FakePdf(pages, labels, size);
  const id = `d-${Math.random()}`;
  files.set(id, bytes || fileBytes(file));
  state.documents = [{ id, filePath: `C:/sets/${fileName}`, fileName, pdfDoc, currentPage: 1, annotations: [],
    bookmarks, pageRotations: {}, modified: false, savedUndoStackLength: 0, selectedAnnotations: [], ...extra }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}
const keyOf = (file) => fileIdentityKey(bytesSource(fileBytes(file)));
const bm = (title, page, parentId = null, sortOrder = page - 1, id = `bm_${title}`) => ({ id, title, page, parentId, sortOrder, expanded: true, fromPdf: true });
const perPage = (n = 6) => Array.from({ length: n }, (_, i) => bm(`E-${i + 1}01 Plan ${i + 1}`, i + 1));
const rows = (list) => list.map(([number, title], i) => ({ page: i + 1, number, title }));
const six = (first, second = ['', '']) => rows([first, second, ['', ''], ['', ''], ['', ''], ['', '']]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
// What a written thing carries for a page: a stamp's sheet-number field and the Markups List's export.
const stampOn = async (doc, page) => evaluateStampText('SHEET {pageLabel}', await stampFieldContext(doc, page));
async function exported(doc) {
  const label = await app.filePageLabeler(doc);
  const markups = [{ id: 'm1', type: 'box', page: 1, subject: 'One' }, { id: 'm2', type: 'box', page: 2, subject: 'Two' }];
  const csv = markupCsv(markups, null, '', null, null, null, null, '', null, null, { pageLabel: (a) => label(a.page) });
  const lines = csv.trim().split(/\r?\n/u);
  const at = lines[0].split(',').findIndex((h) => /page label/iu.test(h));
  return lines.slice(1).map((line) => line.split(',')[at].replaceAll('"', ''));
}

test.beforeEach(() => { store.setSheetNamesStorage(memory()); app.setSheetNamesOnScreen(true); });

test('names found for pages the PDF does not label are shown on a tablet and never given as the PDF\'s labels', async () => {
  const doc = open({ labels: ['A-1', '2', '3', '4', '5', '6'],
    bookmarks: [bm('A-1 Cover', 1), bm('E-201 - Lighting', 2), bm('E-202 Power', 3), bm('General Notes', 4), bm('E-204', 5)] });
  // On screen: the label, then the bookmarks.
  assert.deepEqual(await app.shownPageLabels(doc), ['A-1', 'E-201', 'E-202', '4', 'E-204', '6']);
  assert.deepEqual(await app.sheetTitlesOfDocument(doc), ['Cover', 'Lighting', 'Power', 'General Notes', '', '']);
  assert.equal((await sheetNamerForDocument(doc))(2), 'E-201 Lighting');
  // What the PDF holds: its own labels, untouched; PDF.js's answer is never changed.
  assert.deepEqual(await doc.pdfDoc.getPageLabels(), ['A-1', '2', '3', '4', '5', '6']);
  assert.deepEqual(await app.filePageLabels(doc), ['A-1', '2', '3', '4', '5', '6']);
  // What is written or exported: the PDF's label, else the page number.
  assert.deepEqual((await stampFieldContext(doc, 2)).pageLabel, '2');
  assert.equal(await stampOn(doc, 2), 'SHEET 2');
  assert.equal(await stampOn(doc, 1), 'SHEET A-1');
  assert.deepEqual(await exported(doc), ['A-1', '2']);
  assert.equal((await sheetNamerForDocument(doc, (p) => `Page ${p}`, { written: true }))(2), 'Page 2', 'a report names the page as the PDF does');
  assert.equal((await sheetNamerForDocument(doc, (p) => `Page ${p}`, { written: true }))(1), 'A-1');
  // A one-sheet file's name is shown, not written.
  const one = open({ pages: 1, fileName: 'E-101 Lighting Plan.pdf' });
  assert.deepEqual(await app.shownPageLabels(one), ['E-101']);
  assert.equal(await app.filePageLabels(one), null);
  assert.equal(await stampOn(one, 1), 'SHEET 1');
  // No names anywhere: as PDF.js answers.
  assert.equal(await app.shownPageLabels(open({ labels: null })), null);
});

test('off a tablet the lists show the PDF\'s labels and nothing else', async () => {
  const doc = open({ labels: ['A', 'B', '', '', '', ''], bookmarks: perPage() });
  app.setSheetNamesOnScreen(false);
  assert.deepEqual(await app.shownPageLabels(doc), ['A', 'B', '', '', '', '']);
  assert.deepEqual(await app.sheetTitlesOfDocument(doc), []);
  assert.equal((await sheetNamerForDocument(doc))(3), 'Page 3');
  assert.deepEqual(await app.ownPageLabels(doc.pdfDoc), ['A', 'B', '', '', '', '']);
});

test('Apply to the PDF: page labels and bookmarks change as one undo step, and stamps and exports carry the applied names', async () => {
  const outline = [bm('General', 1, null, 0, 'c1'), bm('Power', 3, null, 1, 'c2')];
  const doc = open({ labels: ['i', '', '', '', '', ''], bookmarks: outline });
  const revision = sheetNamesRevision();
  const result = await app.applySheetNames(doc, rows([['E-201', 'Lighting'], ['E-202', 'Power'], ['', 'no number'], ['E-204', ''], ['', ''], ['', '']]), { where: 'file' });
  assert.equal(result.ok, true);
  assert.deepEqual([...doc.pageLabelEdit], ['E-201', 'E-202', '', 'E-204', '', '']);
  assert.equal(doc.modified, true);
  assert.equal(undoManager.undoStackOf(doc).length, 1, 'one undo step');
  assert.equal(undoManager.undoStackOf(doc)[0].type, 'modifySheetNames');
  assert.ok(sheetNamesRevision() > revision);
  // The outline stays; the sheets sit under one bookmark.
  assert.deepEqual(doc.bookmarks.slice(0, 2).map((b) => b.title), ['General', 'Power']);
  assert.equal(doc.bookmarks[2].title, SHEETS_FOLDER_TITLE);
  assert.deepEqual(doc.bookmarks.slice(3).map((b) => [b.title, b.page]), [['E-201 Lighting', 1], ['E-202 Power', 2], ['E-204', 4]]);
  // They are the PDF's labels now (written by the next save): on screen, in a stamp, in an export.
  assert.deepEqual(await app.filePageLabels(doc), ['E-201', 'E-202', '', 'E-204', '', '']);
  assert.deepEqual(await app.shownPageLabels(doc), ['E-201', 'E-202', '', 'E-204', '', '']);
  assert.deepEqual(await app.sheetTitlesOfDocument(doc), ['Lighting', 'Power', '', '', '', '']);
  assert.equal(await stampOn(doc, 2), 'SHEET E-202');
  assert.equal(await stampOn(doc, 3), 'SHEET 3');
  assert.deepEqual(await exported(doc), ['E-201', 'E-202']);
  assert.equal((await sheetNamerForDocument(doc, undefined, { written: true }))(4), 'E-204');
  assert.deepEqual(await doc.pdfDoc.getPageLabels(), ['i', '', '', '', '', ''], 'PDF.js still answers for the file as opened');

  assert.equal(await result.undo(), true);
  assert.deepEqual([...doc.pageLabelEdit], ['i', '', '', '', '', ''], 'the labels the file had, said in full');
  assert.deepEqual(doc.bookmarks.map((b) => b.title), ['General', 'Power']);
  assert.equal(doc.modified, false);
  assert.deepEqual(await app.filePageLabels(doc), ['i', '', '', '', '', '']);
  assert.deepEqual(await exported(doc), ['i', '2']);
  await undoManager.redo();
  assert.deepEqual([...doc.pageLabelEdit], ['E-201', 'E-202', '', 'E-204', '', '']);
  assert.equal(doc.bookmarks.length, 6);
  assert.equal(doc.modified, true);
});

test('nothing changes before Apply, and a drawing that was closed is not touched', async () => {
  const doc = open({});
  await app.documentSheetNames(doc);
  await app.namingOfferFor(doc);
  await app.shownPageLabels(doc);
  assert.equal(doc.modified, false);
  assert.equal(doc.pageLabelEdit ?? null, null);
  assert.equal(undoManager.undoStackOf(doc).length, 0);
  state.documents = [];
  assert.deepEqual(await app.applySheetNames(doc, rows([['E-1', '']]), { where: 'file' }), { ok: false });
});

test('kept on this device only: shown on screen, the drawing not changed, and nothing written or exported carries them', async () => {
  const doc = open({ file: 10 });
  const result = await app.applySheetNames(doc, six(['E-201', 'Lighting'], ['E-202', '']), { where: 'device' });
  assert.deepEqual([result.ok, result.where], [true, 'device']);
  assert.equal(doc.modified, false);
  assert.equal(undoManager.undoStackOf(doc).length, 0);
  assert.equal(doc.pageLabelEdit ?? null, null);
  assert.deepEqual(doc.bookmarks.length, 0);
  assert.deepEqual(await app.shownPageLabels(doc), ['E-201', 'E-202', '', '', '', '']);
  assert.equal((await app.documentSheetNames(doc)).kept, 'device');
  assert.equal(await app.filePageLabels(doc), null);
  assert.equal(await stampOn(doc, 1), 'SHEET 1');
  assert.deepEqual(await exported(doc), ['1', '2']);
  // The same file opened again: the same names, from the device.
  const again = open({ file: 10, fileName: 'Renamed.pdf' });
  assert.deepEqual(await app.shownPageLabels(again), ['E-201', 'E-202', '', '', '', '']);
  assert.deepEqual(await app.sheetTitlesOfDocument(again), ['Lighting', '', '', '', '', '']);
  // Taken back.
  const third = open({ file: 10 });
  const second = await app.applySheetNames(third, six(['X-1', '']), { where: 'device' });
  assert.deepEqual(await app.shownPageLabels(third), ['X-1', '', '', '', '', '']);
  await second.undo();
  assert.deepEqual(await app.shownPageLabels(third), ['E-201', 'E-202', '', '', '', '']);
  assert.deepEqual(await app.shownPageLabels(open({ file: 10 })), ['E-201', 'E-202', '', '', '', '']);
});

test('a record never attaches to another file: the same first bytes, page count, name and PDF identifier are not enough', async () => {
  const a = open({ file: 21, fileName: 'Set.pdf' });
  await app.applySheetNames(a, six(['A-001', 'Only set A']), { where: 'device' });
  assert.equal(await app.dismissNaming(a), true);
  // Another set: the same first 4 KiB, length, page count, page sizes, file name and PDF.js fingerprint.
  const bytesA = fileBytes(21);
  const bytesB = fileBytes(22);
  assert.deepEqual(Array.from(bytesA.subarray(0, 1024)), Array.from(bytesB.subarray(0, 1024)));
  assert.equal(bytesA.length, bytesB.length);
  const b = open({ file: 22, fileName: 'Set.pdf' });
  assert.equal(await app.shownPageLabels(b), null);
  assert.equal((await app.documentSheetNames(b)).kept, null);
  assert.equal((await app.namingOfferFor(b)).offer, true, 'its own "Not now" has not been said');
  // A still has both.
  const again = open({ file: 21 });
  assert.deepEqual(await app.shownPageLabels(again), ['A-001', '', '', '', '', '']);
  assert.equal((await app.namingOfferFor(open({ file: 21, pages: 6 }))).offer, false);
});

test('a record whose page count or page sizes do not fit the drawing is dropped, not used', async () => {
  const names = { numbers: ['W-1', '', '', '', '', ''], titles: ['', '', '', '', '', ''], base: '' };
  const key = await keyOf(31);
  const check = await pageSizesCheck(new FakePdf(6));
  const base = (await app.documentSheetNames(open({ file: 30 }))).file;
  const { namesSignature } = await import('./sheet-names.js');
  names.base = namesSignature(base);
  // As it should be: applied.
  store.writeSheetNamesRecord(key, { pages: 6, check, names, dismissed: true });
  assert.deepEqual(await app.shownPageLabels(open({ file: 31 })), ['W-1', '', '', '', '', '']);
  // The key matches a drawing with other page sizes: dropped.
  const other = open({ file: 31, size: [792, 1224] });
  assert.equal(await app.shownPageLabels(other), null);
  assert.equal(store.readSheetNamesRecord(key), null, 'the record is gone, its "Not now" too');
  assert.equal((await app.namingOfferFor(other)).offer, true);
  // The key matches a drawing with another page count: dropped.
  store.writeSheetNamesRecord(key, { pages: 7, check: 'x', names: { numbers: new Array(7).fill('Z'), titles: new Array(7).fill(''), base: '' } });
  assert.equal(await app.shownPageLabels(open({ file: 31 })), null);
  assert.equal(store.readSheetNamesRecord(key), null);
  store.writeSheetNamesRecord(key, { pages: 9, dismissed: true });
  assert.equal((await app.namingOfferFor(open({ file: 31 }))).offer, true);
  assert.equal(store.readSheetNamesRecord(key), null);
});

test('the record follows the drawing through the editor\'s own save, and stays with the old file on Save As', async () => {
  const doc = open({ file: 41 });
  await app.applySheetNames(doc, six(['S-1', 'Saved']), { where: 'device' });
  await app.dismissNaming(doc);
  const before = await keyOf(41);
  const saved = fileBytes(41, 200_500); // the file after a save: longer, another tail
  const after = await fileIdentityKey(bytesSource(saved));
  assert.notEqual(before, after);
  await app.followSavedDocument(doc, { bytes: saved });
  assert.equal(store.readSheetNamesRecord(before), null, 'the file it was no longer exists');
  assert.deepEqual(store.readSheetNamesRecord(after).names.numbers, ['S-1', '', '', '', '', '']);
  assert.equal(store.readSheetNamesRecord(after).dismissed, true);
  assert.deepEqual(await app.shownPageLabels(doc), ['S-1', '', '', '', '', '']);
  // Opened again from the saved file.
  assert.deepEqual(await app.shownPageLabels(open({ bytes: saved })), ['S-1', '', '', '', '', '']);
  assert.equal(await app.shownPageLabels(open({ file: 41 })), null, 'the file as it was before the save is another file');
  // Save As: the copy gets the record, the original keeps its own.
  const original = open({ file: 42 });
  await app.applySheetNames(original, six(['C-1', '']), { where: 'device' });
  const copy = fileBytes(42, 201_000);
  await app.followSavedDocument(original, { bytes: copy, saveAs: true });
  assert.deepEqual(store.readSheetNamesRecord(await keyOf(42)).names.numbers[0], 'C-1');
  assert.deepEqual(store.readSheetNamesRecord(await fileIdentityKey(bytesSource(copy))).names.numbers[0], 'C-1');
  // A save by range: read through the drawing's new range source.
  const large = open({ file: 43 });
  await app.dismissNaming(large);
  const appended = fileBytes(43, 230_000);
  large._rangeSource = bytesSource(appended);
  await app.followSavedDocument(large, {});
  assert.equal(store.readSheetNamesRecord(await fileIdentityKey(bytesSource(appended))).dismissed, true);
  assert.equal(store.readSheetNamesRecord(await keyOf(43)), null);
});

test('names kept on the device give way when the file comes with other names of its own', async () => {
  const doc = open({ file: 50 });
  await app.applySheetNames(doc, six(['E-201', '']), { where: 'device' });
  // The same bytes read with labels (as if the reader found some): the names were applied over none.
  const labelled = open({ file: 50, labels: ['A-001', 'A-002', '', '', '', ''] });
  assert.deepEqual(await app.shownPageLabels(labelled), ['A-001', 'A-002', '', '', '', '']);
  assert.equal((await app.documentSheetNames(labelled)).kept, null);
});

test('applying to the PDF takes the names off the device, and undo puts them back there', async () => {
  const doc = open({ file: 60 });
  await app.applySheetNames(doc, six(['D-1', 'Device']), { where: 'device' });
  const result = await app.applySheetNames(doc, six(['F-1', 'File']), { where: 'file' });
  await settle();
  assert.equal(store.readSheetNamesRecord(await keyOf(60)), null);
  assert.deepEqual((await app.shownPageLabels(doc))[0], 'F-1');
  await result.undo();
  await settle();
  assert.deepEqual((await app.shownPageLabels(doc))[0], 'D-1');
  assert.deepEqual(store.readSheetNamesRecord(await keyOf(60)).names.numbers[0], 'D-1');
});

test('a PDF that may not be changed keeps names on the device only; a full storage claims nothing', async () => {
  const doc = open({ file: 70, pdfaCompliance: { part: 1 }, pdfADismissed: false });
  assert.equal(app.canKeepNamesInFile(doc), false);
  const refused = await app.applySheetNames(doc, rows([['E-1', '']]), { where: 'file' });
  assert.equal(refused.ok, false);
  assert.equal(doc.modified, false);
  assert.equal(doc.pageLabelEdit ?? null, null);
  store.setSheetNamesStorage({ getItem: () => null, setItem: () => { throw new Error('quota'); } });
  const full = await app.applySheetNames(doc, rows([['E-1', '']]), { where: 'device' });
  assert.equal(full.ok, false);
  assert.equal(await app.shownPageLabels(doc), null, 'no name is shown that was not kept');
  // A drawing whose bytes cannot be read has no key: nothing is kept for it.
  const unreadable = open({ file: 71 });
  files.delete(unreadable.id);
  assert.equal((await app.applySheetNames(unreadable, six(['E-1', '']), { where: 'device' })).ok, false);
  assert.equal(await app.dismissNaming(unreadable), false);
});

test('the offer on opening: unnamed sets of more than five pages, until "Not now"', async () => {
  const doc = open({ pages: 149, file: 80 });
  assert.deepEqual(await app.namingOfferFor(doc), { offer: true, unnamed: 149, pageCount: 149 });
  assert.equal(await app.dismissNaming(doc), true);
  assert.equal((await app.namingOfferFor(doc)).offer, false);
  assert.equal((await app.namingOfferFor(open({ pages: 149, file: 80 }))).offer, false, 'never again for that file');
  assert.equal((await app.namingOfferFor(open({ pages: 149, file: 81 }))).offer, true);
  assert.equal((await app.namingOfferFor(open({ pages: 5 }))).offer, false);
  const named = open({ pages: 6, labels: ['E-1', 'E-2', 'E-3', 'E-4', '', ''] });
  assert.deepEqual(await app.namingOfferFor(named), { offer: false, unnamed: 2, pageCount: 6 });
});

test("the tablet's Markups pane field follows the sheet numbers shown", async () => {
  const doc = open({ file: 90, labels: ['A-1', '', '', '', '', ''] });
  await app.syncDocumentPageLabels(doc);
  assert.deepEqual([...doc.pageLabels], ['A-1', '', '', '', '', '']);
  await app.applySheetNames(doc, six(['E-201', 'Lighting'], ['E-202', '']), { where: 'file' });
  await settle();
  await settle();
  assert.deepEqual([...doc.pageLabels], ['E-201', 'E-202', '', '', '', '']);
  const plain = open({ file: 91 });
  await app.syncDocumentPageLabels(plain);
  assert.equal(plain.pageLabels ?? null, null);
  app.setSheetNamesOnScreen(false);
  const desktop = open({ file: 92, labels: ['A-1', '', '', '', '', ''] });
  await app.syncDocumentPageLabels(desktop);
  assert.equal(desktop.pageLabels, undefined, 'the desktop is left as it was');
});

test('who reads which answer: only lists on screen read the shown names; what is written reads the PDF', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const sources = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(dir, root), { withFileTypes: true })) {
      if (entry.isDirectory()) { if (entry.name !== 'vendor') walk(`${dir}${entry.name}/`); continue; }
      if (!/\.(?:js|jsx|ts)$/u.test(entry.name) || /\.test\./u.test(entry.name)) continue;
      sources.set(`${dir}${entry.name}`, readFileSync(new URL(`${dir}${entry.name}`, root), 'utf8'));
    }
  };
  walk('');
  const using = (pattern) => [...sources].filter(([, text]) => pattern.test(text)).map(([file]) => file).sort();
  // The names shown on a tablet: lists on screen, the naming flow, the test hook. Nothing else.
  assert.deepEqual(using(/\b(?:shownPageLabels|sheetTitlesOfDocument|documentSheetNames)\b/u), [
    'core/test-hooks.js',                    // read-only hook for the device steps
    'sets/sheet-name.js',                    // the one lookup of the lists on screen (a report asks with written: true)
    'sets/sheet-names-app.js',
    'sets/sheet-naming-flow.js',             // the review list's starting rows
    'solid/components/CommandPalette.jsx',   // page rows of the palette
    'solid/components/GoToSheet.jsx',        // Go to Sheet
    'solid/components/NavigationBar.jsx',    // the page field
    'ui/panels/annotations-list.js',         // the Markups List on screen
  ]);
  // The lookup gives the shown names unless asked for the written ones: only what
  // is on screen asks it that way. The Issues list asks it directly; the tablet's
  // sheet chip, sheet index, recents and the Markups pane's sheet headers ask
  // through the sheet index store, which follows the names' revision.
  const unwritten = /sheetNamerForDocument\((?![^\n]*written: true)/u;
  assert.deepEqual(using(unwritten).filter((file) => file !== 'sets/sheet-name.js'), [
    'solid/components/field/IssuesDialog.jsx',
    'solid/stores/sheetIndexStore.js',
  ]);
  assert.deepEqual(using(/\bsheetNamerOf\b/u), [
    'core/test-hooks.js',                              // read-only hook for the device steps
    'solid/components/FindResults.jsx',                // the find results list
    'solid/components/NavigationBar.jsx',              // the sheet chip
    'solid/components/tablet/TabletMarkupsPane.jsx',   // the Markups pane's sheet headers
    'solid/components/tablet/TabletSheetIndex.jsx',    // the sheet index
    'solid/stores/sheetIndexStore.js',                 // and its recents
  ]);
  const indexStore = sources.get('solid/stores/sheetIndexStore.js');
  assert.match(indexStore, /const shown = sheetNamesRevision\(\);/u);
  assert.match(indexStore, /entry\.shown !== shown/u);
  // The drawing's field of shown numbers is filled here and read by the tablet Markups pane only.
  assert.deepEqual(using(/\b(?:doc|d|activeDoc)\.pageLabels\b/u), ['sets/sheet-names-app.js', 'solid/components/tablet/TabletMarkupsPane.jsx']);
  // Nothing lays names over PDF.js: getPageLabels is never replaced.
  assert.deepEqual(using(/getPageLabels\s*=[^=]/u), []);
  // What is written or leaves the app asks for the PDF's labels.
  assert.match(sources.get('annotations/stamps.js'), /const labels = await filePageLabels\(doc\);/u);
  assert.match(sources.get('solid/components/left-panel/panels/AnnotationsPanel.jsx'), /pageLabel: annotation => fileLabel\(annotation\.page\)/u);
  assert.doesNotMatch(sources.get('solid/components/left-panel/panels/AnnotationsPanel.jsx'), /markupPageLabel\(/u);
  assert.match(sources.get('annotations/punch-report-app.js'), /sheetNamerForDocument\(doc, [^\n]*\{ written: true \}\)/u);
  assert.match(sources.get('pdf/page-labels-app.js'), /labels = await filePageLabels\(doc\)/u);
  // The saver writes the labels applied into the PDF and nothing of what is only shown.
  const saver = sources.get('pdf/saver.js');
  assert.match(saver, /writePageLabelsIfChanged\(pdfDocLib, activeDoc\.pageLabelEdit\)/u);
  assert.doesNotMatch(saver, /shownPageLabels|documentSheetNames|sheetTitlesOfDocument|\.pageLabels\b|_sheetNamesDevice/u);
});
