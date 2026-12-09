// A save after the file could not be read whole.
//
// The loader reads a drawing in parts: its pages with PDF.js, and with
// pdf-lib (in a worker where there is one) each page's markup data and what
// the file holds beyond its pages. A part that was not read is not in the
// model. A save must then leave that part of the file as it is: it never
// writes "not read" as "read and empty", and never rewrites a markup from a
// model that lacks the markup's data.
//
// The real loadPDF, the real page read and the real saver on synthetic PDF
// bytes, as save-during-open.test.mjs. The pdf-lib worker is a stand-in here
// that runs the worker's own readers in this process and can be told to
// fail as a worker does: its open, one page's read, or the worker itself.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFRef } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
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

// ─── The stand-in for the pdf-lib worker (pdf-lib-worker.js) ─────────────
// The same messages and the same readers. `faults.open()` / `faults.colors
// (page)` return an error text to answer with, as the worker does when a
// read throws there; `faults.incomplete(page)` true marks a page's answer as
// read in part; `faults.dies(op)` true makes the worker fail as a whole (its
// onerror), after which the loader reads in place.
const { readCatalogFields: readCatalogFieldsReal } = await import('./pdf-lib-catalog.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { toCloneable } = await import('./pdf-lib-clone.js');
const { markupIdClaims } = await import('./loader/markup-id-claims.js');
const faults = { open: null, colors: null, dies: null, incomplete: null };
const asked = { colors: [] };
globalThis.Worker = class {
  constructor() { this.onmessage = null; this.onerror = null; this.pdf = null; this.gone = false; }
  postMessage(message) { setTimeout(() => { void this.handle(message); }, 0); }
  terminate() { this.gone = true; }
  async handle({ id, op, bytes, page, annotationKeys }) {
    if (this.gone) return;
    if (faults.dies?.(op, page)) { this.onerror?.({ message: 'the worker ended', preventDefault() {} }); return; }
    try {
      let result;
      if (op === 'open') {
        const fault = faults.open?.();
        if (fault) throw new Error(fault);
        this.pdf = await PDFDocument.load(new Uint8Array(bytes), { ignoreEncryption: true });
        result = { catalog: toCloneable(readCatalogFieldsReal(this.pdf), 'catalog'), parseMs: 0, catalogMs: 0, ownCatalog: null,
          markupIds: markupIdClaims(this.pdf), markupIdsMs: 0 };
      } else if (op === 'colors') {
        asked.colors.push(page);
        const fault = faults.colors?.(page);
        if (fault) throw new Error(fault);
        const map = await extractAnnotationColors(page, this.pdf, { storeSnippet: () => {}, deferRichText: true, annotationKeys });
        result = { colors: toCloneable(map, `page ${page}`), incomplete: map.incomplete === true || !!faults.incomplete?.(page), snippets: [], imageSources: 0,
          images: null, ms: 0, imagesMs: 0, list: null, listMs: 0 };
      } else {
        throw new Error(`Unknown request ${op}`);
      }
      if (!this.gone) this.onmessage?.({ data: { id, result: structuredClone(result) } });
    } catch (error) {
      if (!this.gone) this.onmessage?.({ data: { id, error: String(error?.message || error) } });
    }
  }
};

const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { createScaleRegion, invalidateScaleRegionCache, pixelsPerUnitFor } = await import('../annotations/scale-region.js');
const { loadBookmarksFromPdf } = await import('./outline-bookmarks.js');
const catalogReader = await import('./pdf-lib-catalog.js');

// The editor's own code logs each read; keep the test output quiet.
console.log = () => {};
console.info = () => {};
const warned = [];
console.warn = (...parts) => { warned.push(parts.map(String).join(' ')); };

const MM100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm', method: 'ratio' };
const DETAIL = { page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' };
// Sheet 1: a Length that crosses the region's edge, one inside it (drawn
// from bottom right to top left: its direction is the file's), an area, a
// polyline length. Sheet 2: a rectangle on a markup layer with its own fill
// opacity and a value in the Text column, and a note.
const SHEET1 = [
  { type: 'measureDistance', page: 1, startX: 150, startY: 150, endX: 330, endY: 150 },
  { type: 'measureDistance', page: 1, startX: 290, startY: 240, endX: 110, endY: 110 },
  { type: 'measureArea', page: 1, points: [{ x: 120, y: 120 }, { x: 340, y: 120 }, { x: 340, y: 200 }, { x: 120, y: 200 }] },
  { type: 'measurePerimeter', page: 1, points: [{ x: 130, y: 220 }, { x: 250, y: 230 }, { x: 350, y: 235 }] },
];
const SHEET2 = [
  { type: 'box', page: 2, x: 100, y: 100, width: 180, height: 90, color: '#0055aa', fillColor: '#ffee00', fillOpacity: 0.35,
    lineWidth: 2, layer: 'elec', customText: 'North' },
  { type: 'comment', page: 2, x: 400, y: 120, text: 'Check the tray height', color: '#ffcc00' },
];
const SPACE = { id: 'sp-zone-a', page: 1, name: 'Zone A', color: '#2f80ed', points: [{ x: 400, y: 100 }, { x: 700, y: 100 }, { x: 700, y: 400 }, { x: 400, y: 400 }] };
const PRESETS = [{ id: 'preset-heavy', name: 'Heavy', props: { lineWidth: 3, color: '#cc0000' } }];
const SEQUENCES = { 'D-\u0001': 4 };
const LAYERS = [{ id: 'elec', name: 'Electrical', color: '#00aa55' }];
const BOOKMARKS = [
  { id: 'bm-1', title: 'Plan', page: 1, top: null, left: null, zoom: null, parentId: null, expanded: true, bold: false, italic: false, color: null, sortOrder: 0 },
  { id: 'bm-2', title: 'Details', page: 2, top: null, left: null, zoom: null, parentId: null, expanded: true, bold: true, italic: false, color: null, sortOrder: 1 },
];
const COLUMNS = {
  markupTextColumnName: 'Zone',
  markupTextColumn2Name: 'Trade',
  markupChoiceColumn: { version: 1, name: 'Kind', options: ['Straight', 'Bend'] },
  markupChoiceColumn2: { version: 1, name: 'Phase', options: ['One', 'Two'] },
  markupNumberColumn: { version: 1, name: 'Qty' },
  markupNumberColumn2: { version: 1, name: 'Spare' },
  markupCheckmarkColumn: { version: 1, name: 'Checked' },
  markupFormulaColumn: { version: 1, name: 'Total', source: 'customNumber', multiplier: '2', offset: '0' },
  markupStatusSet: { version: 1, name: 'Site', statuses: [{ name: 'Open', color: '#ff0000' }, { name: 'Closed', color: '#00aa00' }] },
  formulaCaptions: { v: 1, columns: [{ name: 'Cost', expression: 'Length * 3', unit: '$', decimals: 2, lengthUnit: 'm' }] },
  assemblies: { v: 1, recipes: [{ id: 'asm_box', name: 'Box', lines: [{ name: 'Device', qty: 2, unit: 'each', unitPrice: 1.5 }] }] },
};
// The catalog entries each kind of data is kept in.
const CATALOG_KINDS = {
  'style presets': ['OPS_StylePresets'],
  'tool sequence counters': ['OPS_ToolSequences'],
  'the Text column': ['OPS_MarkupTextColumn'],
  'the second Text column': ['OPS_MarkupTextColumn2V1'],
  'the Choice column': ['OPS_MarkupChoiceColumnV1'],
  'the second Choice column': ['OPS_MarkupChoiceColumn2V1'],
  'the Number column': ['OPS_MarkupNumberColumnV1'],
  'the second Number column': ['OPS_MarkupNumberColumn2V1'],
  'the Checkmark column': ['OPS_MarkupCheckmarkColumnV1'],
  'the Formula column': ['OPS_MarkupFormulaColumnV1'],
  'the status set': ['OPS_MarkupStatusSetV1'],
  'formula columns and captions': ['OPS_FormulaCaptionsV1'],
  assemblies: ['OPS_AssembliesV1'],
  bookmarks: ['Outlines'],
  'markup layers': ['OCProperties', 'OPS_AnnotationLayers'],
};

let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
} };
const said = [];

function show(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  invalidateScaleRegionCache();
  return state.documents[0];
}

async function save(doc) {
  written = null;
  const quiet = console.error;
  const errors = [];
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    const ok = await savePDF(doc.filePath, { zonderHandtekeningVraag: true }, doc);
    return { ok, bytes: written, errors };
  } finally { console.error = quiet; }
}

const text = (object) => (object == null ? null : object.toString());

/** A value with what its references point at, `depth` levels down; a page is named by its reference only. */
function deep(context, value, depth = 2) {
  const object = value instanceof PDFRef ? context.lookup(value) : value;
  if (value instanceof PDFRef && object instanceof PDFDict && text(object.get(PDFName.of('Type'))) === '/Page') return `page ${text(value)}`;
  if (depth > 0 && object instanceof PDFArray) return object.asArray().map((item) => deep(context, item, depth - 1));
  if (depth > 0 && object instanceof PDFDict) {
    return Object.fromEntries(object.entries().map(([key, item]) => [key.asString(), deep(context, item, depth - 1)]));
  }
  return text(object);
}

/**
 * What a file holds, for a comparison key by key: per page each annotation
 * dictionary (key -> the value as written) with its reference, the page's
 * viewports and spaces; and the catalog's entries (a referenced value with
 * what it points at).
 */
async function held(bytes) {
  const lib = await PDFDocument.load(bytes.slice(), { updateMetadata: false });
  const context = lib.context;
  const pages = lib.getPages().map((page) => {
    const annots = page.node.lookup(PDFName.of('Annots'));
    const list = annots instanceof PDFArray ? annots.asArray() : [];
    return {
      annotations: list.map((ref) => {
        const dict = context.lookup(ref);
        if (!(dict instanceof PDFDict)) return { ref: text(ref), value: text(dict) };
        return { ref: text(ref), ...Object.fromEntries(dict.entries().map(([key, value]) => [key.asString(), text(value)])) };
      }),
      labels: list.map((ref) => context.lookup(ref)).filter((dict) => dict instanceof PDFDict && dict.get(PDFName.of('OPS_MeasureValue')))
        .map((dict) => dict.lookup(PDFName.of('Contents'))?.decodeText?.() ?? null),
      viewports: deep(context, page.node.get(PDFName.of('VP')), 3),
      spaces: deep(context, page.node.get(PDFName.of('OPS_Spaces')), 3),
    };
  });
  const catalog = Object.fromEntries(lib.catalog.entries().map(([key, value]) => [key.asString().replace(/^\//, ''),
    value instanceof PDFRef ? { ref: text(value), at: deep(context, value, 3) } : text(value)]));
  const fields = JSON.parse(JSON.stringify(catalogReader.readCatalogFields(lib)));
  return { pages, catalog, fields };
}

/** The measurements of a page as filed: label, value, unit and the line's ends. */
function measurements(page) {
  return page.annotations.filter((a) => a['/OPS_MeasureValue']).map((a) => ({
    label: a['/Contents'], value: a['/OPS_MeasureValue'], unit: a['/OPS_MeasureUnit'], line: a['/L'] ?? null, measure: !!a['/Measure'],
  }));
}

/** The drawing: two sheets holding each kind of data a save writes from the model. */
async function drawing(filePath, { change = null } = {}) {
  const blank = await PDFDocument.create();
  blank.addPage([792, 612]);
  blank.addPage([792, 612]);
  L.setCachedPdfBytes(filePath, new Uint8Array(await blank.save()));
  const doc = show({ ...createDocument(filePath), pdfDoc: { numPages: 2 }, pageScales: { 1: { ...MM100 } } });
  doc.annotations = [createScaleRegion(DETAIL), ...[...SHEET1, ...SHEET2].map((m) => createAnnotation(structuredClone(m)))];
  doc.spaces = [structuredClone(SPACE)];
  doc.stylePresets = structuredClone(PRESETS);
  doc.toolSequences = { ...SEQUENCES };
  doc.annotationLayers = structuredClone(LAYERS);
  doc.bookmarks = structuredClone(BOOKMARKS);
  Object.assign(doc, structuredClone(COLUMNS));
  for (const page of [1, 2]) { doc._loadedAnnotationPages.add(page); doc._annotationPagesReady.add(page); }
  recalculateAllMeasurements();
  const first = await save(doc);
  assert.equal(first.ok, true, `the fixture was saved ${first.errors.join(' | ')}`);
  state.documents = [];
  let bytes = new Uint8Array(first.bytes);
  if (change) {
    const lib = await PDFDocument.load(bytes, { updateMetadata: false });
    change(lib);
    bytes = new Uint8Array(await lib.save({ useObjectStreams: false }));
  }
  const filed = await held(bytes);
  // The fixture is sensitive: it holds every kind of data named above.
  for (const [kind, keys] of Object.entries(CATALOG_KINDS)) {
    assert.ok(keys.some((key) => filed.catalog[key] !== undefined), `the fixture holds ${kind} (${keys.join(' or ')})`);
  }
  assert.equal(filed.fields.ownViewports.length, 1, 'a named region');
  assert.equal(filed.fields.spaces.length, 1, 'a space');
  assert.equal(filed.fields.layers.lagen.length >= 1, true, 'a markup layer');
  assert.deepEqual(filed.pages[0].labels, ['1270 (?)', '1567', '0.88 m² (?)', '1556 mm (?)']);
  assert.equal(filed.pages[1].annotations.length, 2, 'two markups on sheet 2');
  return { bytes, filed };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const turns = (ms = 40) => new Promise((r) => setTimeout(r, ms));

/**
 * loadPDF of `bytes`. `view(doc)` is the first view of the document: by
 * default it reads sheet 1's markups, as the renderer does. Resolves once
 * the load and its whole-file reads have ended.
 */
async function open(bytes, filePath, { view } = {}) {
  const doc = show(createDocument(filePath));
  said.length = 0;
  warned.length = 0;
  asked.colors.length = 0;
  globalThis.__loaderTest = { impl: {
    setViewMode: async () => { if (view) await view(doc); else await L.ensureAnnotationsForPage(1, doc); },
    loadBookmarksFromPdf: (pdfDoc) => loadBookmarksFromPdf(pdfDoc),
    readCatalogFields: (lib) => catalogReader.readCatalogFields(lib),
    showMessage: (message) => { said.push(String(message)); },
    isMobile: () => false,
  } };
  const quiet = console.error;
  console.error = () => {};
  try {
    await L.loadPDF(filePath, 0, bytes.slice(), { exactScopeGranted: true });
  } finally { console.error = quiet; }
  await doc._catalogApplied;
  await turns();
  return doc;
}

async function endPdfjs(doc) {
  try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
}

function closeAll(t) {
  t.after(async () => {
    for (const doc of state.documents) { L.cancelAnnotationLoading(doc); await endPdfjs(doc); }
    state.documents = [];
    globalThis.__loaderTest = null;
    faults.open = null;
    faults.colors = null;
    faults.dies = null;
    faults.incomplete = null;
  });
}

const sheetMarkups = (doc, page) => doc.annotations.filter((a) => a.page === page && a.type !== 'scaleRegion');

/** Each kind of catalog data of `saved` against `filed`: the names of the kinds that differ. */
function kindsChanged(filed, saved) {
  const changed = [];
  for (const [kind, keys] of Object.entries(CATALOG_KINDS)) {
    try { for (const key of keys) assert.deepEqual(saved.catalog[key], filed.catalog[key]); } catch { changed.push(kind); }
  }
  return changed;
}

function assertFileKept(filed, saved, pages = [0, 1]) {
  for (const p of pages) {
    assert.deepEqual(saved.pages[p].annotations, filed.pages[p].annotations, `sheet ${p + 1}: every annotation dictionary as in the file opened, key by key`);
    assert.deepEqual(saved.pages[p].viewports, filed.pages[p].viewports, `sheet ${p + 1}: its scale and named regions`);
    assert.deepEqual(saved.pages[p].spaces, filed.pages[p].spaces, `sheet ${p + 1}: its spaces`);
  }
  assert.deepEqual(kindsChanged(filed, saved), [], 'every kind of catalog data as in the file opened');
  assert.deepEqual(Object.keys(filed.catalog).filter((key) => !(key in saved.catalog)), [], 'no catalog entry of the file is gone');
}

// ─── The control: the drawing read whole ─────────────────────────────────

test('read whole: a save writes the same measurements, the same catalog data and every markup with its data', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-a.pdf');
  closeAll(t);
  const doc = await open(bytes, 'C:/set/whole-a-open.pdf', { view: async (d) => { await L.ensureAnnotationsForPage(1, d); await L.ensureAnnotationsForPage(2, d); } });
  assert.equal(sheetMarkups(doc, 1).length, 4);
  assert.equal(sheetMarkups(doc, 2).length, 2);
  assert.equal(doc.annotations.filter((a) => a.type === 'scaleRegion').length, 1);
  assert.deepEqual(L.unreadMarkupSheets(doc), [], 'no sheet is left unread');
  const { ok, bytes: out } = await save(doc);
  assert.equal(ok, true);
  const saved = await held(out);
  assert.deepEqual(measurements(saved.pages[0]), measurements(filed.pages[0]), 'label, value, unit and direction of every measurement');
  assert.deepEqual(kindsChanged(filed, saved), []);
  const box = (state) => state.pages[1].annotations.find((a) => a['/Subtype'] === '/Square');
  for (const key of ['/OPS_FillOpacity', '/OC', '/OPS_MarkupTextValue', '/C', '/IC']) {
    assert.deepEqual(box(saved)[key], box(filed)[key], `the rectangle's ${key}`);
  }
});

// ─── F1: a sheet whose markup data could not be read ─────────────────────

test('the whole-file read fails in the worker: no sheet counts as read, and a save leaves every markup and every catalog entry as the file has them', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-b.pdf');
  closeAll(t);
  faults.open = () => 'Array buffer allocation failed';
  const doc = await open(bytes, 'C:/set/whole-b-open.pdf', { view: async (d) => { await L.ensureAnnotationsForPage(1, d); await L.ensureAnnotationsForPage(2, d); } });
  assert.ok(warned.some((line) => line.includes('pdf-lib read failed')), 'the failed read is logged');
  assert.equal(sheetMarkups(doc, 1).length, 0, 'sheet 1: no markup enters the model without its data');
  assert.equal(sheetMarkups(doc, 2).length, 0, 'sheet 2: the same');
  assert.deepEqual([...doc._annotationPagesReady], [], 'no sheet is ready for the saver');
  assert.deepEqual(L.unreadMarkupSheets(doc).map((s) => [s.page, s.cause]), [[1, 'unreadable'], [2, 'unreadable']]);
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  assertFileKept(filed, await held(out));
  assert.ok(!doc.modified);
});

test('one sheet\'s read fails in the worker, twice: that sheet stays the file\'s, and a change on another sheet is saved', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-c.pdf');
  closeAll(t);
  faults.colors = (page) => (page === 1 ? 'the page could not be read' : null);
  const doc = await open(bytes, 'C:/set/whole-c-open.pdf', { view: async (d) => { await L.ensureAnnotationsForPage(1, d); await L.ensureAnnotationsForPage(2, d); } });
  assert.equal(asked.colors.filter((p) => p === 1).length, 2, 'the sheet\'s read was tried a second time');
  assert.equal(sheetMarkups(doc, 1).length, 0, 'sheet 1: nothing in the model');
  assert.equal(doc._annotationPagesReady.has(1), false, 'sheet 1 is not ready');
  assert.equal(doc._annotationPagesReady.has(2), true, 'sheet 2 is');
  assert.deepEqual(L.unreadMarkupSheets(doc).map((s) => [s.page, s.cause]), [[1, 'unreadable']]);
  assert.equal(doc.annotations.filter((a) => a.type === 'scaleRegion').length, 1, 'the whole-file read went through');
  // A change on sheet 2.
  doc.annotations.push(createAnnotation({ type: 'box', page: 2, x: 300, y: 300, width: 50, height: 40, color: '#aa0000' }));
  doc.modified = true;
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  const saved = await held(out);
  assertFileKept(filed, saved, [0]);
  assert.equal(saved.pages[1].annotations.length, 3, 'the new rectangle is on sheet 2');
  const box = (s) => s.pages[1].annotations.find((a) => a['/Subtype'] === '/Square' && a['/OPS_FillOpacity']);
  for (const key of ['/OPS_FillOpacity', '/OC', '/OPS_MarkupTextValue']) assert.deepEqual(box(saved)[key], box(filed)[key], `sheet 2's first rectangle keeps ${key}`);
});

test('one sheet\'s read fails once: the second try reads it with its data', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-d.pdf');
  closeAll(t);
  let failures = 0;
  faults.colors = (page) => (page === 1 && failures++ === 0 ? 'the page could not be read' : null);
  const doc = await open(bytes, 'C:/set/whole-d-open.pdf');
  assert.equal(sheetMarkups(doc, 1).length, 4, 'sheet 1 is in the model');
  assert.equal(doc._annotationPagesReady.has(1), true);
  assert.deepEqual(L.unreadMarkupSheets(doc), []);
  const { ok, bytes: out } = await save(doc);
  assert.equal(ok, true);
  assert.deepEqual(measurements((await held(out)).pages[0]), measurements(filed.pages[0]), 'label, value, unit and direction of every measurement');
});

test('a new markup on a sheet whose markups could not be read: the save is refused in plain words and nothing is written', async (t) => {
  const { bytes } = await drawing('C:/set/whole-e.pdf');
  closeAll(t);
  faults.colors = (page) => (page === 1 ? 'the page could not be read' : null);
  const doc = await open(bytes, 'C:/set/whole-e-open.pdf', { view: async (d) => { await L.ensureAnnotationsForPage(1, d); await L.ensureAnnotationsForPage(2, d); } });
  doc.annotations.push(createAnnotation({ type: 'box', page: 1, x: 300, y: 300, width: 50, height: 40, color: '#aa0000' }));
  doc.modified = true;
  globalThis.__saverTest.impl.showMessage = (message) => { said.push(String(message)); };
  t.after(() => { delete globalThis.__saverTest.impl.showMessage; });
  const { ok, bytes: out, errors } = await save(doc);
  assert.notEqual(ok, true, 'not saved');
  assert.equal(out, null, 'nothing written');
  const words = [...said, ...errors].join(' | ');
  // The test's translator hands back the words without filling them in.
  assert.match(words, /The markups already on sheet (1|\{\{page\}\}) could not be read/, `the refusal names the sheet: ${words}`);
  assert.doesNotMatch(words, /changed while saving/i, 'and does not say the document changed');
  assert.ok(doc.modified, 'the drawing stays marked as changed');
});

test('an entry of /Annots that is not a dictionary: the sheet is read whole and every markup after it keeps its data', async (t) => {
  // Some programs leave a null where an annotation was removed.
  const { bytes, filed } = await drawing('C:/set/whole-g.pdf', { change: (lib) => {
    const annots = lib.getPages()[0].node.lookup(PDFName.of('Annots'));
    annots.insert(0, PDFNull);
  } });
  closeAll(t);
  assert.equal(filed.pages[0].annotations[0].value, 'null', 'the fixture: a null leads sheet 1\'s annotations');
  const doc = await open(bytes, 'C:/set/whole-g-open.pdf');
  assert.equal(sheetMarkups(doc, 1).length, 4, 'sheet 1 is in the model');
  assert.equal(doc._annotationPagesReady.has(1), true);
  assert.deepEqual(L.unreadMarkupSheets(doc), []);
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  const saved = await held(out);
  assert.deepEqual(measurements(saved.pages[0]), measurements(filed.pages[0]), 'label, value, unit and direction of every measurement');
  assert.deepEqual(saved.pages[0].labels, filed.pages[0].labels);
});

test('a sheet\'s read that stopped part way: the sheet stays the file\'s, whole', async (t) => {
  // The worker says the page's map is not the whole page's.
  const { bytes, filed } = await drawing('C:/set/whole-g2.pdf');
  closeAll(t);
  faults.incomplete = (page) => page === 1;
  const doc = await open(bytes, 'C:/set/whole-g2-open.pdf', { view: async (d) => { await L.ensureAnnotationsForPage(1, d); await L.ensureAnnotationsForPage(2, d); } });
  assert.equal(sheetMarkups(doc, 1).length, 0, 'sheet 1: nothing in the model, not even the markups whose data was read');
  assert.equal(doc._annotationPagesReady.has(1), false);
  assert.deepEqual(L.unreadMarkupSheets(doc).map((s) => [s.page, s.cause]), [[1, 'unreadable']]);
  assert.equal(sheetMarkups(doc, 2).length, 2, 'sheet 2 is read');
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  assertFileKept(filed, await held(out), [0]);
});

test('the page reader says so when it could not get through a dictionary, and skips what is no dictionary', async () => {
  const lib = await PDFDocument.create();
  const page = lib.addPage([600, 400]);
  const square = (x) => lib.context.register(lib.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [x, 10, x + 50, 60], C: [1, 0, 0] }));
  const broken = lib.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [200, 10, 250, 60] });
  broken.get = () => { throw new Error('unreadable dictionary'); };
  page.node.set(PDFName.of('Annots'), lib.context.obj([PDFNull, square(10), lib.context.obj(7), square(100)]));
  const whole = await extractAnnotationColors(1, lib, { storeSnippet: () => {} });
  assert.notEqual(whole.incomplete, true, 'a null and a number among the annotations: the page is read whole');
  assert.equal(whole.size, 2, 'both rectangles have their data');
  page.node.set(PDFName.of('Annots'), lib.context.obj([square(10), lib.context.register(broken), square(100)]));
  const part = await extractAnnotationColors(1, lib, { storeSnippet: () => {} });
  assert.equal(part.incomplete, true, 'a dictionary that cannot be read: the map is marked as not the whole page\'s');
});

// A value of a markup that is not the dictionary it should be. The markup
// is read with its other data and the sheet whole; a save writes the markup
// from the model, so the malformed value is replaced by a well-formed one or
// leaves the file. Its neighbours are written exactly as when the file had
// no such value.
for (const [key, how, malformed] of [
  ['BS', 'a border style that is a number', (lib) => lib.context.obj(7)],
  ['AP', 'an appearance that is a name', () => PDFName.of('None')],
  ['AP', 'an appearance whose /N is a number', (lib) => lib.context.obj({ N: 5 })],
  ['Measure', 'a measure entry that is a name', () => PDFName.of('Metric')],
]) {
  test(`${how}: the markup is read with its other data, the sheet whole, and its neighbours are saved unchanged`, async (t) => {
    const name = `C:/set/whole-m-${key}-${how.length}`;
    const plain = await drawing(`${name}.pdf`);
    const { bytes, filed } = await drawing(`${name}.pdf`, { change: (lib) => {
      const annots = lib.getPages()[0].node.lookup(PDFName.of('Annots'));
      lib.context.lookup(annots.get(1)).set(PDFName.of(key), malformed(lib));
    } });
    closeAll(t);
    // The same drawing without the malformed value, opened and saved.
    const reference = await held((await save(await open(plain.bytes, `${name}-ref.pdf`))).bytes);
    await endPdfjs(state.documents[0]);
    const doc = await open(bytes, `${name}-open.pdf`);
    assert.equal(sheetMarkups(doc, 1).length, 4, 'sheet 1 is in the model');
    assert.equal(doc._annotationPagesReady.has(1), true);
    assert.deepEqual(L.unreadMarkupSheets(doc), []);
    const { ok, bytes: out, errors } = await save(doc);
    assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
    const saved = await held(out);
    // The reference is a second drawing, built a moment apart: its creation
    // dates can fall in the next second. Each neighbour keeps its own instead.
    const comparable = (a) => { const { ref, '/NM': nm, '/OPS_MarkupIdV1': id, '/OPS_ExactV1': exact, '/AP': ap, '/M': m, '/CreationDate': created, ...rest } = a; return rest; };
    for (const i of [0, 2, 3]) {
      assert.deepEqual(comparable(saved.pages[0].annotations[i]), comparable(reference.pages[0].annotations[i]), `neighbour ${i + 1}: key by key as without the malformed value`);
      assert.deepEqual(saved.pages[0].annotations[i]['/NM'], filed.pages[0].annotations[i]['/NM'], `neighbour ${i + 1} keeps its name`);
      assert.deepEqual(saved.pages[0].annotations[i]['/CreationDate'], filed.pages[0].annotations[i]['/CreationDate'], `neighbour ${i + 1} keeps its creation date`);
    }
    const mine = saved.pages[0].annotations[1];
    const was = filed.pages[0].annotations[1];
    for (const kept of ['/OPS_MeasureValue', '/OPS_MeasureUnit', '/Contents', '/L', '/NM', '/OPS_MarkupIdV1', '/OC', '/C']) {
      assert.deepEqual(mine[kept], was[kept], `the markup keeps ${kept}`);
    }
    // What the malformed value became.
    const now = mine[`/${key}`];
    assert.notEqual(now, was[`/${key}`], 'the malformed value is not written back');
    assert.ok(now === undefined || /^<<|^\d+ \d+ R$/.test(now), `/${key} is now a dictionary, a reference to one, or gone: ${now}`);
    t.diagnostic(`/${key}: ${was[`/${key}`]} -> ${now === undefined ? '(not in the file)' : now.replace(/\s+/g, ' ').slice(0, 80)}`);
  });
}

test('the words for an unread sheet: by cause, with the sheet\'s number, in every language that has them', async () => {
  const { unreadSheetNotice, unreadDrawingNotice, unreadSheetSaveRefusal } = await import('./unread-markups-words.js');
  const { readFileSync, readdirSync } = await import('node:fs');
  const locales = new URL('../i18n/locales/', import.meta.url);
  const english = JSON.parse(readFileSync(new URL('en/common.json', locales), 'utf8'));
  const fill = (words, vars = {}) => String(words).replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name]));
  const used = new Set();
  const t = (key, { defaultValue, ...vars } = {}) => {
    used.add(key);
    assert.equal(english[key], defaultValue, `${key}: the words in the code are the English file's`);
    return fill(english[key], vars);
  };
  assert.equal(unreadSheetNotice(t, 'unreadable', 12), 'The markups on sheet 12 could not be read. They stay in the file as they are, and new markups on this sheet cannot be saved. Close the drawing and open it again.');
  assert.equal(unreadSheetNotice(t, 'too-large', 12), 'This set is too large for the tablet to read its markups. They stay in the file as they are, and new markups on this sheet cannot be saved here. Open it on a computer.');
  assert.equal(unreadDrawingNotice(t, 'unreadable'), 'The markups of this drawing could not be read. They stay in the file as they are, and new markups on sheets that already have markups or links cannot be saved. Close the drawing and open it again.');
  assert.equal(unreadDrawingNotice(t, 'too-large'), 'This set is too large for the tablet to read its markups. They stay in the file as they are, and new markups on sheets that already have markups or links cannot be saved here. Open it on a computer.');
  // Every notice says before anyone works on the sheet that new markups there cannot be saved.
  for (const words of [unreadSheetNotice(t, 'unreadable', 1), unreadSheetNotice(t, 'too-large', 1), unreadDrawingNotice(t, 'unreadable'), unreadDrawingNotice(t, 'too-large')]) {
    assert.match(words, /stay in the file as they are, and new markups on .* cannot be saved/);
  }
  assert.match(unreadSheetSaveRefusal(t, 'unreadable', 3), /^The markups already on sheet 3 could not be read, so what was added on that sheet cannot be saved with them\./);
  assert.match(unreadSheetSaveRefusal(t, 'too-large', 3), /sheet 3.*Open the set on a computer/);
  assert.doesNotMatch(unreadSheetNotice(t, 'too-large', 12) + unreadDrawingNotice(t, 'too-large') + unreadSheetSaveRefusal(t, 'too-large', 3), /open it again/, 'a set refused for its size is not told to open again');
  // A language that has the neighbouring tablet words has these too.
  for (const language of readdirSync(locales)) {
    let words;
    try { words = JSON.parse(readFileSync(new URL(`${language}/common.json`, locales), 'utf8')); } catch { continue; }
    if (!('tabletSetOpenAgain' in words)) continue;
    for (const key of [...used, 'bookmarksUnreadSave']) {
      assert.equal(typeof words[key], 'string', `${language}: ${key}`);
      assert.equal(/\{\{page\}\}/.test(words[key]), /\{\{page\}\}/.test(english[key]), `${language}: ${key} names the sheet where the English does`);
    }
  }
});

// ─── F2: what the file holds beyond its pages, not read ──────────────────

test('the whole-file read fails: a save keeps each kind of catalog data the file holds', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-h.pdf');
  closeAll(t);
  faults.open = () => 'Array buffer allocation failed';
  const doc = await open(bytes, 'C:/set/whole-h-open.pdf', { view: async () => {} });
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  const saved = await held(out);
  assert.deepEqual(kindsChanged(filed, saved), [], 'the kinds of catalog data a save changed');
  assert.deepEqual(Object.keys(filed.catalog).filter((key) => !(key in saved.catalog)), [], 'no catalog entry of the file is gone');
  assert.deepEqual(saved.fields, filed.fields, 'and every whole-file field reads as before');
});

test('a load that ends before its whole-file reads: a save keeps each kind of catalog data, the bookmarks too', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-i.pdf');
  closeAll(t);
  const doc = await open(bytes, 'C:/set/whole-i-open.pdf', { view: async () => { throw new Error('the view failed'); } });
  assert.deepEqual(said, ['failedToLoadPdf'], 'the failed open is said');
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  const saved = await held(out);
  assert.deepEqual(kindsChanged(filed, saved), [], 'the kinds of catalog data a save changed');
  assert.deepEqual(Object.keys(filed.catalog).filter((key) => !(key in saved.catalog)), [], 'no catalog entry of the file is gone');
  assert.deepEqual(saved.fields, filed.fields, 'and every whole-file field reads as before');
});

test('made while the file\'s were not read: a style preset, a sequence number and a markup layer are saved beside the file\'s', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-j.pdf');
  closeAll(t);
  faults.open = () => 'Array buffer allocation failed';
  const doc = await open(bytes, 'C:/set/whole-j-open.pdf', { view: async () => {} });
  doc.stylePresets = [{ id: 'preset-new', name: 'Thin', props: { lineWidth: 1, color: '#0000cc' } }];
  doc.toolSequences = { 'D-\u0001': 2, 'E-\u0001': 7 };
  doc.annotationLayers = [{ id: 'mech', name: 'Mechanical', color: '#aa5500' }];
  doc.modified = true;
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  const saved = await held(out);
  assert.deepEqual(saved.fields.stylePresets.map((p) => p.id), ['preset-heavy', 'preset-new'], 'the file\'s preset and the new one');
  assert.deepEqual(saved.fields.stylePresets[0], filed.fields.stylePresets[0], 'the file\'s preset unchanged');
  assert.deepEqual(saved.fields.toolSequences, { 'D-\u0001': 4, 'E-\u0001': 7 }, 'the file\'s counter keeps its higher value, the new one is added');
  assert.deepEqual(saved.fields.layers.lagen.map((l) => l.id).sort(), [...filed.fields.layers.lagen.map((l) => l.id), 'mech'].sort(), 'the file\'s layers and the new one');
  for (const layer of filed.fields.layers.lagen) {
    assert.deepEqual(saved.fields.layers.lagen.find((l) => l.id === layer.id), layer, `the file's layer ${layer.id} unchanged`);
  }
  assert.deepEqual(saved.pages[1].annotations, filed.pages[1].annotations, 'sheet 2\'s markups, one of them on the file\'s layer, as filed');
});

test('a bookmark made while the file\'s were not read: the save is refused in plain words', async (t) => {
  const { bytes } = await drawing('C:/set/whole-k.pdf');
  closeAll(t);
  const doc = await open(bytes, 'C:/set/whole-k-open.pdf', { view: async () => { throw new Error('the view failed'); } });
  doc.bookmarks = [{ id: 'bm-new', title: 'Mine', page: 1, top: null, left: null, zoom: null, parentId: null, expanded: true, bold: false, italic: false, color: null, sortOrder: 0 }];
  doc.modified = true;
  globalThis.__saverTest.impl.showMessage = (message) => { said.push(String(message)); };
  t.after(() => { delete globalThis.__saverTest.impl.showMessage; });
  said.length = 0;
  const { ok, bytes: out, errors } = await save(doc);
  assert.notEqual(ok, true, 'not saved');
  assert.equal(out, null, 'nothing written');
  assert.match([...said, ...errors].join(' | '), /bookmarks/i, 'the refusal names the bookmarks');
});

// Last: once a worker has failed as a whole, the loader reads in place for
// the rest of the run (pdf-lib-session.js), and the worker's faults above no
// longer apply.
test('the worker ends and the file cannot be read in place either: the sheet stays the file\'s', async (t) => {
  const { bytes, filed } = await drawing('C:/set/whole-f.pdf');
  closeAll(t);
  const doc = await open(bytes, 'C:/set/whole-f-open.pdf', { view: async (d) => {
    await L.ensureAnnotationsForPage(1, d);
    // The worker dies at sheet 2's read; the parse in place then fails.
    faults.dies = (op) => op === 'colors';
    const whole = PDFDocument.load;
    PDFDocument.load = async () => { throw new Error('out of memory'); };
    try { await L.ensureAnnotationsForPage(2, d); } finally { PDFDocument.load = whole; }
  } });
  assert.equal(sheetMarkups(doc, 1).length, 4, 'sheet 1 was read');
  assert.equal(sheetMarkups(doc, 2).length, 0, 'sheet 2: nothing in the model');
  assert.equal(doc._annotationPagesReady.has(2), false, 'sheet 2 is not ready');
  const { ok, bytes: out, errors } = await save(doc);
  assert.equal(ok, true, `the save goes through ${errors.join(' | ')}`);
  const saved = await held(out);
  assert.deepEqual(saved.pages[1].annotations, filed.pages[1].annotations, 'sheet 2: every annotation dictionary as in the file opened');
  assert.deepEqual(measurements(saved.pages[0]), measurements(filed.pages[0]), 'sheet 1: its measurements as filed');
});
