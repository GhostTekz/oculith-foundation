// The place in /Annots of an unedited markup of the external editor counts
// for the version of the file it was read from (ap-render-state.js plekGeldig,
// ext-interop.js onthoudExtBron): the page render (PDFium) is told the place
// only while the file it reads is that version.
//
// A page conversion that began on a pdf-lib read of the file before a save,
// and ended after a read of the saved file began, was stamped with the
// version of the newer read: places of the old file counted against the new
// one, and PDFium drew whatever sat at them there.
//
// A save to the document's own path moves such markups in /Annots (the
// editor's own markups are written again at its end). Their places were
// dropped, so the canvas drew them from the model until a reopen, short of
// their own appearance. The save now hands back where each kept markup
// landed in the /Annots it wrote, and the place counts for the saved version
// (saver.js, saver/ext-behoud.js extPlekkenVanPagina, ext-interop.js volgExtBronNaOpslaan).
//
// The real loader page read, the real revision of the path
// (source-render-revision.js) and the page render's choice as the renderer
// makes it, on synthetic PDF bytes. Generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFString, PDFArray, PDFDict } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
// The renderer as a pass-through: a save on the tablet or the desktop asks it
// to draw the sheet again, which here only the checks below do.
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'], stub: ['js/pdf/renderer.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
  // The real revision of a path: places count against it (the other loader tests stub it).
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
const { holdMarkupReads } = await import('./markup-read-hold.js');
const { rememberUntouchedSources } = await import('./saver/untouched-markups.js');
const { vingerafdruk } = await import('./ext-interop.js');
const { unwrap } = await import('solid-js/store');
const { beginSourceWrite, sourceRenderRevision } = await import('./source-render-revision.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const N = (s) => PDFName.of(s);
const S = (s) => PDFString.of(s);
const DUP = 'QQQQQQQQQQQQQQQQ';
const pauze = (ms = 40) => new Promise((r) => setTimeout(r, ms));

// The external editor's markups never move, so a /Rect names them in any version.
const RECTS = {
  X: [100, 100, 160, 160], // no /NM: found by its place
  Y1: [200, 100, 260, 160], // the same /NM as Y2: by place
  Y2: [300, 100, 360, 160],
  Z: [400, 100, 460, 160], // a /NM of its own
};
const OWN = [100, 400, 200, 480];
const rectKey = (r) => r.map((v) => Math.round(v)).join(',');
const NAME_BY_RECT = new Map(Object.entries(RECTS).map(([k, r]) => [rectKey(r), k]));

/** One sheet: the editor's own rectangle G first or last in /Annots, and the external editor's X, Y1, Y2, Z. */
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
    id: `place-${Math.random()}`, filePath, pdfDoc: pdf, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    pageRotations: {}, pageScales: {}, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0,
    selectedAnnotations: [], measureScale: null, _annotationLoadId: 0, _loadedAnnotationPages: new Set(),
    _annotationPagesReady: new Set(), _pagesNeedingColorUpdate: new Set(),
  };
}

/** The file as the editor holds it once opened; no sheet read yet. */
async function openUnread(t, bytes, filePath) {
  L.setCachedPdfBytes(filePath, bytes);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  state.documents = [editorDoc(filePath, pdf)];
  state.activeDocumentIndex = 0;
  state.preferences.originalMarkupAppearance = true;
  invalidateScaleRegionCache();
  t.after(async () => { L.setCachedPdfBytes(filePath, undefined); state.documents = []; await task.destroy(); });
  return state.documents[0];
}

function namesOf(doc) {
  const names = new Map();
  for (const m of doc.annotations) {
    names.set(m.id, m.extBron ? NAME_BY_RECT.get(rectKey(m.extBron.rect.split(/[\s,]+/).map(Number))) : 'G');
  }
  assert.deepEqual([...names.values()].sort(), ['G', 'X', 'Y1', 'Y2', 'Z']);
  return names;
}

/** The page's markups in the file at `bytes`, in /Annots order: [{ name, nm }]. */
async function annotsOf(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  return lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => {
    const d = lib.context.lookup(ref);
    assert.ok(d instanceof PDFDict);
    const rect = d.lookup(N('Rect'), PDFArray).asArray().map((v) => v.asNumber());
    const own = d.keys().some((k) => k.asString().startsWith('/OPS_'));
    // A markup of the external editor written again carries the editor's keys too: its /Rect names it.
    return { name: NAME_BY_RECT.get(rectKey(rect)) ?? (own ? 'G' : undefined), nm: d.lookup(N('NM'))?.decodeText?.() || '' };
  });
}

/** PDFium as WebAssembly over `fileBytes` draws page 1: how often each markup is on it, render plus canvas. */
async function drawnByPdfium(doc, names, fileBytes) {
  await pauze();
  ap.apPdfiumWeb(doc, true);
  const page = await doc.pdfDoc.getPage(1);
  const renderParams = await ap.apRenderOpties(page);
  const inRender = [];
  if (renderParams.annotationMode === 1) {
    const show = ap.apToonVoorPagina(doc, 1);
    const plekken = new Set(show?.plekken || []);
    const nms = new Set(show?.nms || []);
    (await annotsOf(fileBytes)).forEach((a, i) => { if (plekken.has(i) || nms.has(a.nm)) inRender.push(a.name); });
  }
  ap.apRenderKlaar(page, true);
  const leftOut = ap.apInBitmap(doc, 1);
  const count = { G: 0, X: 0, Y1: 0, Y2: 0, Z: 0 };
  for (const k of inRender) count[k]++;
  for (const m of doc.annotations) if (m.page === 1 && !m.hidden && !leftOut.has(m.id)) count[names.get(m.id)]++;
  return count;
}

const ONCE = { G: 1, X: 1, Y1: 1, Y2: 1, Z: 1 };

test('a page read that began on the file before a save keeps that version, though a read of the saved file began first', async (t) => {
  const before = await sheet();
  const filePath = 'C:/ext/place-race.pdf';
  const doc = await openUnread(t, before, filePath);
  const revisionBefore = sourceRenderRevision(filePath);

  // A save holds the markup reads that land while it writes (markup-read-hold.js).
  const release = holdMarkupReads(doc);
  let released = false;
  t.after(() => { if (!released) release(); });
  const reading = L.ensureAnnotationsForPage(1, doc);
  // The page read takes its data from a pdf-lib read of the file as it is
  // now, then waits for the save to let it push its markups.
  for (let i = 0; i < 100 && !doc._pdfLibSource?.settled; i++) await pauze(10);
  assert.ok(doc._pdfLibSource?.settled, 'the page read started its pdf-lib read');
  const first = doc._pdfLibSource;
  await pauze(300);
  assert.equal(doc.annotations.length, 0, 'held: nothing pushed yet');

  // The save writes the file: its markups lie in another order there (the
  // editor's own rectangle last), and the path moves to a new revision. A
  // read of the saved file begins (another sheet, a reload) before the held
  // page conversion ends.
  const after = await sheet({ ownFirst: false });
  beginSourceWrite(filePath)();
  L.setCachedPdfBytes(filePath, after);
  doc._pdfLibSource = null;
  doc._sharedPdfLibDoc = null;
  doc._sharedPdfLibDocPromise = null;
  await L.pdfLibCatalog(doc);
  assert.notEqual(doc._pdfLibSource, first);
  assert.equal(doc._pdfLibBronRevisie, sourceRenderRevision(filePath));
  assert.notEqual(revisionBefore, sourceRenderRevision(filePath));

  released = true;
  release();
  await reading;
  await pauze();
  const names = namesOf(doc);

  // The places were read from the file before the save: they say so.
  for (const [id, e] of doc._extBron) {
    if (!Number.isInteger(e.annotsIndex)) continue;
    assert.deepEqual(e.plek, { pad: filePath, revisie: revisionBefore }, `${names.get(id)}: the version its place was read from`);
  }
  // So PDFium, which reads the saved file, is told no place of the file
  // before, and every markup is drawn once.
  ap.apPdfiumWeb(doc, true);
  await pauze();
  assert.equal(ap.apToonVoorPagina(doc, 1)?.plekken?.length ?? 0, 0, 'no place of the file before');
  assert.deepEqual(await drawnByPdfium(doc, names, after), ONCE);
});

/** The file opened as the editor opens it, sheet 1 read. */
async function open(t, bytes, filePath, { rangeToken = null } = {}) {
  const doc = await openUnread(t, bytes, filePath);
  if (rangeToken) doc._rangeSource = H.bytesSource(bytes, rangeToken);
  await L.ensureAnnotationsForPage(1, doc);
  await pauze();
  return { doc, names: namesOf(doc) };
}

/**
 * What the page render of sheet 1 draws from the file at `fileBytes`, by
 * engine: PDFium as WebAssembly ('pdfium') or the desktop's PDFium worker
 * ('native'), each told /NM's and places; and what the canvas draws.
 */
async function layers(doc, names, fileBytes, engine) {
  await pauze();
  ap.apPdfiumWeb(doc, engine === 'pdfium');
  ap._apStaat(doc).native = engine === 'native';
  const page = await doc.pdfDoc.getPage(1);
  let show = null;
  if (engine === 'native') {
    const args = ap.nativeAnnotArgs(doc.filePath, 0);
    show = args ? { nms: args.annotAppearance, plekken: args.annotAppearanceIndex || [] } : null;
  } else {
    const renderParams = await ap.apRenderOpties(page);
    show = renderParams.annotationMode === 1 ? ap.apToonVoorPagina(doc, 1) : null;
    ap.apRenderKlaar(page, true);
  }
  const plekken = new Set(show?.plekken || []);
  const nms = new Set(show?.nms || []);
  const render = [];
  (await annotsOf(fileBytes)).forEach((a, i) => { if (plekken.has(i) || nms.has(a.nm)) render.push(a.name); });
  const leftOut = ap.apInBitmap(doc, 1);
  const canvas = doc.annotations.filter((m) => m.page === 1 && !m.hidden && !leftOut.has(m.id)).map((m) => names.get(m.id));
  return { render: render.sort(), canvas: canvas.sort() };
}

const movedTasks = [];
test.after(async () => { for (const task of movedTasks) await task.destroy(); });

/**
 * A save as `route` writes it ('whole', 'appended', 'range') on `platform`:
 * 'browser' (the path keeps its revision), 'desktop' or 'tablet' (the write
 * moves the path to a new revision). The file after it.
 */
async function save(doc, bytes, route, platform, tag) {
  let saved = null;
  const refuse = () => { throw new Error(`the ${route} save took another route`); };
  state.preferences.incrementalSave = route === 'appended';
  globalThis.__saverTest = { impl: {
    isTauri: () => platform !== 'browser',
    isMobile: () => platform === 'tablet',
    nativePathAccess: () => route === 'appended',
    writeBinaryFileAtomic: route === 'whole' ? (_p, data) => { saved = new Uint8Array(data); return true; } : refuse,
    writeBinaryFile: refuse,
    appendBinaryFileAtomic: route === 'appended' ? (_p, base, increment) => { saved = H.concatBytes(base, increment); } : refuse,
    mobileDocumentAppend: route === 'range' ? async (_uri, _token, increment) => {
      saved = H.concatBytes(bytes, increment);
      return { file: `${tag}.pdf`, size: saved.length, token: tag, end: async () => {} };
    } : refuse,
  } };
  // After a save by range the tablet's document moves to the saved file
  // (saved-generation.js moveToSavedGeneration): a range source of it, a
  // PDF.js document of it, the pdf-lib reads started again.
  globalThis.__loaderTest = { impl: {
    moveToSavedGeneration: async (d, _previous, generation, io) => {
      const next = H.bytesSource(saved, generation.token);
      const task = pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false, verbosity: 0 });
      movedTasks.push(task);
      const fresh = await task.promise;
      io.forgetReads(d);
      d._rangeSource = next;
      d.pdfDoc = fresh;
      return next;
    },
  } };
  try {
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: route === 'range' }), true, `the ${route} save wrote`);
  } finally {
    globalThis.__saverTest = { impl: {} };
    globalThis.__loaderTest = { impl: {} };
    state.preferences.incrementalSave = false;
  }
  assert.ok(saved);
  if (route === 'range') assert.notEqual(doc._rangeSaveStale, true, 'the document moved to the saved file');
  return saved;
}

const THEIRS = ['X', 'Y1', 'Y2', 'Z'];

for (const [route, platform] of [['whole', 'browser'], ['whole', 'tablet'], ['appended', 'desktop'], ['range', 'tablet']]) {
  test(`${route} save (${platform}): a kept markup is told to PDFium at its place in the saved /Annots`, async (t) => {
    const source = await sheet();
    const filePath = route === 'range' ? `content://provider/document/place-${route}.pdf` : `C:/ext/place-${route}-${platform}.pdf`;
    const { doc, names } = await open(t, source, filePath, { rangeToken: route === 'range' ? `place-${route}-read` : null });
    const byName = (k) => doc.annotations.find((m) => names.get(m.id) === k);
    const engines = platform === 'desktop' ? ['native'] : ['pdfium'];

    // As opened: X, Y1 and Y2 by place (after the editor's own G), Z by /NM.
    const opened = sourceRenderRevision(filePath);
    for (const k of ['X', 'Y1', 'Y2']) assert.deepEqual(doc._extBron.get(byName(k).id).plek, { pad: filePath, revisie: opened });
    ap.apPdfiumWeb(doc, true);
    await pauze();
    assert.deepEqual(ap.apToonVoorPagina(doc, 1), { nms: ['ZZZZZZZZZZZZZZZA'], plekken: [1, 2, 3] });
    for (const engine of engines) {
      assert.deepEqual(await layers(doc, names, source, engine), { render: THEIRS, canvas: ['G'] }, `as opened, ${engine}`);
    }

    // G moved and saved: written again at the end, the external editor's
    // markups each one place up. They stay with the page render, at their
    // new places, for the saved version of the path.
    byName('G').x += 30;
    const first = await save(doc, source, route, platform, `place-${route}-1`);
    assert.deepEqual((await annotsOf(first)).map((a) => a.name), ['X', 'Y1', 'Y2', 'Z', 'G']);
    const revision = sourceRenderRevision(filePath);
    if (platform === 'browser') assert.equal(revision, opened, 'a browser save keeps the revision');
    else assert.ok(revision > opened, 'the write moved the path to a new revision');
    for (const k of ['X', 'Y1', 'Y2']) {
      assert.deepEqual(doc._extBron.get(byName(k).id).plek, { pad: filePath, revisie: revision }, `${k}: the saved version`);
    }
    ap.apPdfiumWeb(doc, true);
    await pauze();
    assert.deepEqual(ap.apToonVoorPagina(doc, 1), { nms: ['ZZZZZZZZZZZZZZZA'], plekken: [0, 1, 2] });
    for (const engine of engines) {
      assert.deepEqual(await layers(doc, names, first, engine), { render: THEIRS, canvas: ['G'] }, `after a save, ${engine}`);
    }

    // Z recoloured (written again at its place, drawn by the canvas from
    // now on) and G moved again.
    byName('G').y += 10;
    byName('Z').color = '#00ff00';
    byName('Z').strokeColor = '#00ff00';
    const second = await save(doc, first, route, platform, `place-${route}-2`);
    assert.deepEqual((await annotsOf(second)).map((a) => a.name), ['X', 'Y1', 'Y2', 'Z', 'G']);
    for (const engine of engines) {
      assert.deepEqual(await layers(doc, names, second, engine), { render: ['X', 'Y1', 'Y2'], canvas: ['G', 'Z'] }, `after a second save, ${engine}`);
    }

    // A save with nothing of the sheet changed.
    const third = await save(doc, second, route, platform, `place-${route}-3`);
    for (const engine of engines) {
      assert.deepEqual(await layers(doc, names, third, engine), { render: ['X', 'Y1', 'Y2'], canvas: ['G', 'Z'] }, `after a third save, ${engine}`);
    }
  });
}

test('a deleted markup keeps no place; a save to another file leaves the places of the document\'s own', async (t) => {
  const source = await sheet();
  const filePath = 'C:/ext/place-elsewhere.pdf';
  const { doc, names } = await open(t, source, filePath);
  const byName = (k) => doc.annotations.find((m) => names.get(m.id) === k);
  // X deleted, G moved: the save drops X from /Annots.
  const x = byName('X');
  doc.annotations = doc.annotations.filter((m) => m.id !== x.id);
  byName('G').x += 30;
  const saved = await save(doc, source, 'whole', 'tablet', 'place-elsewhere-1');
  assert.deepEqual((await annotsOf(saved)).map((a) => a.name), ['Y1', 'Y2', 'Z', 'G']);
  assert.equal(doc._extBron.get(x.id).plek, null, 'X is not in the saved /Annots');
  ap.apPdfiumWeb(doc, true);
  await pauze();
  assert.deepEqual(ap.apToonVoorPagina(doc, 1), { nms: ['ZZZZZZZZZZZZZZZA'], plekken: [0, 1] });
  assert.deepEqual(await layers(doc, names, saved, 'pdfium'), { render: ['Y1', 'Y2', 'Z'], canvas: ['G'] });

  // Written to another file (the file a working copy saves to): the
  // document reads its own path, whose places stay as they are.
  const before = new Map([...doc._extBron].map(([id, e]) => [id, e.plek]));
  doc.saveTargetPath = 'C:/ext/place-elsewhere-target.pdf';
  byName('G').x += 30;
  assert.ok(await save(doc, saved, 'whole', 'tablet', 'place-elsewhere-2'));
  for (const [id, e] of doc._extBron) assert.deepEqual(e.plek, before.get(id), 'the places of the document\'s own file stay');
});

// A sheet whose /Annots the save writes while no model on it goes by the
// external editor's route: the editor's own G first, then the external
// editor's W, then a link carrying W's /NM (so W is found by its place, not
// by /NM). W's model goes by the route of every other program's untouched
// markups (saver/untouched-markups.js) and its object stays; G is written
// again at the end. W's place must be its index in the /Annots as written,
// or none: the place it had before the save names the link now.
const LINK = [500, 100, 560, 160];
const W_NM = 'WWWWWWWWWWWWWWWA';
async function loneSheet() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const ap = { N: ctx.register(ctx.stream('q 1 0 0 RG 2 w 1 1 58 58 re S Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 60] })) };
  const own = { Type: 'Annot', Subtype: 'Square', Rect: OWN, C: [0, 0, 1], NM: S('own-rectangle-g'), Contents: S(''),
    OPS_Subtype: S('rectangle') };
  const w = { Type: 'Annot', Subtype: 'Square', Rect: RECTS.X, C: [1, 0, 0], FillOpacity: 0.5, Contents: S(''), AP: ap, NM: S(W_NM) };
  const link = { Type: 'Annot', Subtype: 'Link', Rect: LINK, Border: [0, 0, 0], NM: S(W_NM) };
  page.node.set(N('Annots'), ctx.obj([own, w, link].map((a) => ctx.register(ctx.obj(a)))));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

for (const [route, platform] of [['whole', 'browser'], ['whole', 'tablet'], ['appended', 'desktop'], ['range', 'tablet']]) {
  test(`${route} save (${platform}): an external markup kept by the untouched route takes its place in the written /Annots`, async (t) => {
    const source = await loneSheet();
    const filePath = route === 'range' ? `content://provider/document/lone-${route}.pdf` : `C:/ext/lone-${route}-${platform}.pdf`;
    const doc = await openUnread(t, source, filePath);
    if (route === 'range') doc._rangeSource = H.bytesSource(source, `lone-${route}-read`);
    await L.ensureAnnotationsForPage(1, doc);
    await pauze();
    const w = doc.annotations.find((m) => m.extBron);
    const g = doc.annotations.find((m) => !m.extBron);
    assert.ok(w && g && doc.annotations.length === 2);
    const names = new Map([[w.id, 'X'], [g.id, 'G']]);
    const engines = platform === 'desktop' ? ['native'] : ['pdfium'];
    assert.equal(doc._extBron.get(w.id).annotsIndex, 1, 'W read at its place, after G');
    assert.equal(doc._extBron.get(w.id).nmOpPagina, 2, 'the link carries W\'s /NM: W goes by its place');

    // W's model reaches the save without the external editor's route: it
    // goes by the untouched route of every other program's markups. Its
    // entry still matches it, so the page render draws it from its /AP.
    // (The model itself, not the store's view of it: the read's id source is kept per object.)
    const raw = unwrap(w);
    delete raw.extBron;
    rememberUntouchedSources(doc, [raw]);
    assert.ok(doc._untouchedSources?.has(w.id), 'W qualifies for the untouched route');
    doc._extBron.set(w.id, { ...doc._extBron.get(w.id), sig: vingerafdruk(raw) });

    g.x += 30;
    const saved = await save(doc, source, route, platform, `lone-${route}-1`);
    const written = (await annotsOf(saved)).map((a) => a.name);
    assert.deepEqual(written, ['X', undefined, 'G'], 'W kept, the link kept, G written again at the end');
    const e = doc._extBron.get(w.id);
    assert.deepEqual(e.plek, { pad: filePath, revisie: sourceRenderRevision(filePath) }, 'W has a place in the saved version');
    assert.equal(e.annotsIndex, written.indexOf('X'), 'W\'s place is its index in the /Annots as written');
    for (const engine of engines) {
      const drawn = await layers(doc, names, saved, engine);
      assert.deepEqual(drawn, { render: ['X'], canvas: ['G'] }, `after a save, ${engine}: each markup once, the link not drawn as W`);
    }
  });
}
