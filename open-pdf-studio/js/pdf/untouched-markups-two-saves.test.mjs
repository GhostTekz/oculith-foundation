// The external editor's plain markups through two saves and two reopens,
// with markups the user did not change kept as the file has them
// (saver/untouched-markups.js, saver/ext-behoud.js).
//
// Such a markup has a 16-letter /NM and none of /M, /IT, /RC or private keys:
// the reader knows it only by the external editor's name in the file's
// /Producer (ext-interop.js isExtAnnotDict, producerIsExt). A markup left
// untouched keeps its object, still without /M, so every save must leave
// the reader a way to know it again: the file's /Producer kept as it is.
// Then each open reads it with the file's own scale (/Measure) and
// /Rotation, and an edit writes it with the file's /Measure, never one of
// the page scale.
//
// The real loadPDF (whole, with and without the pdf-lib worker; and by range
// from a staged copy as a tablet opens a drawing, the worker reading the
// reduced document), the real page read and the real saver: in place, Save
// As and by range. Generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, PDFString } from 'pdf-lib';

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

// The pdf-lib worker itself (pdf-lib-worker.js), run in this process; set
// as globalThis.Worker only where a test reads with it.
let instance = 0;
let opened = 0;
class InProcessWorker {
  constructor(url) {
    const scope = { onmessage: null, postMessage: (data) => setTimeout(() => this.onmessage?.({ data }), 0) };
    this.scope = scope;
    this.gone = false;
    this.ready = (async () => {
      globalThis.self = scope;
      await import(`${new URL(url).href}?worker=${++instance}`);
    })();
  }
  postMessage(data) {
    if (data?.op === 'open') opened++;
    this.ready.then(() => { if (this.gone) return; globalThis.self = this.scope; this.scope.onmessage({ data }); });
  }
  terminate() { this.gone = true; }
}

// The staged copies a tablet reads by range (staged-range.js).
const staged = new Map();
globalThis.fetch = async (url) => {
  const m = /^http:\/\/ocudoc\.localhost\/([^?]+)\?range=(\d+)-(\d+)$/.exec(String(url));
  const bytes = m && staged.get(decodeURIComponent(m[1]));
  if (!bytes) return new Response(null, { status: 404 });
  return new Response(bytes.slice(Number(m[2]), Math.min(bytes.length, Number(m[3]) + 1)), { status: 206 });
};

const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { ratioPixelsPerUnit } = await import('../annotations/scale-entry.js');
const { loadBookmarksFromPdf } = await import('./outline-bookmarks.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const N = (s) => PDFName.of(s);
const S = (s) => PDFString.of(s);
// The external editor's name as the detector spells it (ext-interop.js), in a library's name.
const EXTERNAL_PRODUCER = `${/function producerIsExt[\s\S]*?return \/(\w+)\|/u.exec(readFileSync(new URL('./ext-interop.js', import.meta.url), 'utf8'))[1]} PDF Library 21`;
const nm = (k) => `ABCDEFGHIJKLMNO${k}`;
const MEASURED = ['B', 'C', 'D', 'E'];
const THEIRS = [...MEASURED, 'F'];

/**
 * One sheet with the external editor's plain markups, its name in /Producer
 * only. B, C: areas; D: a length; E: a polyline length, all with the same
 * /Measure (1/8" = 1'-0": 1 pt = 0.111111 ft). F: a square polygon turned
 * 30 degrees by /Rotation, without /Measure.
 */
async function sheet({ large = false } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([612, 792]);
  const second = doc.addPage([612, 792]);
  const ctx = doc.context;
  if (large) {
    // Sheet 2 draws a 9 MB picture: over the size a tablet reads by range.
    const image = ctx.register(ctx.stream(new Uint8Array(3072 * 3072), {
      Type: 'XObject', Subtype: 'Image', Width: 3072, Height: 3072, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    second.node.set(N('Resources'), ctx.obj({ XObject: { Im1: image } }));
    second.node.set(N('Contents'), ctx.register(ctx.stream('q 500 0 0 500 56 146 cm /Im1 Do Q\n')));
  }
  const info = doc.getInfoDict();
  info.set(N('Producer'), S(EXTERNAL_PRODUCER));
  info.set(N('Creator'), S('CAD Plotter 2026'));
  const measure = () => ctx.obj({ Type: 'Measure', Subtype: 'RL', R: S('1/8" = 1\'-0"'),
    X: [ctx.obj({ Type: 'NumberFormat', U: S('ft'), C: 0.111111, D: 100, F: 'D' })],
    D: [ctx.obj({ Type: 'NumberFormat', U: S('ft'), C: 1, D: 100, F: 'D' })],
    A: [ctx.obj({ Type: 'NumberFormat', U: S('sf'), C: 1, D: 100, F: 'D' })] });
  const square = [100, 300, 400, 300, 400, 500, 100, 500];
  const annots = [
    { Type: 'Annot', Subtype: 'Polygon', Rect: [100, 300, 400, 500], Vertices: square, C: [0, 0, 1], NM: S(nm('B')), Measure: measure(), Contents: S('') },
    { Type: 'Annot', Subtype: 'Polygon', Rect: [100, 300, 400, 500], Vertices: square, C: [0, 0, 1], NM: S(nm('C')), Measure: measure(), Contents: S('740.74 sf') },
    { Type: 'Annot', Subtype: 'Line', Rect: [50, 100, 450, 120], L: [50, 110, 450, 110], C: [0, 1, 0], NM: S(nm('D')), Measure: measure(), Contents: S('') },
    { Type: 'Annot', Subtype: 'PolyLine', Rect: [50, 150, 450, 250], Vertices: [50, 150, 250, 250, 450, 150], C: [0, 1, 0], NM: S(nm('E')), Measure: measure(), Contents: S('44.44 ft') },
    { Type: 'Annot', Subtype: 'Polygon', Rect: [450, 600, 550, 700], Vertices: [450, 600, 550, 600, 550, 700, 450, 700], Rotation: 30, C: [1, 0, 1], NM: S(nm('F')), Contents: S('') },
  ];
  doc.getPages()[0].node.set(N('Annots'), ctx.obj(annots.map((a) => ctx.register(ctx.obj(a)))));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const FILE_SCALE = {
  R: '1/8" = 1\'-0"',
  X: [{ U: 'ft', C: 0.111111, D: 100 }],
  A: [{ U: 'sf', C: 1, D: 100 }],
  D: [{ U: 'ft', C: 1, D: 100 }],
};
const AT_1_48 = { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:48' };

/** Each markup of sheet 1 as the file holds it: /Measure (R; U, C, D of each format), /C, and every key with what it points at. */
async function stored(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = lib.context;
  const flat = (v, depth = 4) => {
    const o = v instanceof PDFRef ? ctx.lookup(v) : v;
    if (o instanceof PDFStream) return `stream ${Buffer.from(o.getContents()).toString('latin1')} ${flat(o.dict, depth)}`;
    if (depth > 0 && o instanceof PDFArray) return o.asArray().map((x) => flat(x, depth - 1));
    if (depth > 0 && o instanceof PDFDict) {
      return Object.fromEntries(o.entries().filter(([k]) => !['/P', '/Parent', '/Popup'].includes(k.asString()))
        .map(([k, x]) => [k.asString(), flat(x, depth - 1)]));
    }
    return String(o);
  };
  const out = {};
  for (const ref of lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray()) {
    const dict = ctx.lookup(ref);
    const name = dict.lookup(N('NM'))?.decodeText?.();
    if (!name) continue;
    const m = dict.lookup(N('Measure'));
    const formats = (key) => m.lookup(N(key), PDFArray)?.asArray().map((r) => {
      const f = ctx.lookup(r);
      return { U: f.lookup(N('U')).decodeText(), C: f.lookup(N('C'), PDFNumber).asNumber(), D: f.lookup(N('D'), PDFNumber).asNumber() };
    });
    out[name] = {
      ref: String(ref),
      measure: m instanceof PDFDict ? { R: m.lookup(N('R'))?.decodeText?.(), X: formats('X'), A: formats('A'), D: formats('D') } : null,
      C: String(dict.get(N('C'))),
      dict: flat(dict),
    };
  }
  const info = lib.context.lookup(lib.context.trailerInfo.Info);
  const text = (key) => info?.lookup(N(key))?.decodeText?.() ?? null;
  return { annots: out, producer: text('Producer'), creator: text('Creator') };
}

const byName = (doc, k) => doc.annotations.find((a) => (a.extBron?.nm || a.pdfSource?.nm) === nm(k));

/** The square F turned 30 degrees about its centre, in viewport coordinates (y down). */
function turnedSquare() {
  const [cx, cy] = [500, 650];
  const a = (30 * Math.PI) / 180;
  return [[450, 600], [550, 600], [550, 700], [450, 700]].map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    return { x: cx + dx * Math.cos(a) + dy * Math.sin(a), y: 792 - (cy - dx * Math.sin(a) + dy * Math.cos(a)) };
  });
}

/** Every markup read as the external editor's, its value from the file's own /Measure; F turned by /Rotation. */
function assertRecognised(doc, why) {
  for (const k of THEIRS) assert.equal(byName(doc, k)?.extBron?.nm, nm(k), `${k} is the external editor's markup (${why})`);
  for (const k of ['B', 'C']) {
    const a = byName(doc, k);
    assert.equal(a.type, 'measureArea', `${k} ${why}`);
    assert.ok(Object.is(a.measureValue, 740.73925926), `${k}: ${a.measureValue} (${why})`);
    assert.equal(a.measureUnit, 'sf', `${k} ${why}`);
  }
  assert.ok(Object.is(byName(doc, 'D').measureValue, 44.4444), `D: ${byName(doc, 'D').measureValue} (${why})`);
  assert.ok(Object.is(byName(doc, 'E').measureValue, 49.69034980959583), `E: ${byName(doc, 'E').measureValue} (${why})`);
  for (const k of MEASURED) assert.equal(byName(doc, k).extMeasure?.label, FILE_SCALE.R, `${k} keeps the file's scale (${why})`);
  const f = byName(doc, 'F');
  const want = turnedSquare();
  assert.equal(f.points.length, 4);
  f.points.forEach((p, i) => {
    assert.ok(Math.abs(p.x - want[i].x) < 1e-9 && Math.abs(p.y - want[i].y) < 1e-9,
      `F point ${i} follows /Rotation (${why}): ${JSON.stringify(p)} vs ${JSON.stringify(want[i])}`);
  });
}

const turns = (ms = 40) => new Promise((r) => setTimeout(r, ms));

function show(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  invalidateScaleRegionCache();
  return state.documents[0];
}

const loaderHooks = (doc, extra) => ({
  // The first sheet on screen (renderer.js), then its markups read.
  setViewMode: async () => { L.notePagePainted(doc); await L.ensureAnnotationsForPage(1, doc); },
  loadBookmarksFromPdf: (pdfDoc) => loadBookmarksFromPdf(pdfDoc),
  showMessage: () => {},
  ...extra,
});

async function finishOpen(doc) {
  await doc._catalogApplied;
  await L.ensureAnnotationsForPage(1, doc);
  // The background read of sheet 1 (loader.js), done.
  for (let i = 0; i < 200 && !doc._annotationPagesReady?.has(1); i++) await turns(25);
  await turns();
  return doc;
}

/** loadPDF of the whole file, as a computer opens it; with the pdf-lib worker or on the main thread. */
async function openWhole(bytes, filePath, { worker }) {
  if (worker) globalThis.Worker = InProcessWorker; else delete globalThis.Worker;
  const doc = show(createDocument(filePath));
  globalThis.__loaderTest = { impl: loaderHooks(doc, { isMobile: () => false }) };
  const quiet = console.error;
  console.error = () => {};
  try {
    await L.loadPDF(filePath, 0, bytes.slice(), { exactScopeGranted: true });
  } finally { console.error = quiet; }
  return finishOpen(doc);
}

/** loadPDF as a tablet opens the document `uri`: staged as `file`, read by range, the worker on the reduced document. */
async function openOnTablet(bytes, uri, file) {
  globalThis.Worker = InProcessWorker;
  staged.set(file, bytes);
  const doc = show(createDocument(uri));
  globalThis.__loaderTest = { impl: loaderHooks(doc, {
    isTauri: () => true,
    isMobile: () => true,
    nativeRenderAvailable: () => false,
    mobileDocumentStage: async () => ({ file, size: bytes.length, token: file, end: async () => {}, again: null }),
    offerBeforeOpen: async () => ({ asked: [], unsettled: [] }),
  }) };
  const quiet = console.error;
  const errors = [];
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    await L.loadPDF(uri, 0, null, { exactScopeGranted: true });
  } finally { console.error = quiet; }
  assert.ok(doc.pdfDoc, `the drawing opened by range ${errors.join(' | ')}`);
  return finishOpen(doc);
}

async function close(doc) {
  L.cancelAnnotationLoading(doc);
  doc._pdfLibSource?.session?.close({ now: true });
  try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
  state.documents = [];
  L.setCachedPdfBytes(doc.filePath, undefined);
}

/** Save the open document: in place, as a new file, or by range. Returns the file's bytes after it. */
async function save(doc, route, bytes, n) {
  let out = null;
  let how = null;
  const errors = [];
  if (route === 'range') {
    const whole = () => { throw new Error('a save by range read or wrote the whole file'); };
    globalThis.__saverTest = { impl: {
      isMobile: () => true, isTauri: () => true, writeBinaryFileAtomic: whole, writeBinaryFile: whole, readBinaryFile: whole,
      mobileDocumentAppend: async (_uri, _token, increment) => {
        out = H.concatBytes(bytes, increment);
        how = 'appended by range';
        // Staged as the next version, as the shell does (saved-generation.js reads it).
        staged.set(`saved-${n}.pdf`, out);
        return { file: `saved-${n}.pdf`, size: out.length, token: `saved-${n}`, end: async () => {} };
      },
    } };
  } else {
    state.preferences.incrementalSave = true;
    globalThis.__saverTest = { impl: {
      nativePathAccess: () => true,
      writeBinaryFile: (_p, data) => { out = new Uint8Array(data); how = 'written whole'; return true; },
      writeBinaryFileAtomic: (_p, data) => { out = new Uint8Array(data); how = 'written whole'; return true; },
      appendBinaryFileAtomic: (_p, base, increment) => { out = H.concatBytes(base, increment); how = 'appended'; return true; },
    } };
  }
  const quiet = console.error;
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    doc.modified = true;
    // By range as a tablet saves a set over its whole-file limit.
    const ok = await savePDF(route === 'save-as' ? `C:/ext/copy-${n}.pdf` : null,
      { zonderHandtekeningVraag: true, ...(route === 'range' ? { rangeSave: true } : {}) }, doc);
    assert.equal(ok, true, `save ${n} (${route}) went through ${errors.join(' | ')}`);
  } finally { console.error = quiet; }
  assert.ok(out, `save ${n} wrote the file`);
  return { bytes: out, how };
}

const ROUTES = {
  'in place': { route: 'in-place', open: (bytes, n) => openWhole(bytes, `C:/ext/in-place-${n}.pdf`, { worker: true }), how: 'appended' },
  'Save As': { route: 'save-as', open: (bytes, n) => openWhole(bytes, `C:/ext/save-as-${n}.pdf`, { worker: false }), how: 'written whole' },
  'by range': { route: 'range', open: (bytes, n) => openOnTablet(bytes, `content://provider/document/ext-${n}.pdf`, `read-${n}.pdf`), how: 'appended by range' },
};
// The page scale the user sets on sheet 1 (the file holds none), and from
// which session on. Set, it makes the editor work out every measurement
// again (measurement.js), and a measured markup's label changes with it.
const SCALES = {
  'no page scale': null,
  'a page scale of 1:48 on the file\'s 1:96, set after the first save': { scale: AT_1_48, from: 2 },
  'a page scale of 1:48 on the file\'s 1:96, set before the first save': { scale: AT_1_48, from: 1 },
};

function setPageScale(doc, scale, session) {
  if (!scale || session < scale.from) return;
  if (!doc.pageScales?.[1]) doc.pageScales = { ...(doc.pageScales || {}), 1: { ...scale.scale } };
  recalculateAllMeasurements();
}

/**
 * Open the external editor's sheet, add a markup of the editor's own on
 * sheet 2 and save; open that, recolour area B and save; open that.
 */
async function twoSaves(t, name, scale) {
  const { route, open, how } = ROUTES[name];
  const source = await sheet({ large: route === 'range' });
  if (route === 'range') assert.ok(source.length > L.STAGED_RANGE_BYTES, 'a drawing a tablet reads by range');
  const filed = await stored(source);
  for (const k of MEASURED) assert.deepEqual(filed.annots[nm(k)].measure, FILE_SCALE);
  t.after(() => { delete globalThis.Worker; globalThis.__loaderTest = null; staged.clear(); });

  // Session 1: the sheet as the external editor saved it.
  const one = await open(source, 1);
  assertRecognised(one, 'at the first open');
  setPageScale(one, scale, 1);
  one.annotations.push(createAnnotation({ type: 'box', page: 2, x: 100, y: 100, width: 60, height: 40, color: '#275ca1', strokeColor: '#275ca1', lineWidth: 1 }));
  const first = await save(one, route, source, 1);
  assert.equal(first.how, how);
  await close(one);
  const afterFirst = await stored(first.bytes);

  // Session 2: the first save's file. Area B recoloured.
  const two = await open(first.bytes, 2);
  assertRecognised(two, 'at the second open');
  setPageScale(two, scale, 2);
  const b = byName(two, 'B');
  b.color = '#00ff00';
  b.strokeColor = '#00ff00';
  b.modifiedAt = new Date().toISOString();
  const second = await save(two, route, first.bytes, 2);
  await close(two);
  const afterSecond = await stored(second.bytes);

  // Session 3: the second save's file.
  const three = await open(second.bytes, 3);
  assertRecognised(three, 'at the third open');
  await close(three);
  return { filed, afterFirst, afterSecond };
}

for (const name of Object.keys(ROUTES)) {
  for (const [label, scale] of Object.entries(SCALES)) {
    test(`the external editor's plain markups through two saves ${name}, ${label}: calibration, values and rotation kept`, async (t) => {
      const { filed, afterFirst, afterSecond } = await twoSaves(t, name, scale);
      for (const [when, file] of [['after the first save', afterFirst], ['after the second save', afterSecond]]) {
        assert.equal(file.producer, filed.producer, `the file's /Producer ${when}`);
        assert.equal(file.creator, filed.creator, `/Creator ${when}`);
        for (const k of MEASURED) assert.deepEqual(file.annots[nm(k)].measure, FILE_SCALE, `${k}: the file's own /Measure ${when}`);
      }
      // What no session changed is the file's object as it was: F always;
      // the measured ones until a page scale relabels them (then the
      // external editor's path writes them again, with the file's /Measure).
      const relabelled = (session) => !!scale && session >= scale.from;
      for (const k of relabelled(1) ? ['F'] : THEIRS) {
        assert.deepEqual(afterFirst.annots[nm(k)].dict, filed.annots[nm(k)].dict, `${k} as filed after the first save`);
      }
      assert.equal(afterSecond.annots[nm('B')].C, '[ 0 1 0 ]', 'B recoloured');
      assert.notDeepEqual(afterSecond.annots[nm('B')].dict, filed.annots[nm('B')].dict, 'B written again');
      for (const k of relabelled(2) ? ['F'] : ['C', 'D', 'E', 'F']) {
        assert.deepEqual(afterSecond.annots[nm(k)].dict, filed.annots[nm(k)].dict, `${k} as filed after the second save`);
      }
      if (name !== 'Save As') {
        for (const k of THEIRS) assert.equal(afterSecond.annots[nm(k)].ref, filed.annots[nm(k)].ref, `${k}: the same object`);
      }
    });
  }
}

// Two kinds of imported fill: the file may declare /IC, or paint the
// interior only in the appearance. An untouched neighbour shares the
// original stream, which must not be changed in place.
for (const [name, { open, route, how }] of Object.entries(ROUTES)) {
  test(`No fill replaces an imported rectangle appearance (${name})`, async (t) => {
    t.after(() => { delete globalThis.Worker; globalThis.__loaderTest = null; staged.clear(); });
    const pdf = await PDFDocument.load(await sheet({ large: route === 'range' }), { updateMetadata: false });
    const ctx = pdf.context;
    const red = '1 0 0 rg 0 0 120 60 re B\n';
    const appearance = ctx.register(ctx.stream(red, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 60], Resources: {},
    }));
    const names = ['A', 'B', 'C'];
    const boxes = names.map((k, i) => ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Square', Rect: [40 + 150 * i, 40, 160 + 150 * i, 100],
      C: [0, 0, 1], BS: { W: 2 }, NM: S(nm(k)), AP: { N: appearance },
      ...(k === 'A' ? { IC: [1, 0, 0] } : {}),
    })));
    pdf.getPage(0).node.set(N('Annots'), ctx.obj(boxes));
    const source = new Uint8Array(await pdf.save({ useObjectStreams: false }));
    const doc = await open(source, 1);
    const [a, b, c] = names.map((k) => byName(doc, k));
    assert.deepEqual([a, b, c].map((m) => m.fillColor), ['#ff0000', null, null]);
    assert.ok([a, b, c].every((m) => doc._extBron.get(m.id)?.eigenAp));
    a.fillColor = 'none';
    b.fillColor = 'none'; // Explicitly clear a fill the model could not read.
    const saved = await save(doc, route, source, 1);
    await close(doc);
    assert.equal(saved.how, how);

    const result = await PDFDocument.load(saved.bytes);
    const refs = result.getPage(0).node.lookup(N('Annots')).asArray();
    assert.deepEqual(refs.map((ref) => result.context.lookup(ref).lookup(N('NM')).decodeText()).sort(), names.map(nm));
    for (const ref of refs) {
      const dict = result.context.lookup(ref);
      const stream = dict.lookup(N('AP')).lookup(N('N'));
      const content = new TextDecoder().decode(decodePDFRawStream(stream).decode());
      if (dict.lookup(N('NM')).decodeText() === nm('C')) {
        assert.equal(content, red, 'untouched shared appearance');
      } else {
        assert.equal(dict.has(N('IC')), false);
        assert.match(content, /\bre\s+S\b/, 'rectangle outline');
        assert.doesNotMatch(content, /(?:^|\s)[fFbB]\*?(?:$|\s)/, 'no fill operator');
      }
    }
    const reopened = await open(saved.bytes, 2);
    assert.deepEqual(reopened.annotations.map((m) => m.fillColor), [null, null, null]);
    await close(reopened);
  });
}
