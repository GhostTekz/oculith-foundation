// An unedited markup of the external editor is drawn from its own appearance
// by the page render, which PDFium (native, and as WebAssembly on the tablet
// and in the browser) is told by /NM, or by place in /Annots where the /NM
// does not name it alone (ap-render-state.js). PDFium looks a /NM up per page
// among every annotation of that page, of any program, widgets left out
// (pdfium-worker/src/render.rs apply_annotation_appearance, pdfium-web-worker.js
// zetAnnotatieZichtbaarheid). The /NM used to count as unique when no other
// markup of the external editor in the whole document carried it: an /NM the
// editor's own markup or a third program's carried on the same page made
// PDFium draw that one too (drawn by the page render and the canvas), and the
// same /NM on another page only sent both to their places instead.
//
// The real loader page read on synthetic PDF bytes, the page render's choice
// as the renderer makes it, and what each engine draws worked out from the
// file it reads, per page. Every markup is drawn exactly once: by the page
// render or by the canvas. Generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFString, PDFArray, PDFDict } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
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

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const N = (s) => PDFName.of(s);
const S = (s) => PDFString.of(s);
const pauze = () => new Promise((r) => setTimeout(r, 40));

const NM_A = 'AAAAAAAAAAAAAAAA'; // A (external) and G (the editor's own), page 1
const NM_B = 'BBBBBBBBBBBBBBBB'; // B (external) and T (a third program's), page 1
const NM_C = 'CCCCCCCCCCCCCCCC'; // C (external, page 1) and E (external, page 2)
const NM_D = 'DDDDDDDDDDDDDDDD'; // D (external, page 1) and H (the editor's own, page 2)

// Each markup a /Rect of its own; the external editor's and the third
// program's never move here, so a /Rect names them in any version of the file.
const RECTS = {
  A: [100, 600, 300, 640], // a text box
  T: [100, 100, 160, 160],
  B: [200, 100, 260, 160],
  C: [300, 100, 360, 160],
  D: [400, 100, 460, 160],
  E: [300, 300, 360, 360],
};
const OWN = { G: [100, 400, 200, 480], H: [100, 400, 200, 480] };
const rectKey = (r) => r.map((v) => Math.round(v)).join(',');
const NAME_BY_RECT = new Map(Object.entries(RECTS).map(([k, r]) => [rectKey(r), k]));
const PAGES = { 1: ['G', 'A', 'T', 'B', 'C', 'D'], 2: ['E', 'H'] };

/** Two sheets; their /Annots in the order of PAGES. */
async function sheets() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const appearance = (w, h, ops) => ({ N: ctx.register(ctx.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h] })) });
  const square = (k, nm, extra = {}) => ({ Type: 'Annot', Subtype: 'Square', Rect: RECTS[k], C: [1, 0, 0], Contents: S(''),
    NM: S(nm), AP: appearance(60, 60, 'q 1 0 0 RG 2 w 1 1 58 58 re S Q'), ...extra });
  const own = (k, nm) => ({ Type: 'Annot', Subtype: 'Square', Rect: OWN[k], C: [0, 0, 1], NM: S(nm), Contents: S(''),
    OPS_Subtype: S('rectangle') });
  const dicts = {
    G: own('G', NM_A),
    // The external editor's typewriter text, with its own appearance.
    A: { Type: 'Annot', Subtype: 'FreeText', IT: N('FreeTextTypeWriter'), Rect: RECTS.A, NM: S(NM_A), Contents: S('EAST WING'),
      DA: S('0 0 1 rg /Helv 12 Tf'), AP: appearance(200, 40, 'BT 0 0 1 rg /Helv 12 Tf 8 14 Td (EAST WING) Tj ET') },
    // Another program's rectangle: none of the external editor's keys, none of the editor's.
    T: square('T', NM_B),
    B: square('B', NM_B, { FillOpacity: 0.5 }),
    C: square('C', NM_C, { FillOpacity: 0.5 }),
    D: square('D', NM_D, { FillOpacity: 0.5 }),
    E: square('E', NM_C, { FillOpacity: 0.5 }),
    H: own('H', NM_D),
  };
  for (const n of [1, 2]) {
    const page = doc.addPage([612, 792]);
    page.node.set(N('Annots'), ctx.obj(PAGES[n].map((k) => ctx.register(ctx.obj(dicts[k])))));
  }
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

function editorDoc(filePath, pdf) {
  return {
    id: `nm-${Math.random()}`, filePath, pdfDoc: pdf, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    pageRotations: {}, pageScales: {}, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0,
    selectedAnnotations: [], measureScale: null, _annotationLoadId: 0, _loadedAnnotationPages: new Set(),
    _annotationPagesReady: new Set(), _pagesNeedingColorUpdate: new Set(),
  };
}

/** Page `n`'s annotations in the file at `bytes`, in /Annots order: [{ name, nm }]. */
async function annotsOf(bytes, n) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  return lib.getPages()[n - 1].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => {
    const d = lib.context.lookup(ref);
    assert.ok(d instanceof PDFDict);
    const rect = d.lookup(N('Rect'), PDFArray).asArray().map((v) => v.asNumber());
    const own = d.keys().some((k) => k.asString().startsWith('/OPS_'));
    return { name: own ? (n === 1 ? 'G' : 'H') : NAME_BY_RECT.get(rectKey(rect)), nm: d.lookup(N('NM'))?.decodeText?.() || '',
      ref: `${ref.objectNumber} ${ref.generationNumber} R` };
  });
}

/** The file opened as the editor opens it, both sheets read; every model named by the markup it was read from. */
async function open(t, bytes, filePath) {
  L.setCachedPdfBytes(filePath, bytes);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  state.documents = [editorDoc(filePath, pdf)];
  state.activeDocumentIndex = 0;
  state.preferences.originalMarkupAppearance = true;
  invalidateScaleRegionCache();
  const doc = state.documents[0];
  t.after(async () => { L.setCachedPdfBytes(filePath, undefined); state.documents = []; await task.destroy(); });
  await L.ensureAnnotationsForPage(1, doc);
  await L.ensureAnnotationsForPage(2, doc);
  await pauze();
  const byRef = new Map();
  for (const n of [1, 2]) for (const a of await annotsOf(bytes, n)) byRef.set(a.ref, a.name);
  const names = new Map();
  for (const m of doc.annotations) names.set(m.id, byRef.get(m.extBron?.ref || m.pdfSource?.ref));
  assert.deepEqual([...names.values()].sort(), ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'T']);
  // The open PDF.js document's annotation ids: it stays the file as opened.
  names.pdfjs = new Map([...byRef].map(([ref, name]) => [ap.pdfjsIdUitRef(ref), name]));
  return { doc, names };
}

/**
 * One render of page `n` as the renderer makes it, with `engine` 'pdfium'
 * (PDFium as WebAssembly over `fileBytes`), 'native' (the desktop's PDFium
 * worker over the file at the path) or 'pdfjs' (PDF.js over the open
 * document). Returns how often each markup of the page is on it: in the page
 * render plus on the canvas.
 */
async function drawn(doc, names, fileBytes, n, engine) {
  await pauze();
  ap.apPdfiumWeb(doc, engine === 'pdfium');
  // One engine draws a document: a PDFium render on the desktop marks it for good.
  ap._apStaat(doc).native = engine === 'native';
  const page = await doc.pdfDoc.getPage(n);
  const inRender = [];
  if (engine === 'native') {
    // pdfium-worker render.rs apply_annotation_appearance: by place or by /NM, widgets untouched.
    const args = ap.nativeAnnotArgs(doc.filePath, n - 1);
    if (args) {
      const indices = new Set(args.annotAppearanceIndex || []);
      const nms = new Set(args.annotAppearance || []);
      (await annotsOf(fileBytes, n)).forEach((a, i) => { if (indices.has(i) || nms.has(a.nm)) inRender.push(a.name); });
    }
  } else {
    const renderParams = await ap.apRenderOpties(page);
    if (renderParams.annotationMode === 1) {
      if (engine === 'pdfium') {
        // pdfium-web-worker.js zetAnnotatieZichtbaarheid: by place or by /NM.
        const show = ap.apToonVoorPagina(doc, n);
        const plekken = new Set(show?.plekken || []);
        const nms = new Set(show?.nms || []);
        (await annotsOf(fileBytes, n)).forEach((a, i) => { if (plekken.has(i) || nms.has(a.nm)) inRender.push(a.name); });
      } else {
        // PDF.js draws every annotation of the page but annotationStorage.modifiedIds.
        const skip = doc.pdfDoc.annotationStorage.modifiedIds.ids;
        for (const a of await page.getAnnotations()) if (!skip.has(a.id)) inRender.push(names.pdfjs.get(a.id) || a.id);
      }
    }
    ap.apRenderKlaar(page, true);
  }
  const leftOut = ap.apInBitmap(doc, n);
  const count = Object.fromEntries(PAGES[n].map((k) => [k, 0]));
  for (const k of inRender) count[k] = (count[k] || 0) + 1;
  for (const m of doc.annotations) if (m.page === n && !m.hidden && !leftOut.has(m.id)) count[names.get(m.id)]++;
  return count;
}

const once = (n) => Object.fromEntries(PAGES[n].map((k) => [k, 1]));

async function assertOnce(doc, names, fileBytes, why) {
  for (const engine of ['pdfium', 'pdfjs', 'native']) {
    for (const n of [1, 2]) assert.deepEqual(await drawn(doc, names, fileBytes, n, engine), once(n), `${why}, ${engine}, page ${n}`);
  }
}

test('an external /NM another annotation of its page carries goes by place; one only another page carries too, by /NM', async (t) => {
  const source = await sheets();
  const { doc, names } = await open(t, source, 'C:/ext/nm-page.pdf');
  const idOf = (k) => [...names].find(([, v]) => v === k)[0];
  const bron = (k) => doc._extBron.get(idOf(k));
  // What the read counted: the /NM among every annotation of the page.
  assert.equal(bron('A').nmOpPagina, 2, "A's /NM: the editor's own G carries it on its page");
  assert.equal(bron('B').nmOpPagina, 2, "B's /NM: a third program's T carries it on its page");
  assert.equal(bron('C').nmOpPagina, 1, "C's /NM: E carries it on another page only");
  assert.equal(bron('E').nmOpPagina, 1);
  assert.equal(bron('D').nmOpPagina, 1, "D's /NM: the editor's own H carries it on another page only");

  ap.apPdfiumWeb(doc, true);
  await pauze();
  // A and B by place (1, 3); C and D by /NM on page 1; E by /NM on page 2.
  assert.deepEqual(ap.apToonVoorPagina(doc, 1), { nms: [NM_C, NM_D], plekken: [1, 3] });
  assert.deepEqual(ap.apToonVoorPagina(doc, 2), { nms: [NM_C], plekken: [] });
  await assertOnce(doc, names, source, 'as opened');

  // The editor's own G moved and saved (written again at the end of page 1's
  // /Annots, the places after it move up): still once each.
  let saved = null;
  globalThis.__saverTest = { impl: { writeBinaryFileAtomic: (_p, data) => { saved = new Uint8Array(data); return true; } } };
  try {
    doc.annotations.find((m) => names.get(m.id) === 'G').x += 30;
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
  } finally {
    globalThis.__saverTest = { impl: {} };
  }
  assert.deepEqual((await annotsOf(saved, 1)).map((a) => a.name), ['A', 'T', 'B', 'C', 'D', 'G']);
  await assertOnce(doc, names, saved, 'after a save');
});
