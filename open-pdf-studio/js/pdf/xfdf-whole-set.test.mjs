// XFDF export and import cover the whole document (annotations/xfdf.js),
// also on a large set whose pages are read when shown: the export reads the
// pages left first (their annotation dictionaries, not their content), the
// import lands on any page, read or not, and a repeat import adds nothing
// twice wherever its markups are. Clear All Markups and Clear Page Markups
// (annotations/clear-markups.js) use the same read: a page not shown yet is
// cleared too.
//
// The real loader page reads over a range source, the real pdf-lib worker
// (run in this process behind a stand-in Worker) and the real saver, on a
// synthetic drawing set of heavy pages.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  './pdf-lib-session.js', './range-document.js', './own-catalog.js', './markup-columns.js',
  '../annotations/durable-markup-id.js', './loader/markup-id-claims.js',
] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { installXmlParser, xfdfElements } = await import('../annotations/xfdf-dom.testhulp.mjs');
installXmlParser();

// The pdf-lib worker, run here: each Worker a fresh instance of the module.
// `sent` counts the file bytes each worker was given.
const sent = [];
let instance = 0;
globalThis.Worker = class {
  constructor(url) {
    const scope = { onmessage: null, postMessage: (data) => setTimeout(() => this.onmessage?.({ data }), 0) };
    this.scope = scope;
    this.bytes = 0;
    sent.push(this);
    this.ready = (async () => {
      globalThis.self = scope;
      await import(`${new URL(url).href}?worker=${++instance}`);
    })();
  }
  postMessage(data) {
    if (data?.op === 'chunk') this.bytes += data.bytes.byteLength;
    if (data?.op === 'open' && data.bytes) this.bytes += data.bytes.byteLength;
    this.ready.then(() => { globalThis.self = this.scope; this.scope.onmessage({ data }); });
  }
  terminate() {}
};

const { state } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const X = await import('../annotations/xfdf.js');
const progress = await import('../solid/stores/printProgressStore.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

console.log = () => {};

const PAGES = 6;
const statuses = [];
let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
  updateStatusMessage: (text) => { statuses.push(String(text)); },
} };

function editorDoc(filePath, extra) {
  return {
    id: `xfdf-set-${Math.random()}`, filePath, fileName: filePath.split('/').pop(), currentPage: 1, scale: 1, viewMode: 'single',
    annotations: [], pageRotations: {}, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0,
    selectedAnnotations: [], _annotationLoadId: 0, _loadedAnnotationPages: new Set(), _annotationPagesReady: new Set(),
    _pagesNeedingColorUpdate: new Set(), ...extra,
  };
}

async function save(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  written = null;
  assert.equal(await savePDF(doc.filePath, { zonderHandtekeningVraag: true }), true, 'the save succeeded');
  return written;
}

/** A set of PAGES heavy pages (a content stream and an image each), no markups. */
async function blankSet() {
  const lib = await PDFDocument.create();
  for (let p = 1; p <= PAGES; p++) {
    const page = lib.addPage([800, 600]);
    const noise = new Uint8Array(150_000).map((_, i) => (i * 7919 + p * 104729) & 0xff);
    const image = lib.context.register(lib.context.stream(noise, {
      Type: 'XObject', Subtype: 'Image', Width: 300, Height: 500, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    page.node.Resources().set(PDFName.of('XObject'), lib.context.obj({ Im1: image }));
    page.node.set(PDFName.of('Contents'), lib.context.register(lib.context.stream(noise.slice(0, 120_000))));
  }
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

const base = { author: 'Site engineer', color: '#2563EB', strokeColor: '#2563EB' };
const pts = (...xy) => xy.map(([x, y]) => ({ x, y }));
/** Markups on every page, each named by its subject `p<page>-<kind>`. */
function markups() {
  const out = [];
  for (let p = 1; p <= PAGES; p++) {
    const make = (kind, props) => out.push(createAnnotation({ ...base, page: p, subject: `p${p}-${kind}`, ...props }));
    make('box', { type: 'box', x: 40.25 + p, y: 40.5, width: 120.125, height: 60.75 });
    make('line', { type: 'line', startX: 60.5, startY: 200.25 + p, endX: 260.75, endY: 210.125 });
    make('polyline', { type: 'polyline', points: pts([300.5, 100.25], [400.125 + p, 100.25], [400.125, 180.75]) });
    make('length', { type: 'measureDistance', startX: 100.5, startY: 320.25, endX: 500.75 + p, endY: 320.25 });
    if (p % 2) make('perimeter', { type: 'measurePerimeter', points: pts([500.5, 400.25], [700.75, 400.25], [700.75, 520.125 + p]) });
    // Kinds XFDF carries with their own values: an arc, an angle and a count.
    make('arc', { type: 'arc', centerX: 150.5 + p, centerY: 450.25, radius: 40.125, startAngle: 0.25, endAngle: 1.75, lineWidth: 1 });
    make('angle', { type: 'measureAngle', point1: { x: 80.5 + p, y: 20.25 }, vertex: { x: 0.5 + p, y: 100.25 }, point2: { x: 160.5 + p, y: 100.25 },
      arcRadius: 30, measureValue: 45, measureText: '45.0\u00B0', lineWidth: 1 });
    make('count', { type: 'count', x: 600.5 + p, y: 300.25, number: p, categoryId: 'cat-1', markerStyle: 'dot', color: '#e11d48', strokeColor: '#e11d48' });
  }
  return out;
}

/** The set with its markups saved by the editor: { bytes, saved: [{ id, page, subject, type }] }. */
async function markedSet(filePath) {
  const blank = await blankSet();
  L.setCachedPdfBytes(filePath, blank);
  const doc = editorDoc(filePath, { pdfDoc: { numPages: PAGES } });
  doc.annotations = markups();
  for (let p = 1; p <= PAGES; p++) { doc._loadedAnnotationPages.add(p); doc._annotationPagesReady.add(p); }
  const bytes = await save(doc);
  const saved = doc.annotations.map((a) => ({ id: a.id, page: a.page, subject: a.subject, type: a.type }));
  state.documents = [];
  L.setCachedPdfBytes(filePath, undefined);
  return { blank, bytes, saved };
}

/**
 * `bytes` open as loadPDF opens a large file: no bytes in the page, a range
 * source, pages read when shown. Only page 1 is read. `reads.bytes` counts
 * what the range source was asked for, `renders` what PDF.js drew.
 */
async function openByRange(t, bytes, filePath) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const drawn = [];
  const getPage = pdf.getPage.bind(pdf);
  pdf.getPage = async (p) => {
    const page = await getPage(p);
    if (!page.__watched) {
      for (const name of ['render', 'getOperatorList', 'getTextContent']) {
        const real = page[name].bind(page);
        page[name] = (...args) => { drawn.push(`${name} ${p}`); return real(...args); };
      }
      page.__watched = true;
    }
    return page;
  };
  const reads = { bytes: 0 };
  const rangeSource = { length: bytes.length, read: async (a, b) => { reads.bytes += Math.min(b, bytes.length) - a; return bytes.slice(a, b); } };
  L.setCachedPdfBytes(filePath, undefined);
  state.documents = [editorDoc(filePath, { pdfDoc: pdf, _largeOpen: true, _deferSharedPdfLib: true, _rangeSource: rangeSource })];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  t.after(async () => { doc._pdfLibSource?.session?.close({ now: true }); state.documents = []; await task.destroy(); });
  await L.ensureAnnotationsForPage(1, doc);
  assert.deepEqual([...doc._annotationPagesReady], [1], 'only page 1 was read');
  return { doc, reads, drawn, bytes };
}

const byId = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
const idPages = (annotations) => byId(annotations.map((a) => ({ id: a.id, page: a.page, subject: a.subject, type: a.type })));

test('an export with one page read: every page\'s markups, ids and pages exact, read by range without page content', async (t) => {
  const filePath = 'C:/set/xfdf-export.pdf';
  const { bytes, saved } = await markedSet(filePath);
  const { doc, reads, drawn } = await openByRange(t, bytes, filePath);
  sent.length = 0;

  // The markups in the model alone are those of the page read: what the export wrote before.
  const partial = xfdfElements(X.exportToXFDF(doc));
  assert.deepEqual(partial.map((e) => e.page), saved.filter((m) => m.page === 1).map(() => 1));

  const xml = await X.exportWholeDocumentToXFDF(doc);
  const elements = xfdfElements(xml);
  assert.deepEqual(byId(elements.map((e) => ({ id: e.name, page: e.page }))), byId(saved.map(({ id, page }) => ({ id, page }))),
    'every markup of every page, named by its id, on its page');
  assert.equal(elements.length, saved.length);
  assert.deepEqual(L.markupPagesState(doc), { loaded: PAGES, total: PAGES });
  assert.equal(progress.printProgressActive(), false, 'the progress toast is gone');
  // The pages were read from their annotation dictionaries: the worker got the
  // small file, the range source was asked for a fraction of the set, and
  // PDF.js drew no page and read no page's text.
  assert.ok(sent.every((w) => w.bytes < bytes.length / 5), 'no worker was given the whole file');
  assert.ok(reads.bytes < bytes.length / 5, `read ${reads.bytes} of ${bytes.length} bytes`);
  assert.deepEqual(drawn, [], 'no page rendered, no page content read');
  // Exact geometry in the file: a box's rect and a Length's ends as saved.
  const box = doc.annotations.find((a) => a.subject === 'p4-box');
  const el = elements.find((e) => e.name === box.id).el;
  assert.equal(el.getAttribute('rect'), `${box.x},${box.y},${box.x + box.width},${box.y + box.height}`);
  assert.equal(el.getAttribute('rect'), '44.25,40.5,164.375,101.25');
  const length = elements.find((e) => e.name === saved.find((m) => m.subject === 'p6-length').id).el;
  assert.equal(length.getAttribute('start'), '100.5,320.25');
  assert.equal(length.getAttribute('end'), '506.75,320.25');
});

test('the read of every page reports each page and stops at Cancel with nothing written', async (t) => {
  const filePath = 'C:/set/xfdf-cancel.pdf';
  const { bytes, saved } = await markedSet(filePath);
  const { doc } = await openByRange(t, bytes, filePath);

  // Cancelled after the third page became ready.
  const seen = [];
  const controller = new AbortController();
  const stopped = await L.readAllMarkups(doc, { signal: controller.signal,
    onProgress: (s) => { seen.push(s.loaded); if (s.loaded === 3) controller.abort(); } });
  assert.deepEqual(seen, [2, 3]);
  assert.deepEqual(stopped, { complete: false, cancelled: true, loaded: 3, total: PAGES });
  assert.deepEqual([...doc._annotationPagesReady].sort(), [1, 2, 3], 'the pages read so far stay read');

  // The export's own Cancel (the button on the progress toast): no XML.
  statuses.length = 0;
  const exporting = X.exportWholeDocumentToXFDF(doc);
  while (!progress.printProgressActive()) await new Promise((r) => setTimeout(r, 0));
  // (The test i18n gives a message as written, without its numbers.)
  assert.equal(progress.printProgressLabel(), 'Reading markups: page {{loaded}} of {{total}}');
  const button = progress.printProgressActie();
  assert.equal(typeof button?.uitvoeren, 'function', 'the toast carries a Cancel button while the read runs');
  progress.sluitPrintProgress();
  button.uitvoeren();
  assert.equal(await exporting, undefined, 'a cancelled export writes nothing');
  assert.equal(progress.printProgressActive(), false);
  assert.deepEqual(statuses, ['Export cancelled: nothing was written.']);
  assert.ok(L.markupPagesState(doc).loaded < PAGES);

  // Two exports asked for at once share one read: each page is read once,
  // and both get the whole document.
  const asked = [];
  const getPage = doc.pdfDoc.getPage.bind(doc.pdfDoc);
  doc.pdfDoc.getPage = (p) => { asked.push(p); return getPage(p); };
  const [one, two] = await Promise.all([X.exportWholeDocumentToXFDF(doc), X.exportWholeDocumentToXFDF(doc)]);
  assert.equal(xfdfElements(one).length, saved.length);
  assert.equal(one, two);
  assert.equal(new Set(asked).size, asked.length, `no page read twice (${asked})`);
  // The pages that were left (page 4 was under way when Cancel came).
  assert.ok(asked.includes(5) && asked.includes(6) && asked.every((p) => p >= 4), `read ${asked}`);
  doc.pdfDoc.getPage = getPage;

  // Asked again, every page is read already.
  const done = await L.readAllMarkups(doc);
  assert.deepEqual(done, { complete: true, cancelled: false, loaded: PAGES, total: PAGES });
  assert.deepEqual(idPages(doc.annotations), byId(saved));
});

test('an import with one page read: markups land on every page with their ids, a save keeps them, a repeat adds nothing', async (t) => {
  const filePath = 'C:/set/xfdf-import-source.pdf';
  const { blank, bytes, saved } = await markedSet(filePath);
  const source = await openByRange(t, bytes, filePath);
  const xml = await X.exportWholeDocumentToXFDF(source.doc);
  const exact = new Map(source.doc.annotations.map((a) => [a.id, a]));

  // The same set without markups (a colleague's copy), one page read.
  const targetPath = 'C:/set/xfdf-import-target.pdf';
  const target = await openByRange(t, blank, targetPath);
  statuses.length = 0;
  const first = await X.importXFDFIntoWholeDocument(xml, target.doc);
  assert.deepEqual(first, { added: saved.length, alreadyThere: 0, offPage: 0 });
  assert.equal(statuses.at(-1), 'Imported {{count}} annotations from XFDF');
  assert.deepEqual(L.markupPagesState(target.doc), { loaded: PAGES, total: PAGES }, 'every page is read: a save writes each whole');
  assert.deepEqual(idPages(target.doc.annotations), byId(saved), 'ids, pages, subjects and types exact');
  for (const a of target.doc.annotations) {
    const from = exact.get(a.id);
    for (const key of ['x', 'y', 'width', 'height', 'startX', 'startY', 'endX', 'endY',
      'centerX', 'centerY', 'radius', 'startAngle', 'endAngle', 'arcRadius', 'measureValue', 'number', 'categoryId', 'markerStyle']) {
      if (from[key] !== undefined) assert.ok(Object.is(a[key], from[key]), `${a.subject}: ${key} ${a[key]} is ${from[key]}`);
    }
    for (const key of ['point1', 'vertex', 'point2']) {
      if (from[key]) assert.deepEqual([a[key].x, a[key].y], [from[key].x, from[key].y], `${a.subject}: ${key}`);
    }
    if (from.type === 'measureAngle') assert.equal(a.measureText, from.measureText, `${a.subject}: the measured text`);
    if (from.points) assert.deepEqual(a.points.map(({ x, y }) => [x, y]), from.points.map(({ x, y }) => [x, y]), `${a.subject}: points`);
  }
  // Known values, as drawn on page 5 and read back from the saved set.
  const on5 = (kind) => target.doc.annotations.find((m) => m.subject === `p5-${kind}`);
  assert.deepEqual([on5('arc').type, on5('arc').centerX, on5('arc').centerY, on5('arc').radius, on5('arc').startAngle, on5('arc').endAngle],
    ['arc', 155.5, 450.25, 40.125, 0.25, 1.75]);
  assert.deepEqual([on5('count').x, on5('count').y, on5('count').number], [605.5, 300.25, 5]);
  assert.deepEqual([on5('angle').vertex.x, on5('angle').vertex.y, on5('angle').measureText], [5.5, 100.25, '45.0\u00B0']);
  assert.ok(Math.abs(on5('angle').measureValue - 45) < 1e-9);
  assert.deepEqual(target.drawn, [], 'no page rendered for the import');

  // A repeat import: every markup is found, on whatever page it is.
  const again = await X.importXFDFIntoWholeDocument(xml, target.doc);
  assert.deepEqual(again, { added: 0, alreadyThere: saved.length, offPage: 0 });
  assert.equal(statuses.at(-1), 'All {{count}} annotations in the XFDF are already in the drawing');
  assert.equal(target.doc.annotations.length, saved.length);

  // The save writes every page (the whole file here), and a fresh read of it has the same ids on the same pages.
  L.setCachedPdfBytes(targetPath, blank);
  const out = await save(target.doc);
  const reread = await openByRange(t, out, 'C:/set/xfdf-import-saved.pdf');
  await L.readAllMarkups(reread.doc);
  assert.deepEqual(idPages(reread.doc.annotations), byId(saved));
});

test('a repeat import into the set that already holds the markups on pages not read yet adds nothing', async (t) => {
  const filePath = 'C:/set/xfdf-repeat.pdf';
  const { bytes, saved } = await markedSet(filePath);
  const first = await openByRange(t, bytes, filePath);
  const xml = await X.exportWholeDocumentToXFDF(first.doc);

  // Opened again, one page read: the markups of pages 2 to 6 are in the file only.
  const again = await openByRange(t, bytes, 'C:/set/xfdf-repeat-2.pdf');
  assert.equal(again.doc.annotations.length, saved.filter((m) => m.page === 1).length);
  const result = await X.importXFDFIntoWholeDocument(xml, again.doc);
  assert.deepEqual(result, { added: 0, alreadyThere: saved.length, offPage: 0 });
  assert.deepEqual(idPages(again.doc.annotations), byId(saved), 'each markup once, under its id, on its page');

  // A markup for a page the drawing does not have is not added anywhere.
  const longer = xml.replace('</annots>', `<square page="${PAGES}" rect="1,1,9,9" name="beyond-1"><contents>x</contents></square></annots>`);
  const off = await X.importXFDFIntoWholeDocument(longer, again.doc);
  assert.deepEqual(off, { added: 0, alreadyThere: saved.length, offPage: 1 });
  assert.equal(statuses.at(-1), 'All {{count}} annotations in the XFDF are already in the drawing'
    + '; {{count}} skipped: their page is not in this drawing');
  assert.equal(again.doc.annotations.some((a) => a.id === 'beyond-1'), false);
});

test('an import stops when another drawing came to the front during the read, and an XFDF that is none reads no page', async (t) => {
  const filePath = 'C:/set/xfdf-front.pdf';
  const { blank, bytes } = await markedSet(filePath);
  const source = await openByRange(t, bytes, filePath);
  const xml = await X.exportWholeDocumentToXFDF(source.doc);
  const target = await openByRange(t, blank, 'C:/set/xfdf-front-target.pdf');

  // No <annots>: the user is told, no page is read.
  assert.equal(await X.importXFDFIntoWholeDocument('<?xml version="1.0"?><xfdf></xfdf>', target.doc), undefined);
  assert.deepEqual(L.markupPagesState(target.doc), { loaded: 1, total: PAGES });

  // Another drawing in front once the read is done.
  const other = editorDoc('C:/set/other.pdf', { pdfDoc: { numPages: 1 } });
  const importing = X.importXFDFIntoWholeDocument(xml, target.doc);
  state.documents.push(other);
  state.activeDocumentIndex = 1;
  statuses.length = 0;
  assert.equal(await importing, undefined);
  assert.equal(statuses.at(-1), 'Import stopped: another drawing is in front now. Nothing was added.');
  assert.equal(target.doc.annotations.length, 0);
  assert.equal(state.documents[1].annotations.length, 0, 'nothing went into the drawing in front');
});

test('a smaller file still reading its pages in the background: the whole-document read waits for that read', async (t) => {
  // A PDF.js stand-in whose pages answer after a moment, with no markups.
  const pdf = { numPages: 25, asked: [],
    getPage(p) {
      this.asked.push(p);
      return new Promise((resolve) => setTimeout(() => resolve({ pageNumber: p, getViewport: () => ({ width: 100, height: 100 }),
        getAnnotations: async () => [] }), 2));
    } };
  state.documents = [editorDoc('C:/set/small.pdf', { pdfDoc: pdf })];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  t.after(() => { state.documents = []; });
  // As loadPDF starts it: batches of ten pages, each marked as taken before it is read.
  const background = L.loadExistingAnnotations(doc);
  L.noteBackgroundMarkupRead(doc, background);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(doc._loadedAnnotationPages.size > 0 && doc._annotationPagesReady.size < 25, 'the background read is under way');
  const seen = [];
  const result = await L.readAllMarkups(doc, { onProgress: (s) => seen.push(s.loaded) });
  assert.deepEqual(result, { complete: true, cancelled: false, loaded: 25, total: 25 });
  assert.deepEqual([...new Set(pdf.asked)].length, pdf.asked.length, 'no page was read a second time');
  // Cancelled while it waits: not complete, and the background read goes on.
  const again = editorDoc('C:/set/small-2.pdf', { pdfDoc: { ...pdf, asked: [] } });
  state.documents = [again];
  const doc2 = state.documents[0];
  const background2 = L.loadExistingAnnotations(doc2);
  L.noteBackgroundMarkupRead(doc2, background2);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 3);
  const stopped = await L.readAllMarkups(doc2, { signal: controller.signal });
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.complete, false);
  await background2;
  assert.equal(doc2._annotationPagesReady.size, 25);
});

// ─── Clear All Markups and Clear Page Markups (the Edit menu commands) ───

await import('../solid/commands/edit.js');
const { getCommand } = await import('../solid/commands/registry.js');
const { undo, redo } = await import('../core/undo-manager.js');
const turn = () => new Promise((r) => setTimeout(r, 0));

/** Run command `id` with the question answered `yes`; resolves to the questions asked. */
async function runAsked(id, yes = true, onAsk = () => {}) {
  const asked = [];
  const before = globalThis.window.__TAURI__;
  globalThis.window.__TAURI__ = { ...before, dialog: { ask: async (message) => { asked.push(message); onAsk(); return yes; } } };
  try { await getCommand(id).run(); } finally { globalThis.window.__TAURI__ = before; }
  return asked;
}

test('Clear All Markups with one page read clears every page, in one undo step', async (t) => {
  const { bytes, saved } = await markedSet('C:/set/clear-all.pdf');
  const { doc, drawn } = await openByRange(t, bytes, 'C:/set/clear-all-open.pdf');
  let atQuestion = null;
  const asked = await runAsked('edit.clearAll', true, () => { atQuestion = L.markupPagesState(doc).loaded; });
  assert.equal(asked.length, 1);
  assert.equal(atQuestion, 1, 'the question comes before the read');
  assert.equal(doc.annotations.length, 0);
  assert.deepEqual(L.markupPagesState(doc), { loaded: PAGES, total: PAGES }, 'no page is left to bring its markups back');
  assert.equal(progress.printProgressActive(), false);
  assert.deepEqual(drawn, [], 'no page rendered for the clear');
  assert.equal(doc.undoStack.length, 1);
  await undo();
  assert.deepEqual(idPages(doc.annotations), byId(saved), 'one undo brings back every page');
  await redo();
  assert.equal(doc.annotations.length, 0);
});

test('Clear All Markups finds markups on pages not read yet when the pages read have none, and asks nothing on an empty drawing', async (t) => {
  const { blank, bytes, saved } = await markedSet('C:/set/clear-later.pdf');
  const { doc } = await openByRange(t, bytes, 'C:/set/clear-later-open.pdf');
  doc.annotations = [];
  assert.equal((await runAsked('edit.clearAll')).length, 1, 'asked, though the model is empty');
  assert.equal(doc.annotations.length, 0);
  await undo();
  assert.equal(doc.annotations.length, saved.filter((m) => m.page !== 1).length);

  const empty = await openByRange(t, blank, 'C:/set/clear-empty.pdf');
  await L.readAllMarkups(empty.doc);
  assert.equal((await runAsked('edit.clearAll')).length, 0);
});

test('Clear All Markups answered No reads and changes nothing', async (t) => {
  const { bytes } = await markedSet('C:/set/clear-no.pdf');
  const { doc } = await openByRange(t, bytes, 'C:/set/clear-no-open.pdf');
  const count = doc.annotations.length;
  await runAsked('edit.clearAll', false);
  assert.equal(doc.annotations.length, count);
  assert.equal(L.markupPagesState(doc).loaded, 1);
});

test('Clear All Markups cancelled during the read clears nothing and says so', async (t) => {
  const { bytes } = await markedSet('C:/set/clear-cancel.pdf');
  const { doc } = await openByRange(t, bytes, 'C:/set/clear-cancel-open.pdf');
  const first = doc.annotations.map((a) => a.id);
  statuses.length = 0;
  let over = false;
  const clearing = runAsked('edit.clearAll').finally(() => { over = true; });
  while (!progress.printProgressActive() && !over) await turn();
  assert.equal(over, false, 'the read runs with its toast');
  const button = progress.printProgressActie();
  progress.sluitPrintProgress();
  button.uitvoeren();
  await clearing;
  assert.ok(first.every((id) => doc.annotations.some((a) => a.id === id)), 'the markups are still there');
  assert.equal(doc.undoStack.length, 0);
  assert.deepEqual(statuses, ['Clear cancelled: nothing was cleared.']);
});

test('Clear All Markups with a page that cannot be read clears nothing and says so', async (t) => {
  const { bytes } = await markedSet('C:/set/clear-unread.pdf');
  const { doc } = await openByRange(t, bytes, 'C:/set/clear-unread-open.pdf');
  // The page never becomes ready, as after a failed read of its markup data.
  const ready = doc._annotationPagesReady, add = ready.add.bind(ready);
  ready.add = (p) => (p === 4 ? ready : add(p));
  await runAsked('edit.clearAll');
  assert.ok(doc.annotations.length > 0);
  assert.equal(doc.undoStack.length, 0);
  assert.equal(progress.printProgressError(), true);
  assert.equal(progress.printProgressLabel(), 'The markups of {{count}} pages could not be read. Nothing was cleared.');
  progress.sluitPrintProgress();
});

test('Clear All Markups stops when another drawing came to the front during the read', async (t) => {
  const { bytes } = await markedSet('C:/set/clear-switch.pdf');
  const { doc } = await openByRange(t, bytes, 'C:/set/clear-switch-open.pdf');
  state.documents.push(editorDoc('C:/set/other.pdf', { pdfDoc: { numPages: 1 }, annotations: [createAnnotation({ type: 'box', page: 1, x: 1, y: 1, width: 5, height: 5, ...base })] }));
  const other = state.documents[1];
  statuses.length = 0;
  await runAsked('edit.clearAll', true, () => { setTimeout(() => { state.activeDocumentIndex = 1; }, 0); });
  assert.ok(doc.annotations.length > 0, 'the drawing asked for keeps its markups');
  assert.equal(other.annotations.length, 1, 'so does the one in front');
  assert.equal(doc.undoStack.length + other.undoStack.length, 0);
  assert.ok(statuses.includes('Clear stopped: another drawing is in front now. Nothing was cleared.'));
});

test('Clear Page Markups on a page not read yet clears that page only', async (t) => {
  const { bytes, saved } = await markedSet('C:/set/clear-page.pdf');
  const { doc } = await openByRange(t, bytes, 'C:/set/clear-page-open.pdf');
  doc.currentPage = 3;
  await runAsked('edit.clearPage');
  assert.deepEqual([...doc._annotationPagesReady].sort(), [1, 3], 'only the page itself was read');
  assert.equal(doc.annotations.some((a) => a.page === 3), false);
  assert.equal(doc.annotations.length, saved.filter((m) => m.page === 1).length);
  await undo();
  assert.equal(doc.annotations.filter((a) => a.page === 3).length, saved.filter((m) => m.page === 3).length);
});
