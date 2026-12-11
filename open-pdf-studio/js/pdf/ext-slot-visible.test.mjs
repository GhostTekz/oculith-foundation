// A markup of the external editor that PDFium can find only by its place in
// /Annots (no /NM, or an /NM another markup of the file has too) is drawn
// from its own appearance by the page render, and the canvas leaves it out
// (ap-render-state.js). A save may move it in /Annots (the editor's own
// markups are written again at the end), so after a save that place no
// longer counts and the editor draws the markup itself. On the tablet the
// page render is PDFium as WebAssembly, which shows only what it is told by
// /NM or by place: the markup was told to nobody, while the canvas still
// counted it as in the page render. Neither drew it until a reopen, and a
// user who thinks it gone draws it again.
//
// The real loader page read and the real saver on synthetic PDF bytes, the
// page render's choice as the renderer makes it, and what each engine draws
// worked out from the file it reads. After every step each markup is drawn
// exactly once: by the page render or by the canvas, never by neither and
// never by both (commit 8264901, 'doubled text'). Generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFString, PDFArray, PDFDict } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
  // The file version the page read describes (ap-render-state.js: a place in /Annots counts for it only).
  './source-render-revision.js',
] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { state } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const ap = await import('./ap-render-state.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const N = (s) => PDFName.of(s);
const S = (s) => PDFString.of(s);
const DUP = 'QQQQQQQQQQQQQQQQ';
const pauze = () => new Promise((r) => setTimeout(r, 40));

// Each markup has a /Rect of its own; the external editor's never move here,
// so a /Rect names them in any version of the file.
const RECTS = {
  X: [100, 100, 160, 160], // no /NM: found by its place
  Y1: [200, 100, 260, 160], // the same /NM as Y2: by place
  Y2: [300, 100, 360, 160],
  Z: [400, 100, 460, 160], // a /NM of its own
};
const OWN = [100, 400, 200, 480];
const rectKey = (r) => r.map((v) => Math.round(v)).join(',');
const NAME_BY_RECT = new Map(Object.entries(RECTS).map(([k, r]) => [rectKey(r), k]));

/**
 * One sheet. /Annots: the editor's own rectangle G first (a save writes it
 * again at the end of the list, so the markups after it move up one place),
 * then the external editor's X, Y1, Y2 and Z, each with its own appearance.
 */
async function sheet({ ownFirst = true } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const appearance = () => ({ N: ctx.register(ctx.stream('q 1 0 0 RG 2 w 1 1 58 58 re S Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 60] })) });
  const ext = (k, nm) => ({ Type: 'Annot', Subtype: 'Square', Rect: RECTS[k], C: [1, 0, 0], FillOpacity: 0.5,
    Contents: S(''), AP: appearance(), ...(nm ? { NM: S(nm) } : {}) });
  const own = { Type: 'Annot', Subtype: 'Square', Rect: OWN, C: [0, 0, 1], NM: S('own-rectangle-g'), Contents: S(''),
    OPS_Subtype: S('rectangle') };
  const theirs = [ext('X'), ext('Y1', DUP), ext('Y2', DUP), ext('Z', 'ZZZZZZZZZZZZZZZA')];
  const annots = ownFirst ? [own, ...theirs] : [...theirs, own];
  page.node.set(N('Annots'), ctx.obj(annots.map((a) => ctx.register(ctx.obj(a)))));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

function editorDoc(filePath, pdf) {
  return {
    id: `slot-${Math.random()}`, filePath, pdfDoc: pdf, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    pageRotations: {}, pageScales: {}, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0,
    selectedAnnotations: [], measureScale: null, _annotationLoadId: 0, _loadedAnnotationPages: new Set(),
    _annotationPagesReady: new Set(), _pagesNeedingColorUpdate: new Set(),
  };
}

/** The file opened as the editor opens it; every model named by the markup it was read from. */
async function open(t, bytes, filePath, { rangeToken = null } = {}) {
  L.setCachedPdfBytes(filePath, bytes);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  state.documents = [editorDoc(filePath, pdf)];
  state.activeDocumentIndex = 0;
  state.preferences.originalMarkupAppearance = true;
  invalidateScaleRegionCache();
  const doc = state.documents[0];
  if (rangeToken) doc._rangeSource = H.bytesSource(bytes, rangeToken);
  t.after(async () => { L.setCachedPdfBytes(filePath, undefined); state.documents = []; await task.destroy(); });
  await L.ensureAnnotationsForPage(1, doc);
  await pauze();
  const names = new Map();
  for (const m of doc.annotations) {
    const name = m.extBron ? NAME_BY_RECT.get(rectKey(m.extBron.rect.split(/[\s,]+/).map(Number))) : 'G';
    assert.ok(name, `model ${m.id} is one of the sheet's markups`);
    names.set(m.id, name);
  }
  assert.deepEqual([...names.values()].sort(), ['G', 'X', 'Y1', 'Y2', 'Z']);
  return { doc, names };
}

/** The page's markups in the file at `bytes`, in /Annots order: [{ name, nm }]. */
async function annotsOf(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  return lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => {
    const d = lib.context.lookup(ref);
    assert.ok(d instanceof PDFDict);
    const rect = d.lookup(N('Rect'), PDFArray).asArray().map((v) => v.asNumber());
    const own = d.keys().some((k) => k.asString().startsWith('/OPS_'));
    const nm = d.lookup(N('NM'))?.decodeText?.() || '';
    return { name: own ? 'G' : NAME_BY_RECT.get(rectKey(rect)), nm };
  });
}

/**
 * One render of page 1 as the renderer makes it, with `engine` 'pdfium' (the
 * tablet: PDFium as WebAssembly over `fileBytes`, the file it reads) or
 * 'pdfjs' (PDF.js over the open document; also what draws when PDFium fails
 * for a render). Returns how often each markup is on the page: in the page
 * render plus on the canvas.
 */
async function drawn(doc, names, fileBytes, engine, { rasterizerChosen = engine === 'pdfium' } = {}) {
  await pauze();
  // renderer.js _webRasterizer: the engine is chosen before the render's /AP options.
  ap.apPdfiumWeb(doc, rasterizerChosen);
  const page = await doc.pdfDoc.getPage(1);
  const renderParams = await ap.apRenderOpties(page);
  const inRender = [];
  if (renderParams.annotationMode === 1) {
    if (engine === 'pdfium') {
      // pdfium-web-worker.js zetAnnotatieZichtbaarheid: by place or by /NM.
      const show = ap.apToonVoorPagina(doc, 1);
      const plekken = new Set(show?.plekken || []);
      const nms = new Set(show?.nms || []);
      (await annotsOf(fileBytes)).forEach((a, i) => { if (plekken.has(i) || nms.has(a.nm)) inRender.push(a.name); });
    } else {
      // PDF.js draws every annotation of the page but annotationStorage.modifiedIds.
      const skip = doc.pdfDoc.annotationStorage.modifiedIds.ids;
      for (const a of await page.getAnnotations()) {
        if (skip.has(a.id)) continue;
        inRender.push(NAME_BY_RECT.get(rectKey(a.rect)) || 'G');
      }
    }
  }
  ap.apRenderKlaar(page, true);
  const leftOut = ap.apInBitmap(doc, 1);
  const count = Object.fromEntries(['G', 'X', 'Y1', 'Y2', 'Z'].map((k) => [k, 0]));
  for (const k of inRender) count[k]++;
  for (const m of doc.annotations) if (m.page === 1 && !m.hidden && !leftOut.has(m.id)) count[names.get(m.id)]++;
  return count;
}

const ONCE = { G: 1, X: 1, Y1: 1, Y2: 1, Z: 1 };

async function assertOnce(doc, names, fileBytes, why) {
  for (const engine of ['pdfium', 'pdfjs']) {
    assert.deepEqual(await drawn(doc, names, fileBytes, engine), ONCE, `${why}, ${engine}`);
  }
  // PDFium chosen, but PDF.js drew this render (the worker failed it).
  assert.deepEqual(await drawn(doc, names, fileBytes, 'pdfjs', { rasterizerChosen: true }), ONCE, `${why}, PDF.js in place of PDFium`);
}

/** A save as the route writes it; the file after it. */
async function save(doc, bytes, route, tag) {
  let saved = null;
  const refuse = () => { throw new Error(`the ${route} save took another route`); };
  state.preferences.incrementalSave = route === 'appended';
  globalThis.__saverTest = { impl: {
    nativePathAccess: () => route === 'appended',
    writeBinaryFileAtomic: route === 'whole' ? (_p, data) => { saved = new Uint8Array(data); return true; } : refuse,
    writeBinaryFile: refuse,
    appendBinaryFileAtomic: route === 'appended' ? (_p, base, increment) => { saved = H.concatBytes(base, increment); } : refuse,
    mobileDocumentAppend: route === 'range' ? async (_uri, _token, increment) => {
      saved = H.concatBytes(bytes, increment);
      return { file: `${tag}.pdf`, size: saved.length, token: tag, end: async () => {} };
    } : refuse,
  } };
  try {
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: route === 'range' }), true, `the ${route} save wrote`);
  } finally {
    globalThis.__saverTest = { impl: {} };
    state.preferences.incrementalSave = false;
  }
  assert.ok(saved);
  if (route === 'range') await moveToSaved(doc, saved, tag);
  return saved;
}

/**
 * After a save by range the tablet's document moves to the saved file as a
 * whole (saved-generation.js moveToSavedGeneration): its range source, a
 * PDF.js document of the new version, and pdf-lib reads that start again.
 * Its staged copy is served by the app, so here the move is made over the
 * saved bytes.
 */
const movedTasks = [];
test.after(async () => { for (const task of movedTasks) await task.destroy(); });

async function moveToSaved(doc, saved, tag) {
  doc._rangeSource = H.bytesSource(saved, `${tag}-saved`);
  doc._pdfLibSource = null;
  doc._sharedPdfLibDoc = null;
  doc._sharedPdfLibDocPromise = null;
  const task = pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false, verbosity: 0 });
  movedTasks.push(task);
  doc.pdfDoc = await task.promise;
}

for (const route of ['whole', 'appended', 'range']) {
  test(`${route} saves: a markup found by its place in /Annots is drawn once, never by neither layer`, async (t) => {
    const source = await sheet();
    const filePath = route === 'range' ? `content://provider/document/slot-${route}.pdf` : `C:/ext/slot-${route}.pdf`;
    const { doc, names } = await open(t, source, filePath, { rangeToken: route === 'range' ? `slot-${route}-read` : null });
    const byName = (k) => doc.annotations.find((m) => names.get(m.id) === k);
    assert.deepEqual(new Set(ap.gedelegeerd(doc).keys()), new Set(['X', 'Y1', 'Y2', 'Z'].map((k) => byName(k).id)));
    assert.deepEqual(ap.apToonVoorPagina(doc, 1), { nms: ['ZZZZZZZZZZZZZZZA'], plekken: [1, 2, 3] }, 'as opened: X, Y1 and Y2 by place');
    await assertOnce(doc, names, source, 'as opened');

    // The editor's own rectangle moved and saved: written again at the end
    // of /Annots, so X, Y1, Y2 and Z each move up one place.
    byName('G').x += 30;
    const first = await save(doc, source, route, `slot-${route}-1`);
    assert.deepEqual((await annotsOf(first)).map((a) => a.name), ['X', 'Y1', 'Y2', 'Z', 'G'], 'the save moved them in /Annots');
    await assertOnce(doc, names, first, 'after a save');

    // And again, with Z, the external editor's, recoloured (written again at its place).
    byName('G').y += 10;
    byName('Z').color = '#00ff00';
    byName('Z').strokeColor = '#00ff00';
    const second = await save(doc, first, route, `slot-${route}-2`);
    await assertOnce(doc, names, second, 'after a second save');

    // A save with nothing of the page changed.
    const third = await save(doc, second, route, `slot-${route}-3`);
    await assertOnce(doc, names, third, 'after a third save');
  });
}

test('a save that leaves the places as they were: still drawn once', async (t) => {
  const source = await sheet({ ownFirst: false });
  const { doc, names } = await open(t, source, 'C:/ext/slot-own-last.pdf');
  await assertOnce(doc, names, source, 'as opened');
  doc.annotations.find((m) => names.get(m.id) === 'G').x += 30;
  const saved = await save(doc, source, 'whole', 'slot-own-last');
  assert.deepEqual((await annotsOf(saved)).map((a) => a.name), ['X', 'Y1', 'Y2', 'Z', 'G']);
  await assertOnce(doc, names, saved, 'after a save');
});

test('a place counts only for the version of the file it was read from', async (t) => {
  const { beginSourceWrite } = await import('./source-render-revision.js');
  const source = await sheet();
  const filePath = 'C:/ext/slot-version.pdf';
  const { doc, names } = await open(t, source, filePath);
  ap.apPdfiumWeb(doc, true);
  await pauze();
  assert.deepEqual(ap.apToonVoorPagina(doc, 1)?.plekken, [1, 2, 3]);
  // The file is written again (a save), and a pdf-lib read of the new
  // version starts afterwards (another sheet, a reload from the saved
  // bytes): the places read from the version before do not count for it.
  beginSourceWrite(filePath)();
  doc._pdfLibBronRevisie = (await import('./source-render-revision.js')).sourceRenderRevision(filePath);
  await pauze();
  assert.equal(ap.apToonVoorPagina(doc, 1)?.plekken?.length ?? 0, 0, 'no place from the version before');
  assert.deepEqual(await drawn(doc, names, source, 'pdfium'), ONCE);
  // Moved to another path (a working copy): the same.
  doc.filePath = 'C:/ext/slot-version-copy.pdf';
  doc._pdfLibBronRevisie = 0;
  await pauze();
  assert.equal(ap.apToonVoorPagina(doc, 1)?.plekken?.length ?? 0, 0, 'no place from another file');
});

test('the renderer tells the /AP choice which engine draws the page', () => {
  const renderer = readFileSync(new URL('./renderer.js', import.meta.url), 'utf8');
  const body = /async function _webRasterizer\([\s\S]*?\n\}/u.exec(renderer)?.[0] || '';
  assert.match(body, /apPdfiumWeb\(doc, !!/u, '_webRasterizer marks the document with its engine');
});
