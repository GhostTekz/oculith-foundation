// A page read that starts while loadPDF is still opening the file.
//
// loadPDF sets doc.pdfDoc and only then resets what the document knows of
// its markups (doc.annotations, the pages read). Anything that reacts to
// doc.pdfDoc runs in that gap: a panel's store effect runs synchronously on
// the assignment and asks for the sheet's markups (ensureAnnotationsForPage).
// That read must not survive the reset: it would push the sheet's markups
// next to the ones the open reads itself, and every markup would be in the
// model twice (the second with an id derived from the first, `<id>-p1-1`),
// drawn twice, counted twice, and written as a second /Annot by the next save.
//
// The real loadPDF, the real page read and the real saver; generated PDFs:
// a text box and a line saved by the editor, and a FreeText and a line made
// by another program.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFArray, PDFDocument, PDFName, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
  './range-document.js', './file-range.js', './staged-range.js', './saved-generation.js', './own-catalog.js',
  './pdf-viewports.js', './markup-columns.js', '../core/document-name.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
  '../annotations/named-viewports.js', '../spaces/model.js', './saver/annotatie-lagen.js', './saver/bookmarks.js',
  './loader/markup-id-claims.js', '../annotations/durable-markup-id.js', './markup-id-page-order.js',
] } });
const legacyPdfjs = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
const pdfjsForNode = `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(legacyPdfjs)}; export const GlobalWorkerOptions = {};`)}`;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) { return s === 'pdfjs-dist' ? { url: ${JSON.stringify(pdfjsForNode)}, shortCircuit: true } : n(s, c); }`)}`);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
globalThis.CustomEvent ??= class { constructor(type) { this.type = type; } };
document.dispatchEvent ??= () => true;

const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const N = (s) => PDFName.of(s);
const S = (s) => PDFString.of(s);
const turns = (ms = 40) => new Promise((r) => setTimeout(r, ms));

/** One sheet; with `foreign`, a FreeText and a Line another program made. */
async function sheet({ foreign = false } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([792, 612]);
  doc.getInfoDict().set(N('Producer'), S('Plot Writer 7'));
  if (foreign) {
    const ctx = doc.context;
    page.node.set(N('Annots'), ctx.obj([
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [100, 400, 300, 450], F: 4,
        Contents: S('Panel LP-2'), DA: S('0 0 1 rg /Helv 12 Tf'), NM: S('their-text-1') })),
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Line', Rect: [100, 100, 400, 200], F: 4,
        L: [110, 110, 390, 190], C: [1, 0, 0], NM: S('their-line-1') })),
    ]));
  }
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

/** Every /Annot of sheet 1: its subtype, /NM, the editor's id key and /Rect. */
async function filed(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = lib.getPages()[0].node.lookup(N('Annots'), PDFArray)?.asArray() || [];
  return annots.map((ref) => {
    const dict = lib.context.lookup(ref);
    const text = (key) => dict.lookup(N(key))?.decodeText?.() ?? null;
    return { subtype: String(dict.get(N('Subtype'))), nm: text('NM'), id: text('OPS_MarkupIdV1'),
      rect: dict.lookup(N('Rect'), PDFArray).asArray().map((n) => Math.round(n.asNumber())) };
  });
}

function show(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

// A panel that follows the open drawing: its store effect runs on the
// assignment of doc.pdfDoc, inside loadPDF, and reads the sheet on screen.
function readOnPdfDoc(doc, reads) {
  let pdfDoc = doc.pdfDoc;
  Object.defineProperty(doc, 'pdfDoc', {
    configurable: true,
    enumerable: true,
    get: () => pdfDoc,
    set: (value) => {
      pdfDoc = value;
      // What the panel finds on the sheet once its read is done.
      if (value) reads.push(L.ensureAnnotationsForPage(doc.currentPage || 1, doc)
        .then(() => doc.annotations.filter((a) => a.page === 1).map((a) => a.id).sort()));
    },
  });
}

/** loadPDF as a computer opens the file; `early`: a read on the pdfDoc assignment. */
async function open(bytes, filePath, { early }) {
  const doc = show(createDocument(filePath));
  const reads = [];
  if (early) readOnPdfDoc(doc, reads);
  globalThis.__loaderTest = { impl: {
    // The first sheet on screen (renderer.js), then its markups read.
    setViewMode: async () => { L.notePagePainted(doc); await L.ensureAnnotationsForPage(1, doc); },
    showMessage: () => {},
    isMobile: () => false,
  } };
  const quiet = console.error;
  console.error = () => {};
  try {
    await L.loadPDF(filePath, 0, bytes.slice(), { exactScopeGranted: true });
  } finally { console.error = quiet; }
  await doc._catalogApplied;
  for (let i = 0; i < 200 && !doc._annotationPagesReady?.has(1); i++) await turns(25);
  // The early read and the background read, both done.
  await Promise.all(reads);
  await turns(200);
  if (early) assert.ok(reads.length > 0, 'the panel read the sheet while the file opened');
  return { doc, reads };
}

async function close(doc) {
  L.cancelAnnotationLoading(doc);
  doc._pdfLibSource?.session?.close({ now: true });
  try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
  state.documents = [];
  L.setCachedPdfBytes(doc.filePath, undefined);
}

/** Save in place; the file's bytes after it. */
async function save(doc) {
  let out = null;
  state.preferences.incrementalSave = true;
  globalThis.__saverTest = { impl: {
    nativePathAccess: () => true,
    writeBinaryFile: (_p, data) => { out = new Uint8Array(data); return true; },
    writeBinaryFileAtomic: (_p, data) => { out = new Uint8Array(data); return true; },
    appendBinaryFileAtomic: (_p, base, increment) => { out = H.concatBytes(base, increment); return true; },
  } };
  const errors = [];
  const quiet = console.error;
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    doc.modified = true;
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }, doc), true, `saved ${errors.join(' | ')}`);
  } finally { console.error = quiet; }
  assert.ok(out, 'the save wrote the file');
  return out;
}

const models = (doc) => doc.annotations.filter((a) => a.page === 1)
  .map((a) => ({ type: a.type, id: a.id, text: a.text ?? null })).sort((a, b) => a.id.localeCompare(b.id));

/** The editor's own text box and line on a sheet, saved once. */
async function ownSheet(early) {
  const { doc } = await open(await sheet(), 'C:/jobs/own-0.pdf', { early });
  doc.annotations.push(
    createAnnotation({ id: 'tag-1', type: 'textbox', page: 1, x: 100, y: 100, width: 200, height: 50, text: 'T-1',
      color: '#ff0000', strokeColor: '#ff0000' }),
    createAnnotation({ id: 'run-1', type: 'line', page: 1, startX: 100, startY: 300, endX: 400, endY: 350,
      color: '#0000ff', strokeColor: '#0000ff' }));
  const bytes = await save(doc);
  await close(doc);
  return bytes;
}

for (const early of [false, true]) {
  const when = early ? 'a panel reads the sheet while the file opens' : 'no read before the open';

  test(`the editor's text box and line, ${when}: one model per /Annot, one /Annot per markup through two saves`, async (t) => {
    t.after(() => { globalThis.__loaderTest = null; globalThis.__saverTest = null; });
    const first = await ownSheet(early);
    assert.deepEqual((await filed(first)).map((a) => [a.subtype, a.id]), [['/FreeText', 'tag-1'], ['/Line', 'run-1']]);

    const { doc: one } = await open(first, 'C:/jobs/own-1.pdf', { early });
    assert.deepEqual(models(one), [{ type: 'line', id: 'run-1', text: null }, { type: 'textbox', id: 'tag-1', text: 'T-1' }]);
    const second = await save(one);
    await close(one);
    assert.deepEqual((await filed(second)).map((a) => [a.subtype, a.id]), [['/FreeText', 'tag-1'], ['/Line', 'run-1']]);

    const { doc: two } = await open(second, 'C:/jobs/own-2.pdf', { early });
    assert.deepEqual(models(two), [{ type: 'line', id: 'run-1', text: null }, { type: 'textbox', id: 'tag-1', text: 'T-1' }]);
    const third = await save(two);
    await close(two);
    assert.deepEqual((await filed(third)).map((a) => [a.subtype, a.id]), [['/FreeText', 'tag-1'], ['/Line', 'run-1']]);
  });

  test(`the editor's text box moved after a reopen, ${when}: nothing stays behind`, async (t) => {
    t.after(() => { globalThis.__loaderTest = null; globalThis.__saverTest = null; });
    const first = await ownSheet(early);
    const { doc } = await open(first, 'C:/jobs/move-1.pdf', { early });
    const boxes = doc.annotations.filter((a) => a.type === 'textbox');
    assert.equal(boxes.length, 1, `one text box to drag: ${boxes.map((a) => a.id).join(', ')}`);
    // A drag commits the new place on the model.
    boxes[0].x += 250;
    boxes[0].y += 200;
    boxes[0].modifiedAt = new Date().toISOString();
    const moved = await save(doc);
    await close(doc);
    const texts = (await filed(moved)).filter((a) => a.subtype === '/FreeText');
    assert.equal(texts.length, 1, `one FreeText after the drag: ${JSON.stringify(texts)}`);
    // The model's 100..300 x 100..150 (y down on a 612 pt sheet) moved by 250, 200.
    assert.deepEqual(texts[0].rect, [350, 262, 550, 312]);

    const { doc: again } = await open(moved, 'C:/jobs/move-2.pdf', { early });
    const after = again.annotations.filter((a) => a.type === 'textbox');
    assert.deepEqual(after.map((a) => [a.id, a.x, a.y]), [['tag-1', 350, 300]]);
    await close(again);
  });

  test(`another program's FreeText and line, ${when}: read once, saved once, twice`, async (t) => {
    t.after(() => { globalThis.__loaderTest = null; globalThis.__saverTest = null; });
    const source = await sheet({ foreign: true });
    const { doc: one } = await open(source, 'C:/jobs/theirs-1.pdf', { early });
    assert.deepEqual(models(one), [
      { type: 'line', id: 'their-line-1', text: null },
      { type: 'textbox', id: 'their-text-1', text: 'Panel LP-2' },
    ]);
    const first = await save(one);
    await close(one);
    assert.deepEqual((await filed(first)).map((a) => [a.subtype, a.nm]), [['/FreeText', 'their-text-1'], ['/Line', 'their-line-1']]);

    const { doc: two } = await open(first, 'C:/jobs/theirs-2.pdf', { early });
    assert.equal(models(two).length, 2, JSON.stringify(models(two)));
    const second = await save(two);
    await close(two);
    assert.deepEqual((await filed(second)).map((a) => [a.subtype, a.nm]), [['/FreeText', 'their-text-1'], ['/Line', 'their-line-1']]);
  });
}

test('a read that started before the open\'s reset gives its caller the sheet as opened', async (t) => {
  t.after(() => { globalThis.__loaderTest = null; globalThis.__saverTest = null; });
  const source = await sheet({ foreign: true });
  const { doc, reads } = await open(source, 'C:/jobs/caller.pdf', { early: true });
  // The panel's read was made void by the open's reset: it resolved only
  // once the sheet's markups, read again, were in the model.
  assert.deepEqual(await reads[0], ['their-line-1', 'their-text-1']);
  assert.ok(doc._annotationPagesReady.has(1));
  await close(doc);
});
