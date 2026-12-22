// Plain markups of the external editor, in a file whose info dictionary
// names that editor only as /Producer (its /Creator is the CAD program that
// plotted the sheet). Such a markup has no private keys, no intent, no rich
// text and no /M: the reader tells it by its 16-letter /NM in a file that
// editor produced (ext-interop.js isExtAnnotDict, producerIsExt). pdf-lib replaced
// /Producer with its own name when it loaded the file, so the open never saw
// the real one: the markups read as plain ones, their own /Measure scale was
// not used, a rotated polygon lost its /Rotation, and a save then replaced
// the file's /Measure with one derived from the page scale.
//
// The real loader page read (as old-file-crossing-kept-value.test.mjs) and
// the real saver on synthetic PDF bytes. Generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFString, PDFArray, PDFDict, PDFNumber } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { state } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { ratioPixelsPerUnit } = await import('../annotations/scale-entry.js');
const { producerIsExt } = await import('./ext-interop.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const N = (s) => PDFName.of(s);
const S = (s) => PDFString.of(s);
// The external editor's name as the detector itself spells it: the first
// word of producerIsExt's pattern (ext-interop.js), in a library's name.
const EXTERNAL_PRODUCER = `${/function producerIsExt[\s\S]*?return \/(\w+)\|/u.exec(readFileSync(new URL('./ext-interop.js', import.meta.url), 'utf8'))[1]} PDF Library`;
const nm = (k) => `ABCDEFGHIJKLMNO${k}`;

/**
 * One sheet, 612 x 792 pt, with the external editor's plain markups. Each has a
 * 16-letter /NM and none of /M, /IT, /RC or private keys. B and C: areas,
 * D: a length, E: a polyline length, all with the same /Measure
 * (1 pt = 0.111111 ft, areas in sf). F: a square polygon turned 30 degrees
 * by /Rotation. With `own`: G, the editor's own markup (an OPS_ key).
 * With `indirectLineMeasure`, D's /Measure is an object of its own; with
 * `rc`, E carries its text as rich text (/RC) too; `info` adds entries to
 * the info dictionary; `pages` adds empty sheets after it.
 */
async function sheet({ producer = EXTERNAL_PRODUCER, own = false, indirectLineMeasure = false, rc = false, textBox = false, info: infoEntries = {}, pages = 1 } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const info = doc.getInfoDict();
  if (producer) info.set(N('Producer'), S(producer));
  info.set(N('Creator'), S('CAD Plotter 2026'));
  for (const [k, v] of Object.entries(infoEntries)) info.set(N(k), S(v));
  const measure = () => ctx.obj({ Type: 'Measure', Subtype: 'RL', R: S('1/8" = 1\'-0"'),
    X: [ctx.obj({ Type: 'NumberFormat', U: S('ft'), C: 0.111111, D: 100, F: 'D' })],
    D: [ctx.obj({ Type: 'NumberFormat', U: S('ft'), C: 1, D: 100, F: 'D' })],
    A: [ctx.obj({ Type: 'NumberFormat', U: S('sf'), C: 1, D: 100, F: 'D' })] });
  const square = [100, 300, 400, 300, 400, 500, 100, 500];
  const annots = [
    { Type: 'Annot', Subtype: 'Polygon', Rect: [100, 300, 400, 500], Vertices: square, C: [0, 0, 1], NM: S(nm('B')), Measure: measure(), Contents: S('') },
    { Type: 'Annot', Subtype: 'Polygon', Rect: [100, 300, 400, 500], Vertices: square, C: [0, 0, 1], NM: S(nm('C')), Measure: measure(), Contents: S('740.74 sf') },
    { Type: 'Annot', Subtype: 'Line', Rect: [50, 100, 450, 120], L: [50, 110, 450, 110], C: [0, 1, 0], NM: S(nm('D')), Measure: indirectLineMeasure ? ctx.register(measure()) : measure(), Contents: S('') },
    { Type: 'Annot', Subtype: 'PolyLine', Rect: [50, 150, 450, 250], Vertices: [50, 150, 250, 250, 450, 150], C: [0, 1, 0], NM: S(nm('E')), Measure: measure(), Contents: S('44.44 ft'),
      ...(rc ? { RC: S('<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml"><p>44.44 ft</p></body>') } : {}) },
    { Type: 'Annot', Subtype: 'Polygon', Rect: [450, 600, 550, 700], Vertices: [450, 600, 550, 600, 550, 700, 450, 700], Rotation: 30, C: [1, 0, 1], NM: S(nm('F')), Contents: S('') },
  ];
  if (textBox) {
    // H: a text box with its own appearance (blue text in a red frame).
    annots.push({ Type: 'Annot', Subtype: 'FreeText', Rect: [100, 600, 300, 640], NM: S(nm('H')), Contents: S('EAST WING'),
      DA: S('0 0 1 rg /Helv 12 Tf'), AP: { N: ctx.register(ctx.stream('1 0 0 RG 1 1 198 38 re S BT 0 0 1 rg /Helv 12 Tf 8 14 Td (EAST WING) Tj ET',
        { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 40] })) } });
  }
  if (own) {
    annots.push({ Type: 'Annot', Subtype: 'Square', Rect: [300, 600, 400, 680], C: [1, 0, 0], NM: S(nm('G')), Contents: S(''),
      OPS_Subtype: S('rectangle') });
  }
  page.node.set(N('Annots'), ctx.obj(annots.map((a) => ctx.register(ctx.obj(a)))));
  for (let p = 2; p <= pages; p++) doc.addPage([612, 792]);
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
} };

function editorDoc(filePath, pdf, pageScales) {
  return {
    id: `ext-${Math.random()}`, filePath, pdfDoc: pdf, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    pageRotations: {}, pageScales, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0,
    selectedAnnotations: [], measureScale: null, _annotationLoadId: 0, _loadedAnnotationPages: new Set(),
    _annotationPagesReady: new Set(), _pagesNeedingColorUpdate: new Set(),
  };
}

/** The file opened as the editor opens it: the sheet's markups read, measurements calculated. */
async function open(t, bytes, filePath, pageScales = {}, { rangeToken = null } = {}) {
  L.setCachedPdfBytes(filePath, bytes);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  state.documents = [editorDoc(filePath, pdf, pageScales)];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  invalidateScaleRegionCache();
  const doc = state.documents[0];
  if (rangeToken) doc._rangeSource = H.bytesSource(bytes, rangeToken);
  t.after(async () => { L.setCachedPdfBytes(filePath, undefined); await task.destroy(); });
  await L.ensureAnnotationsForPage(1, doc);
  await new Promise((r) => setTimeout(r, 30));
  recalculateAllMeasurements();
  return doc;
}

const byName = (doc, k) => doc.annotations.find((a) => (a.extBron?.nm || a.pdfSource?.nm) === nm(k));

/** The square F turned 30 degrees clockwise about its centre, in viewport coordinates (y down). */
function turnedSquare() {
  const [cx, cy] = [500, 650];
  const a = (30 * Math.PI) / 180;
  return [[450, 600], [550, 600], [550, 700], [450, 700]].map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    return { x: cx + dx * Math.cos(a) + dy * Math.sin(a), y: 792 - (cy - dx * Math.sin(a) + dy * Math.cos(a)) };
  });
}

/** Each markup's /Measure as stored: R, and U, C and D of every number format. */
async function storedMeasures(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const out = {};
  for (const ref of doc.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray()) {
    const dict = ctx.lookup(ref);
    const m = dict.lookup(N('Measure'));
    if (!(m instanceof PDFDict)) continue;
    const formats = (key) => m.lookup(N(key), PDFArray).asArray().map((r) => {
      const f = ctx.lookup(r);
      return { U: f.lookup(N('U')).decodeText(), C: f.lookup(N('C'), PDFNumber).asNumber(), D: f.lookup(N('D'), PDFNumber).asNumber() };
    });
    out[dict.lookup(N('NM')).decodeText()] = { R: m.lookup(N('R')).decodeText(), X: formats('X'), A: formats('A'), D: formats('D') };
  }
  return out;
}

const FILE_SCALE = {
  R: '1/8" = 1\'-0"',
  X: [{ U: 'ft', C: 0.111111, D: 100 }],
  A: [{ U: 'sf', C: 1, D: 100 }],
  D: [{ U: 'ft', C: 1, D: 100 }],
};

/** The values the file's own scale gives: 60000 pt² at 0.111111 ft/pt, 400 pt and 447.21 pt of length. */
function assertFileCalibration(doc, why) {
  for (const k of ['B', 'C']) {
    const a = byName(doc, k);
    assert.equal(a.type, 'measureArea', `${k} ${why}`);
    assert.ok(Object.is(a.measureValue, 740.73925926), `${k}: ${a.measureValue} (${why})`);
    assert.equal(a.measureUnit, 'sf', `${k} ${why}`);
  }
  const d = byName(doc, 'D');
  assert.equal(d.type, 'measureDistance');
  assert.ok(Object.is(d.measureValue, 44.4444), `D: ${d.measureValue} (${why})`);
  assert.equal(d.measureUnit, 'ft');
  const e = byName(doc, 'E');
  assert.equal(e.type, 'measurePerimeter');
  assert.ok(Object.is(e.measureValue, 49.69034980959583), `E: ${e.measureValue} (${why})`);
  assert.equal(e.measureUnit, 'ft');
  for (const k of ['B', 'C', 'D', 'E']) assert.equal(byName(doc, k).extMeasure?.label, FILE_SCALE.R, `${k} keeps the file's scale`);
}

test('a file whose /Producer names the external editor: its plain markups read with their own scale and rotation', async (t) => {
  assert.equal(producerIsExt({ getProducer: () => EXTERNAL_PRODUCER, getCreator: () => 'CAD Plotter 2026' }), true);
  assert.equal(producerIsExt({ getProducer: () => '', getCreator: () => 'CAD Plotter 2026' }), false, 'the /Creator alone is no sign');
  const doc = await open(t, await sheet(), 'C:/ext/producer.pdf');
  for (const k of ['B', 'C', 'D', 'E', 'F']) assert.equal(byName(doc, k)?.extBron?.nm, nm(k), `${k} is the external editor's markup`);
  assertFileCalibration(doc, 'at the open');
  const f = byName(doc, 'F');
  const want = turnedSquare();
  assert.equal(f.points.length, 4);
  f.points.forEach((p, i) => {
    assert.ok(Math.abs(p.x - want[i].x) < 1e-9 && Math.abs(p.y - want[i].y) < 1e-9,
      `F point ${i} follows /Rotation: ${JSON.stringify(p)} vs ${JSON.stringify(want[i])}`);
  });
});

test('controls: without that /Producer the markups read as before; the editor\'s own markup stays its own', async (t) => {
  const plain = await open(t, await sheet({ producer: null }), 'C:/ext/no-producer.pdf');
  for (const k of ['B', 'C', 'D', 'E', 'F']) assert.equal(byName(plain, k)?.extBron, undefined, `${k} is a plain markup`);
  for (const k of ['B', 'C', 'D', 'E']) assert.equal(byName(plain, k).measureScaleSource, undefined);
  assert.equal(byName(plain, 'B').measureText, 'Scale not set · 60000 pt²');
  assert.deepEqual(JSON.parse(JSON.stringify(byName(plain, 'F').points)), [{ x: 450, y: 192 }, { x: 550, y: 192 }, { x: 550, y: 92 }, { x: 450, y: 92 }],
    'without the external editor, /Rotation is not applied');
  state.documents = [];

  const mixed = await open(t, await sheet({ own: true }), 'C:/ext/own-markup.pdf');
  const theirs = ['B', 'C', 'D', 'E', 'F'].map((k) => byName(mixed, k));
  const g = mixed.annotations.find((a) => !theirs.includes(a));
  assert.equal(mixed.annotations.length, 6);
  assert.ok(g, 'the editor\'s own markup is read');
  assert.equal(g.extBron, undefined, 'an OPS_ key keeps it the editor\'s own');
  assert.equal(byName(mixed, 'B')?.extBron?.nm, nm('B'), 'its neighbours are still the external editor\'s');
});

/** Open, recolour markup `k`, save, and read back what the file stores. */
async function editAndSave(t, k, pageScales, tag, sheetOptions = {}) {
  const source = await sheet(sheetOptions);
  const before = await storedMeasures(source);
  for (const n of ['B', 'C', 'D', 'E']) assert.deepEqual(before[nm(n)], FILE_SCALE);
  const doc = await open(t, source, `C:/ext/${tag}.pdf`, pageScales);
  const edited = byName(doc, k);
  edited.color = '#00ff00';
  edited.strokeColor = '#00ff00';
  written = null;
  assert.equal(await savePDF(doc.filePath, { zonderHandtekeningVraag: true }), true, 'the save succeeded');
  assert.ok(written);
  const saved = written;
  state.documents = [];
  return { saved, after: await storedMeasures(saved) };
}

const AT_1_48 = { 1: { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:48' } };

for (const [label, pageScales] of [['no page scale', {}], ['a page scale of 1:48 on the file\'s 1:96', AT_1_48]]) {
  test(`a save after recolouring one area keeps the file's own /Measure on all four (${label})`, async (t) => {
    const { saved, after } = await editAndSave(t, 'B', pageScales, `save-${Object.keys(pageScales).length}`);
    for (const k of ['B', 'C', 'D', 'E']) assert.deepEqual(after[nm(k)], FILE_SCALE, `${k}: the file's own /Measure`);
    const reopened = await open(t, saved, `C:/ext/reopened-${Object.keys(pageScales).length}.pdf`, pageScales);
    assertFileCalibration(reopened, 'after save and reopen');
  });
}

for (const [label, sheetOptions] of [['', {}], [', an indirect /Measure', { indirectLineMeasure: true }]]) {
  test(`a save after recolouring the length keeps its /Measure too, its value exact by any reader${label}`, async (t) => {
    const { saved, after } = await editAndSave(t, 'D', {}, `save-line${label ? '-ind' : ''}`, sheetOptions);
    for (const k of ['B', 'C', 'D', 'E']) assert.deepEqual(after[nm(k)], FILE_SCALE, `${k}: the file's own /Measure`);
    // Another reader's arithmetic: /L of the saved line times /X /C.
    const lib = await PDFDocument.load(saved, { updateMetadata: false });
    const line = lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((r) => lib.context.lookup(r))
      .find((d) => d.lookup(N('NM')).decodeText() === nm('D'));
    const measure = line.lookup(N('Measure'));
    assert.deepEqual(measure.keys().map(String).sort(), ['/A', '/D', '/R', '/Subtype', '/Type', '/X'], 'no /Measure key added');
    const [x1, y1, x2, y2] = line.lookup(N('L'), PDFArray).asArray().map((v) => v.asNumber());
    const c = measure.lookup(N('X'), PDFArray).lookup(0).lookup(N('C'), PDFNumber).asNumber();
    assert.ok(Object.is(Math.hypot(x2 - x1, y2 - y1) * c, 44.4444));
    const reopened = await open(t, saved, `C:/ext/reopened-line${label ? '-ind' : ''}.pdf`);
    assertFileCalibration(reopened, 'after save and reopen');
  });
}

// ── Saving more than once ───────────────────────────────────────────────
// The save reads the file with pdf-lib too: its info dictionary must stay
// the file's, or the next open no longer knows the external editor's
// markups. And a markup this session did not change stays the file's object,
// /Contents and /RC as found, though the editor shows its value its own way.

const AT_1_100 = { 1: { pixelsPerUnit: ratioPixelsPerUnit(100, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:100' } };

/** Every markup's dictionary as the file writes it, and the info dictionary. */
async function stored(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const markups = {};
  for (const ref of doc.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray()) {
    const dict = ctx.lookup(ref);
    markups[dict.lookup(N('NM')).decodeText()] = dict;
  }
  const infoDict = ctx.lookup(ctx.trailerInfo.Info);
  const info = infoDict instanceof PDFDict
    ? Object.fromEntries(infoDict.entries().map(([k, v]) => [k.toString(), v.toString()])) : null;
  return { markups, info };
}

/**
 * Open `bytes`, recolour markup `k`, save by `route` and return the file
 * after the save and the text the editor showed for `k`.
 * whole: the full rewrite; appended: the incremental save of a computer;
 * range: the tablet's save by range.
 */
async function editSave(t, bytes, k, route, pageScales, tag, before = () => {}) {
  const range = route === 'range';
  const filePath = range ? `content://provider/document/${tag}.pdf` : `C:/ext/${tag}.pdf`;
  const doc = await open(t, bytes, filePath, pageScales, { rangeToken: range ? `${tag}-read` : null });
  const edited = byName(doc, k);
  edited.color = '#ff8800';
  edited.strokeColor = '#ff8800';
  const text = edited.measureText;
  before(doc);
  let saved = null;
  const refuse = () => { throw new Error(`the ${route} save took another route`); };
  state.preferences.incrementalSave = route === 'appended';
  globalThis.__saverTest = { impl: {
    nativePathAccess: () => route === 'appended',
    writeBinaryFileAtomic: route === 'whole' ? (_p, data) => { saved = new Uint8Array(data); return true; } : refuse,
    writeBinaryFile: refuse,
    appendBinaryFileAtomic: route === 'appended' ? (_p, base, increment) => { saved = H.concatBytes(base, increment); } : refuse,
    mobileDocumentAppend: range ? async (_uri, _token, increment) => {
      saved = H.concatBytes(bytes, increment);
      return { file: `${tag}-saved.pdf`, size: saved.length, token: `${tag}-saved`, end: async () => {} };
    } : refuse,
    adoptSavedGeneration: async (d) => { d.pdfDoc = {}; },
  } };
  try {
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: range }), true, `the ${route} save wrote`);
  } finally {
    globalThis.__saverTest = { impl: {} };
    state.preferences.incrementalSave = false;
  }
  assert.ok(saved);
  if (route !== 'whole') assert.deepEqual(saved.subarray(0, bytes.length), bytes, `the ${route} save appends`);
  state.documents = [];
  return { saved, text };
}

for (const route of ['whole', 'appended', 'range']) {
  for (const [label, pageScales] of [['no page scale', {}], ['a page scale of 1:100 on the file\'s 1:96', AT_1_100]]) {
    test(`two saves (${route}, ${label}): unedited markups stay the file's, all stay the external editor's`, async (t) => {
      const tag = `${route}-${Object.keys(pageScales).length}`;
      const source = await sheet({ rc: true });
      const original = await stored(source);
      const first = await editSave(t, source, 'B', route, pageScales, `${tag}-1`);
      const second = await editSave(t, first.saved, 'D', route, pageScales, `${tag}-2`);
      const after = await stored(second.saved);
      assert.deepEqual(after.info, original.info, 'the info dictionary is the file\'s');
      for (const k of ['C', 'E', 'F']) {
        assert.equal(after.markups[nm(k)].toString(), original.markups[nm(k)].toString(), `${k}, never edited, is the file's object as found`);
      }
      assert.equal(after.markups[nm('E')].lookup(N('RC')).toString(), original.markups[nm('E')].lookup(N('RC')).toString());
      assert.equal(after.markups[nm('B')].lookup(N('Contents')).decodeText(), first.text, 'B shows its value as the editor did');
      assert.equal(after.markups[nm('D')].lookup(N('Contents')).decodeText(), second.text, 'D shows its value as the editor did');
      const measures = await storedMeasures(second.saved);
      for (const k of ['B', 'C', 'D', 'E']) assert.deepEqual(measures[nm(k)], FILE_SCALE, `${k}: the file's own /Measure`);
      const reopened = await open(t, second.saved, `C:/ext/${tag}-reopened.pdf`, pageScales);
      assertFileCalibration(reopened, 'after two saves');
      const f = byName(reopened, 'F');
      assert.equal(f.extBron?.nm, nm('F'), 'the unmeasured turned polygon is still the external editor\'s');
      turnedSquare().forEach((p, i) => assert.ok(Math.abs(f.points[i].x - p.x) < 1e-9 && Math.abs(f.points[i].y - p.y) < 1e-9, `F point ${i}`));
    });
  }
}

test('a file without the external editor: a save leaves its info dictionary as it is', async (t) => {
  for (const route of ['whole', 'appended', 'range']) {
    const source = await sheet({ producer: null, info: { Title: 'Level 2 power plan' } });
    const original = await stored(source);
    assert.deepEqual(Object.keys(original.info).sort(), ['/Creator', '/Title']);
    const { saved } = await editSave(t, source, 'B', route, {}, `plain-info-${route}`);
    assert.deepEqual((await stored(saved)).info, original.info, `${route}: no /Producer, /Creator or dates added`);
  }
});

test('page operations of the page menu keep the file\'s info: after them and a save its markups are still the external editor\'s', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'ext-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = await sheet({ pages: 3, rc: true });
  const original = await stored(source);
  writeFileSync(path.join(dir, 'in.pdf'), source);
  // Move sheet 3 before sheet 2, then name the sheets (Document > Page Labels).
  const run = spawnSync(process.execPath, [(await import('node:url')).fileURLToPath(new URL('./page-operation-run.testhulp.mjs', import.meta.url)),
    path.join(dir, 'in.pdf'), path.join(dir, 'out.pdf'), 'move:1,3,2', 'labels:E-101|E-103|E-102'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const operated = new Uint8Array(readFileSync(path.join(dir, 'out.pdf')));
  assert.deepEqual((await stored(operated)).info, original.info, 'the page operations keep the info dictionary');
  // The editor reads the document again from the new bytes; then sheet 2 is
  // turned (the page menu's rotate: the page's rotation, written by the save)
  // and an area recoloured.
  const { saved } = await editSave(t, operated, 'B', 'whole', {}, 'pages', (doc) => { doc.pageRotations[2] = 90; });
  const after = await stored(saved);
  assert.deepEqual(after.info, original.info);
  const lib = await PDFDocument.load(saved, { updateMetadata: false });
  assert.equal(lib.getPage(1).getRotation().angle, 90, 'sheet 2 is turned');
  for (const k of ['C', 'E', 'F']) assert.equal(after.markups[nm(k)].toString(), original.markups[nm(k)].toString(), `${k} is the file's object`);
  const measures = await storedMeasures(saved);
  for (const k of ['B', 'C', 'D', 'E']) assert.deepEqual(measures[nm(k)], FILE_SCALE, `${k}: the file's own /Measure`);
  const reopened = await open(t, saved, 'C:/ext/pages-reopened.pdf');
  for (const k of ['B', 'C', 'D', 'E', 'F']) assert.equal(byName(reopened, k)?.extBron?.nm, nm(k), `${k} is the external editor's`);
  assertFileCalibration(reopened, 'after the page operations and a save');
});

test('the loader\'s and the worker\'s pdf-lib reads keep the file\'s info dictionary', () => {
  // The worker's parse (pdf-lib-worker.js) is the same read off the main
  // thread, which node does not run: its options are checked here.
  const worker = readFileSync(new URL('./pdf-lib-worker.js', import.meta.url), 'utf8');
  // Both read through the reader for protected files (saver/protected-pdf.js
  // loadReadable), which passes the options on to PDFDocument.load.
  assert.match(worker, /loadReadable\(data, \{[^}]*updateMetadata: false[^}]*\}\)/u);
  const loader = readFileSync(new URL('./loader.js', import.meta.url), 'utf8');
  assert.match(loader, /loadReadable\(pdfBytes, \{[^}]*updateMetadata: false[^}]*\}\)/u);
  const reader = readFileSync(new URL('./saver/protected-pdf.js', import.meta.url), 'utf8');
  assert.match(reader, /PDFDocument\.load\(bytes, \{ \.\.\.options, ignoreEncryption: true \}\)/u);
});

// ── After a save, a markup the save wrote again is the editor's object ──
// The page render draws an unedited markup of the external editor from its
// own /AP, found by /NM in the file it renders (ap-render-state.js); on the
// tablet that is the saved file. A markup the save wrote again carries the
// editor's appearance there, at the place it was saved. Moved back by an
// undo after the save, it compared equal to the file as opened again: the
// page drew the saved copy at the moved place, which no markup owned (not
// selectable), the markup itself was left out of the drawing, and the next
// save kept the saved object, so the file kept the move.

test('moved, saved and moved back: not drawn from the saved /AP, and the next save writes it back', async (t) => {
  const ap = await import('./ap-render-state.js');
  const source = await sheet({ textBox: true });
  const filePath = 'C:/ext/moved-back.pdf';
  const doc = await open(t, source, filePath);
  const h = byName(doc, 'H');
  assert.equal(h.type, 'textbox');
  assert.ok(ap.gedelegeerd(doc).has(h.id), 'unedited: the page render draws it from its own /AP');
  const asRead = JSON.stringify(h);
  let saved = null;
  globalThis.__saverTest = { impl: { writeBinaryFileAtomic: (_p, data) => { saved = new Uint8Array(data); return true; } } };
  t.after(() => { globalThis.__saverTest = { impl: {} }; state.documents = []; });
  const rect = async (bytes) => (await stored(bytes)).markups[nm('H')].lookup(N('Rect'), PDFArray).asArray().map((v) => v.asNumber());

  // Moved 40 pt to the right and saved: the file holds the editor's object there.
  h.x += 40;
  assert.equal(await savePDF(filePath, { zonderHandtekeningVraag: true }), true);
  assert.deepEqual(await rect(saved), [140, 600, 340, 640]);

  // Moved back, as an undo does: every field as read.
  Object.assign(h, JSON.parse(asRead));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ap.gedelegeerd(doc).has(h.id), false, 'the editor draws it: the file no longer holds its own /AP');
  assert.ok(!(ap.apToonVoorPagina(doc, 1)?.nms || []).includes(nm('H')), 'the tablet page render does not show the saved copy');
  assert.ok(!(ap.nativeAnnotArgs(filePath, 0)?.annotAppearance || []).includes(nm('H')), 'nor the desktop page render');

  // The next save writes the markup where it is.
  saved = null;
  assert.equal(await savePDF(filePath, { zonderHandtekeningVraag: true }), true);
  assert.deepEqual(await rect(saved), [100, 600, 300, 640], 'the file follows the undo');
});

test('a length measurement moved, saved and moved back: the next save writes its /L as read', async (t) => {
  const source = await sheet({ textBox: true });
  const filePath = 'C:/ext/moved-back-length.pdf';
  const doc = await open(t, source, filePath);
  const d = byName(doc, 'D');
  assert.equal(d.type, 'measureDistance');
  const asRead = JSON.stringify(d);
  let saved = null;
  globalThis.__saverTest = { impl: { writeBinaryFileAtomic: (_p, data) => { saved = new Uint8Array(data); return true; } } };
  t.after(() => { globalThis.__saverTest = { impl: {} }; state.documents = []; });
  const line = async (bytes) => (await stored(bytes)).markups[nm('D')].lookup(N('L'), PDFArray).asArray().map((v) => v.asNumber());

  // 40 pt down the sheet (the model's y runs down the page).
  d.startY += 40;
  d.endY += 40;
  assert.equal(await savePDF(filePath, { zonderHandtekeningVraag: true }), true);
  assert.deepEqual(await line(saved), [50, 70, 450, 70]);

  Object.assign(d, JSON.parse(asRead));
  await new Promise((r) => setTimeout(r, 40));
  saved = null;
  assert.equal(await savePDF(filePath, { zonderHandtekeningVraag: true }), true);
  assert.deepEqual(await line(saved), [50, 110, 450, 110], 'the file follows the undo');
});
