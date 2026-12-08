// A drawing set with PDF layers, too large for a tablet to parse whole.
//
// A tablet reads a set over 192 MB through a small document of the objects
// the open-time reads look at (range-document.js); the pages' content and
// resources stay in the file. With layers in the file one question cannot be
// answered from that document: whether an optional content group that a
// markup's /OC points at, and that is not one of the editor's own layers, is
// used by page content (a drawing layer) or not (another program's markup
// layer). The answer is then "not known": nothing is adopted, the markup's
// /OC is written back as the file has it, and the group itself is left
// alone by a save.
//
// The real loadPDF by range from a staged copy, the real pdf-lib worker (run
// in this process), the real page read and the real save by range, on a
// synthetic set of 193 MB. Generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, PDFStream } from 'pdf-lib';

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

// The pdf-lib worker itself (pdf-lib-worker.js), run here: each Worker a
// fresh instance of the module. `workers` keeps what each was sent.
const workers = [];
let instance = 0;
globalThis.Worker = class {
  constructor(url) {
    const scope = { onmessage: null, postMessage: (data) => setTimeout(() => this.onmessage?.({ data }), 0) };
    this.scope = scope;
    this.bytes = 0;
    this.gone = false;
    workers.push(this);
    this.ready = (async () => {
      globalThis.self = scope;
      await import(`${new URL(url).href}?worker=${++instance}`);
    })();
  }
  postMessage(data) {
    if (data?.op === 'chunk') this.bytes += data.bytes.byteLength;
    if (data?.op === 'open' && data.bytes) this.bytes += data.bytes.byteLength;
    this.ready.then(() => { if (this.gone) return; globalThis.self = this.scope; this.scope.onmessage({ data }); });
  }
  terminate() { this.gone = true; }
};

// The staged copies the tablet reads by range (staged-range.js fetches
// http://ocudoc.localhost/<file>?range=a-b): file name -> bytes.
const staged = new Map();
const served = { bytes: 0, largest: 0 };
globalThis.fetch = async (url) => {
  const m = /^http:\/\/ocudoc\.localhost\/([^?]+)\?range=(\d+)-(\d+)$/.exec(String(url));
  const bytes = m && staged.get(decodeURIComponent(m[1]));
  if (!bytes) return new Response(null, { status: 404 });
  const begin = Number(m[2]);
  const end = Math.min(bytes.length, Number(m[3]) + 1);
  served.bytes += end - begin;
  served.largest = Math.max(served.largest, end - begin);
  return new Response(bytes.slice(begin, end), { status: 206 });
};

const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { createScaleRegion, invalidateScaleRegionCache, pixelsPerUnitFor } = await import('../annotations/scale-region.js');
const { loadBookmarksFromPdf } = await import('./outline-bookmarks.js');
const catalogReader = await import('./pdf-lib-catalog.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { ownMarkupList } = await import('./loader/own-markup-list.js');
const { markupIdClaims } = await import('./loader/markup-id-claims.js');
const { findImageAnnotationSources } = await import('./loader/annotation-image-sources.mjs');
const { readRangeDocument } = await import('./range-document.js');
const { trackMisses } = await import('./saver/range-save.js');
const lagen = await import('./saver/annotatie-lagen.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
const informed = [];
console.info = (...parts) => { informed.push(parts.map(String).join(' ')); };
const warned = [];
console.warn = (...parts) => { warned.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };

const N = (name) => PDFName.of(name);
const text = (object) => (object == null ? null : object.toString());
const MB = 1024 * 1024;

const MM100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm', method: 'ratio' };
const DETAIL = { page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' };
// Sheet 1: two Lengths, one across the region's edge and one inside it.
// Sheet 2: rectangles, named in the Text column by the case each stands for.
const SHEET1 = [
  { type: 'measureDistance', page: 1, startX: 150, startY: 150, endX: 330, endY: 150 },
  { type: 'measureDistance', page: 1, startX: 290, startY: 240, endX: 110, endY: 110 },
];
const box = (name, x, extra = {}) => ({ type: 'box', page: 2, x, y: 100, width: 60, height: 40, color: '#0055aa',
  fillColor: '#ffee00', fillOpacity: 0.35, lineWidth: 2, markupTextValue: name, ...extra });
const SHEET2 = [
  box('own', 40, { layer: 'elec' }),   // on a layer made in the editor
  box('foreign', 120),                 // on another program's markup layer, not adopted
  box('adopted', 200),                 // on another program's markup layer the editor's list names
  box('drawn', 280),                   // /OC points at a drawing layer's group
  box('member', 360),                  // /OC is a membership dictionary
  box('plain', 440),                   // on the editor's default layer
];
const PRESETS = [{ id: 'preset-heavy', name: 'Heavy', props: { lineWidth: 3, color: '#cc0000' } }];
const LAYERS = [{ id: 'elec', name: 'Electrical', color: '#00aa55' }];

let written = null;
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

async function saveWhole(doc) {
  written = null;
  globalThis.__saverTest = { impl: {
    writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
    writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
  } };
  const quiet = console.error;
  const errors = [];
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    const ok = await savePDF(doc.filePath, { zonderHandtekeningVraag: true }, doc);
    return { ok, bytes: written, errors };
  } finally { console.error = quiet; }
}

/** A value with what its references point at, `depth` levels down; a page is named by its reference only. */
function deep(context, value, depth = 2) {
  const object = value instanceof PDFRef ? context.lookup(value) : value;
  if (value instanceof PDFRef && object instanceof PDFDict && text(object.get(N('Type'))) === '/Page') return `page ${text(value)}`;
  if (object instanceof PDFStream) return `stream ${text(value)} ${text(object.dict.get(N('Length')))}`;
  if (depth > 0 && object instanceof PDFArray) return object.asArray().map((item) => deep(context, item, depth - 1));
  if (depth > 0 && object instanceof PDFDict) {
    return Object.fromEntries(object.entries().map(([key, item]) => [key.asString(), deep(context, item, depth - 1)]));
  }
  return text(object);
}

/**
 * What a file holds, for a comparison key by key: per page each annotation
 * dictionary (key -> the value as written) with its reference, by the name
 * in its Text column where it has one, and the page's viewports; the
 * catalog's entries (a referenced value with what it points at); the
 * optional content: /OCProperties four levels down and every group's own
 * dictionary by its reference.
 */
async function held(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = lib.context;
  const pages = lib.getPages().map((page) => {
    const annots = page.node.lookup(N('Annots'));
    const list = annots instanceof PDFArray ? annots.asArray() : [];
    const annotations = list.map((ref) => {
      const dict = context.lookup(ref);
      if (!(dict instanceof PDFDict)) return { ref: text(ref), value: text(dict) };
      return { ref: text(ref), ...Object.fromEntries(dict.entries().map(([key, value]) => [key.asString(), text(value)])) };
    });
    const named = {};
    for (const [i, ref] of list.entries()) {
      const name = context.lookup(ref)?.lookup?.(N('OPS_MarkupTextValue'))?.decodeText?.();
      if (name) named[name] = annotations[i];
    }
    return { annotations, named, viewports: deep(context, page.node.get(N('VP')), 3),
      resources: text(page.node.get(N('Resources'))), contents: text(page.node.get(N('Contents'))) };
  });
  const catalog = Object.fromEntries(lib.catalog.entries().map(([key, value]) => [key.asString().replace(/^\//, ''),
    value instanceof PDFRef ? { ref: text(value), at: deep(context, value, 3) } : text(value)]));
  const oc = lib.catalog.lookup(N('OCProperties'));
  const groups = {};
  if (oc instanceof PDFDict) {
    for (const ref of oc.lookup(N('OCGs'), PDFArray).asArray()) groups[text(ref)] = deep(context, ref, 3);
  }
  const fields = JSON.parse(JSON.stringify(catalogReader.readCatalogFields(lib)));
  return { pages, catalog, optionalContent: oc instanceof PDFDict ? deep(context, oc, 4) : null, groups, fields };
}

/** The groups of a file by their /Name. */
async function groupRefs(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = {};
  for (const ref of lib.catalog.lookup(N('OCProperties'), PDFDict).lookup(N('OCGs'), PDFArray).asArray()) {
    out[lib.context.lookup(ref).lookup(N('Name')).decodeText()] = ref;
  }
  return out;
}

const NOTE = 'QQ a note kept beside the drawing QQ';
const IMAGE_SIDE = 320;
// 16384 x 12352 one-byte samples: 193 MB, over the tablet's 192 MB.
const LARGE_IMAGE = [16384, 12352];

/**
 * The set: three sheets saved by the editor itself (a page scale, a region,
 * two Lengths, a preset, a markup layer with a rectangle on it), then given
 * what a layered plot and another program's markups add: a drawing layer
 * that every sheet's content draws under (sheet 1 through a resources
 * dictionary of its own object, sheets 2 and 3 through one written in the
 * page), another program's markup layer, one the editor's list already
 * names, a membership dictionary, and a rectangle pointing at each. `large`
 * puts a 193 MB image under the drawing layer on sheet 3 (`imageSize`: one of
 * another size, [width, height] in one-byte samples). Without `ownLayers`
 * the editor never wrote a layer into the file: the groups are the plot's
 * and the other program's only.
 */
async function layeredSet(filePath, { large = false, imageSize = large ? LARGE_IMAGE : null, ownLayers = true } = {}) {
  const blank = await PDFDocument.create();
  for (let p = 0; p < 3; p++) blank.addPage([792, 612]);
  L.setCachedPdfBytes(filePath, new Uint8Array(await blank.save()));
  const doc = show({ ...createDocument(filePath), pdfDoc: { numPages: 3 }, pageScales: { 1: { ...MM100 } } });
  doc.annotations = [createScaleRegion(DETAIL), ...[...SHEET1, ...SHEET2].map((m) => {
    const model = structuredClone(m);
    if (!ownLayers) delete model.layer;
    return createAnnotation(model);
  })];
  doc.stylePresets = structuredClone(PRESETS);
  if (ownLayers) doc.annotationLayers = structuredClone(LAYERS);
  doc.markupTextColumnName = 'Case';
  for (const page of [1, 2, 3]) { doc._loadedAnnotationPages.add(page); doc._annotationPagesReady.add(page); }
  recalculateAllMeasurements();
  const first = await saveWhole(doc);
  assert.equal(first.ok, true, `the fixture was saved ${first.errors.join(' | ')}`);
  state.documents = [];
  L.setCachedPdfBytes(filePath, undefined);

  const lib = await PDFDocument.load(first.bytes, { updateMetadata: false });
  const ctx = lib.context;
  const group = (name) => ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of(name) }));
  const drawing = group('E-POWR');
  const foreign = group('Review comments');
  const adopted = group('Site notes');
  const member = ctx.register(ctx.obj({ Type: 'OCMD', OCGs: [drawing], P: 'AnyOn' }));
  if (!ownLayers) {
    // A plot with layers that the editor never wrote a layer into.
    assert.equal(lib.catalog.get(N('OCProperties')), undefined, 'the fixture: no layer of the editor');
    lib.catalog.set(N('OCProperties'), ctx.obj({ OCGs: [], D: { Order: [] } }));
  }
  const oc = lib.catalog.lookup(N('OCProperties'), PDFDict);
  const own = oc.lookup(N('OCGs'), PDFArray).asArray();
  oc.set(N('OCGs'), ctx.obj([drawing, foreign, adopted, ...own]));
  const d = oc.lookup(N('D'), PDFDict);
  d.set(N('Order'), ctx.obj([drawing, foreign, adopted, ...own]));
  d.set(N('OFF'), ctx.obj([foreign]));
  if (ownLayers) lib.catalog.lookup(N('OPS_AnnotLayers'), PDFDict).lookup(N('Layers'), PDFArray).push(adopted);
  // Every sheet draws under the drawing layer.
  lib.getPages().forEach((page, index) => {
    const size = imageSize && index === 2 ? imageSize : [IMAGE_SIDE, IMAGE_SIDE];
    const samples = imageSize && index === 2 ? new Uint8Array(size[0] * size[1]) : H.noise(size[0] * size[1], index + 1);
    const image = ctx.register(ctx.stream(samples, {
      Type: 'XObject', Subtype: 'Image', Width: size[0], Height: size[1], ColorSpace: 'DeviceGray', BitsPerComponent: 8, OC: drawing,
    }));
    const resources = ctx.obj({ XObject: { Im1: image }, Properties: { MC0: drawing } });
    page.node.set(N('Resources'), index === 0 ? ctx.register(resources) : resources);
    page.node.set(N('Contents'), ctx.register(ctx.stream('/OC /MC0 BDC q 600 0 0 400 96 106 cm /Im1 Do Q EMC\n')));
  });
  const sheet2 = lib.getPage(1).node.lookup(N('Annots'), PDFArray);
  const named = (name) => sheet2.asArray().map((ref) => ctx.lookup(ref))
    .find((dict) => dict.lookup(N('OPS_MarkupTextValue'))?.decodeText?.() === name);
  named('foreign').set(N('OC'), foreign);
  if (ownLayers) named('adopted').set(N('OC'), adopted);
  named('drawn').set(N('OC'), drawing);
  named('member').set(N('OC'), member);
  // A stream the catalog names: part of what the reduced document copies.
  lib.catalog.set(N('OPS_TestNote'), ctx.register(ctx.stream(NOTE)));
  // A rectangle another program made, on its own markup layer.
  sheet2.push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [520, 400, 600, 460], C: [1, 0, 0], F: 4,
    BS: { W: 2 }, NM: PDFString.of('other-program-1'), T: PDFString.of('Reviewer'), Contents: PDFString.of('See RFI 12'),
    OC: foreign })));
  const bytes = new Uint8Array(await lib.save({ useObjectStreams: false }));
  if (large) assert.ok(bytes.length > L.TABLET_WHOLE_PARSE_MAX_BYTES, `the set is ${(bytes.length / MB).toFixed(0)} MB`);
  return bytes;
}

const turns = (ms = 40) => new Promise((r) => setTimeout(r, ms));

async function endPdfjs(doc) {
  try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
}

function closeAll(t) {
  t.after(async () => {
    for (const doc of state.documents) {
      L.cancelAnnotationLoading(doc);
      doc._pdfLibSource?.session?.close({ now: true });
      await endPdfjs(doc);
    }
    state.documents = [];
    globalThis.__loaderTest = null;
    staged.clear();
  });
}

const loaderHooks = (doc, extra) => ({
  setViewMode: async () => { await L.ensureAnnotationsForPage(1, doc); },
  loadBookmarksFromPdf: (pdfDoc) => loadBookmarksFromPdf(pdfDoc),
  showMessage: (message) => { said.push(String(message)); },
  ...extra,
});

/** loadPDF of `bytes` as a computer opens a drawing of this size: read whole. */
async function openWhole(bytes, filePath) {
  const doc = show(createDocument(filePath));
  said.length = 0;
  warned.length = 0;
  globalThis.__loaderTest = { impl: loaderHooks(doc, { isMobile: () => false }) };
  const quiet = console.error;
  console.error = () => {};
  try {
    await L.loadPDF(filePath, 0, bytes.slice(), { exactScopeGranted: true });
  } finally { console.error = quiet; }
  await doc._catalogApplied;
  await turns();
  return doc;
}

/**
 * loadPDF of the document `uri` as the tablet opens it: staged by the shell
 * as `file` and read by range from that copy, never whole.
 */
async function openOnTablet(bytes, uri, file) {
  staged.set(file, bytes);
  served.bytes = 0;
  served.largest = 0;
  workers.length = 0;
  const doc = show(createDocument(uri));
  said.length = 0;
  warned.length = 0;
  informed.length = 0;
  globalThis.__loaderTest = { impl: loaderHooks(doc, {
    isTauri: () => true,
    isMobile: () => true,
    nativeRenderAvailable: () => false,
    mobileDocumentStage: async () => ({ file, size: bytes.length, token: 'read-1', end: async () => {}, again: null }),
    offerBeforeOpen: async () => ({ asked: [], unsettled: [] }),
  }) };
  const errors = [];
  const quiet = console.error;
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    await L.loadPDF(uri, 0, null, { exactScopeGranted: true });
  } finally { console.error = quiet; }
  assert.ok(doc.pdfDoc, `the set opened ${errors.join(' | ')}`);
  await doc._catalogApplied;
  await turns();
  return doc;
}

/**
 * Save on the tablet: by range, the appended bytes handed to the shell
 * (here joined to the staged copy, as DocumentPlugin.appendCommit does, and
 * staged as the next version). Fails if anything reads or writes the whole
 * file.
 */
async function saveOnTablet(doc, bytes, nextFile) {
  let result = null;
  const whole = () => { throw new Error('a save by range read or wrote the whole file'); };
  globalThis.__saverTest = { impl: {
    isMobile: () => true,
    isTauri: () => true,
    writeBinaryFileAtomic: whole,
    writeBinaryFile: whole,
    readBinaryFile: whole,
    mobileDocumentAppend: async (_uri, token, increment, check) => {
      result = { bytes: H.concatBytes(bytes, increment), increment, check, token };
      staged.set(nextFile, result.bytes);
      return { file: nextFile, size: result.bytes.length, token: 'read-2', end: async () => {} };
    },
  } };
  const errors = [];
  const quiet = console.error;
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  said.length = 0;
  try {
    const ok = await savePDF(null, { zonderHandtekeningVraag: true }, doc);
    return { ok, errors, said: [...said], ...result };
  } finally { console.error = quiet; }
}

const sheetMarkups = (doc, page) => doc.annotations.filter((a) => a.page === page && a.type !== 'scaleRegion');
const named = (doc, name) => doc.annotations.find((a) => a.markupTextValue === name);

/** The keys of `after` that differ from `before` (a dictionary of held()). */
function keysChanged(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  return [...keys].filter((key) => (before || {})[key] !== (after || {})[key]).sort();
}

/**
 * A markup of a sheet that was read is written again from the model: a new
 * object with a new appearance stream, and an exact-values entry that also
 * names the colours a reopened model holds. Every other key must be as in
 * the file, and every exact value the file held must be the same. `moved`
 * allows the keys that follow its place.
 */
function assertWrittenAsFiled(before, after, what, { moved = false } = {}) {
  assert.ok(after, `${what}: still on the sheet`);
  const allowed = ['ref', '/AP', '/OPS_ExactV1', ...(moved ? ['/Rect', '/M'] : [])];
  assert.deepEqual(keysChanged(before, after).filter((key) => !allowed.includes(key)), [], `${what}: every key as in the file`);
  const exact = (entry) => JSON.parse(entry['/OPS_ExactV1'].slice(1, -1));
  for (const [key, value] of Object.entries(exact(before))) {
    if (moved && (key === 'y' || key === 'modifiedAt')) continue;
    assert.deepEqual(exact(after)[key], value, `${what}: exact ${key}`);
  }
  if (moved) assert.notEqual(after['/Rect'], before['/Rect'], `${what}: moved`);
}

// ─── The reduced document answers as the whole file does ─────────────────

test('layered set: every open-time reader answers from the reduced document as from the whole file, except the layer it cannot know', async () => {
  const bytes = await layeredSet('C:/layered/readers.pdf');
  const groups = await groupRefs(bytes);
  const whole = await PDFDocument.load(bytes, { updateMetadata: false });
  const source = H.bytesSource(bytes);
  assert.equal(await readRangeDocument(source), null, 'not made for a layered file unless asked: such a file is read whole where that fits');
  const small = await readRangeDocument(source, { optionalContent: true });
  assert.ok(small, 'the reduced document of a layered file');
  assert.ok(small.bytes.length < bytes.length / 4, `${small.bytes.length} of ${bytes.length} bytes`);
  const reduced = await PDFDocument.load(small.bytes, { updateMetadata: false });
  lagen.zonderPaginaInhoud(reduced.context);
  // Every lookup of an object the file has and the reduced document left out.
  const tracker = trackMisses(reduced.context, (n, g) => whole.context.indirectObjects.has(PDFRef.of(n, g)));

  const plain = (v) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x] : x instanceof Set ? [...x] : x)));
  const fromWhole = plain(catalogReader.readCatalogFields(whole));
  const fromReduced = plain(catalogReader.readCatalogFields(reduced));
  const foreignId = lagen.vreemdLaagId(groups['Review comments']);
  const adoptedId = lagen.vreemdLaagId(groups['Site notes']);
  assert.deepEqual(fromWhole.layers.lagen.map((l) => l.id), ['default', 'elec', adoptedId, foreignId], 'whole: the default layer, the layer made here, the one the list names, and the other program\'s');
  assert.deepEqual(fromReduced.layers.lagen, fromWhole.layers.lagen.filter((l) => l.id !== foreignId),
    'reduced: the same layers with the same values, without the one that cannot be known');
  for (const key of Object.keys(fromWhole)) {
    if (key !== 'layers') assert.deepEqual(fromReduced[key], fromWhole[key], `catalog field ${key}`);
  }
  assert.deepEqual(lagen.onbekendeOcgs(reduced.context), [groups['E-POWR'].tag, groups['Review comments'].tag],
    'the groups a markup points at that cannot be placed without page content: the drawing layer and the other program\'s markup layer');
  assert.deepEqual(lagen.onbekendeOcgs(whole.context), [], 'from the whole file every group is known');

  for (const page of [1, 2, 3]) {
    const a = plain(await extractAnnotationColors(page, whole, { deferRichText: true }));
    const b = plain(await extractAnnotationColors(page, reduced, { deferRichText: true }));
    const layerless = (entries) => entries.map(([key, value]) => {
      if (value?.layer !== foreignId) return [key, value];
      const { layer, ...rest } = value;
      return [key, rest];
    });
    if (page === 2) assert.ok(a.some(([, v]) => v?.layer === foreignId), 'whole: rectangles on the other program\'s layer');
    assert.deepEqual(b, layerless(a), `sheet ${page}: each markup's data, without the layer that cannot be known`);
    assert.deepEqual(plain(ownMarkupList(reduced, page)), plain(ownMarkupList(whole, page)), `sheet ${page}: the markup list`);
    assert.deepEqual(findImageAnnotationSources(page, reduced).length, findImageAnnotationSources(page, whole).length);
  }
  assert.deepEqual(markupIdClaims(reduced), markupIdClaims(whole), 'the ids every sheet lays claim to');
  assert.deepEqual([...tracker.missed], [], 'no reader looked up an object the reduced document left out');

  // The one reader that needs page resources, shown: the same document
  // without the mark walks them and finds them missing.
  const unmarked = await PDFDocument.load(small.bytes, { updateMetadata: false });
  const walked = trackMisses(unmarked.context, (n, g) => whole.context.indirectObjects.has(PDFRef.of(n, g)));
  catalogReader.readCatalogFields(unmarked);
  assert.ok(walked.missed.size > 0, 'unmarked, the layer reader looks for the page resources');
});

// ─── The tablet: open, read, change, save ────────────────────────────────

test('layered set over 192 MB on a tablet: its sheets are read with their data, and a save keeps what cannot be known as the file has it', async (t) => {
  const uri = 'content://provider/document/layered-large.pdf';
  const bytes = await layeredSet('C:/layered/large.pdf', { large: true });
  const filed = await held(bytes);
  const groups = await groupRefs(bytes);
  const foreignId = lagen.vreemdLaagId(groups['Review comments']);
  const adoptedId = lagen.vreemdLaagId(groups['Site notes']);
  closeAll(t);

  const doc = await openOnTablet(bytes, uri, 'read-1.pdf');
  await L.ensureAnnotationsForPage(2, doc);
  await L.ensureAnnotationsForPage(3, doc);
  assert.deepEqual(L.unreadMarkupSheets(doc), [], `no sheet is left unread ${warned.join(' | ')}`);
  assert.deepEqual(said.filter((m) => /could not be read|too large/i.test(m)), [], 'nothing is said about unread markups');
  assert.ok(served.bytes < 8 * MB, `read ${(served.bytes / MB).toFixed(1)} MB of the ${(bytes.length / MB).toFixed(0)} MB set`);
  assert.ok(workers.length >= 1 && workers.every((w) => w.bytes < 4 * MB), 'the worker got the reduced document');

  // Sheet 1: the Lengths with their stored values, the page scale, the region.
  const lengths = sheetMarkups(doc, 1);
  assert.equal(lengths.length, 2, 'two Lengths on sheet 1');
  const filedLengths = filed.pages[0].annotations.filter((a) => a['/OPS_MeasureValue']);
  assert.deepEqual(lengths.map((m) => `(${m.measureText})`), filedLengths.map((a) => a['/Contents']), 'each Length with the label the file holds');
  const scale = doc.pdfViewports?.[1]?.find((v) => v.paginaSchaal);
  assert.deepEqual([scale?.unit, scale?.pixelsPerUnit, scale?.ratio], ['mm', MM100.pixelsPerUnit, '1 mm = 100 mm'], 'sheet 1\'s scale');
  assert.deepEqual(doc.annotations.filter((a) => a.type === 'scaleRegion').map((r) => r.label), ['Detail 3'], 'the named region');
  assert.deepEqual(doc.stylePresets.map((p) => p.id), ['preset-heavy'], 'the style preset');
  assert.ok(informed.some((line) => line.includes('[loader] layers: 2 group(s)')), 'the groups that could not be placed are logged');
  // Layers: the editor's own and the one its list names; the other is not known.
  assert.deepEqual(doc.annotationLayers.map((l) => l.id), ['default', 'elec', adoptedId]);
  assert.equal(sheetMarkups(doc, 2).length, 7, 'seven rectangles on sheet 2');
  assert.equal(named(doc, 'own').layer, 'elec');
  assert.equal(named(doc, 'adopted').layer, adoptedId);
  for (const name of ['foreign', 'drawn', 'member', 'plain']) assert.equal(named(doc, name).layer, undefined, `"${name}" is on no layer of the editor`);

  // A new Length on sheet 1, and two rectangles moved.
  doc.annotations.push(createAnnotation({ type: 'measureDistance', page: 1, startX: 400, startY: 300, endX: 500, endY: 300 }));
  for (const name of ['foreign', 'own']) { named(doc, name).y += 150; named(doc, name).modifiedAt = new Date().toISOString(); }
  recalculateAllMeasurements();
  doc.modified = true;
  const out = await saveOnTablet(doc, bytes, 'read-2.pdf');
  assert.equal(out.ok, true, `the save by range goes through ${[...out.errors, ...out.said, ...warned.filter((w) => w.includes('[saver]'))].join(' | ')}`);
  assert.ok(out.increment.length < MB, `appended ${out.increment.length} bytes`);
  assert.equal(Buffer.compare(out.bytes.subarray(0, bytes.length), bytes), 0, 'the file as it was, with the update appended');
  if (H.tool('qpdf')) {
    const check = H.qpdfCheck(out.bytes);
    assert.equal(check.status, 0, `qpdf finds the saved set whole: ${check.stderr} ${check.stdout}`);
  }

  const saved = await held(out.bytes);
  // The optional content: every group's dictionary, their lists and states.
  assert.deepEqual(saved.optionalContent, filed.optionalContent, '/OCProperties as in the file, key by key');
  assert.deepEqual(saved.groups, filed.groups, 'every group\'s own dictionary as in the file');
  // The catalog: every entry.
  for (const key of new Set([...Object.keys(filed.catalog), ...Object.keys(saved.catalog)])) {
    assert.deepEqual(saved.catalog[key], filed.catalog[key], `catalog entry /${key}`);
  }
  // What the pages draw.
  for (const p of [0, 1, 2]) {
    assert.equal(saved.pages[p].resources, filed.pages[p].resources);
    assert.equal(saved.pages[p].contents, filed.pages[p].contents);
    assert.deepEqual(saved.pages[p].viewports, filed.pages[p].viewports, `sheet ${p + 1}: its scale and named region`);
  }
  // Sheet 1: the two Lengths key by key, and the new one beside them.
  assert.equal(saved.pages[0].annotations.length, filed.pages[0].annotations.length + 1, 'one more markup on sheet 1');
  for (const before of filed.pages[0].annotations) {
    assertWrittenAsFiled(before, saved.pages[0].annotations.find((a) => a['/NM'] === before['/NM']), `sheet 1 ${before['/Subtype']} ${before['/Contents']}`);
  }
  // Sheet 2: /OC of every rectangle as in the file, moved or not, and with it every other key.
  for (const name of ['own', 'foreign', 'adopted', 'drawn', 'member', 'plain']) {
    assert.equal(saved.pages[1].named[name]['/OC'], filed.pages[1].named[name]['/OC'], `"${name}": /OC as in the file`);
    assertWrittenAsFiled(filed.pages[1].named[name], saved.pages[1].named[name], `"${name}"`, { moved: name === 'own' || name === 'foreign' });
  }
  const other = (state) => state.pages[1].annotations.find((a) => a['/NM'] === '(other-program-1)');
  assert.equal(other(saved)['/OC'], other(filed)['/OC'], 'the other program\'s rectangle: /OC as in the file');

  // The user's own choice wins: moved to a layer made in the editor, the
  // rectangle gets that layer's group. The others stay as the file has them.
  assert.equal(doc._rangeSource?.token, 'read-2', `the document reads the saved version ${[...out.errors, ...warned].join(' | ')}`);
  named(doc, 'foreign').layer = 'elec';
  named(doc, 'foreign').modifiedAt = new Date().toISOString();
  // And the editor's own layers are the model's: one renamed, one made, with
  // a rectangle on it.
  doc.annotationLayers = [...doc.annotationLayers.map((l) => (l.id === 'elec' ? { ...l, name: 'Power' } : { ...l })),
    { id: 'mech', name: 'Mechanical', color: '#aa5500', visible: true, printable: true, locked: false }];
  doc.annotations.push(createAnnotation(box('made', 520, { layer: 'mech' })));
  doc.modified = true;
  const again = await saveOnTablet(doc, out.bytes, 'read-3.pdf');
  assert.equal(again.ok, true, `the second save goes through ${[...again.errors, ...again.said].join(' | ')}`);
  const second = await held(again.bytes);
  const ownGroup = filed.pages[1].named.own['/OC'];
  const madeGroup = second.pages[1].named.made['/OC'];
  assert.equal(second.pages[1].named.foreign['/OC'], ownGroup, '"foreign", moved to the editor\'s layer: that layer\'s group');
  for (const name of ['own', 'adopted', 'drawn', 'member', 'plain']) {
    assert.equal(second.pages[1].named[name]['/OC'], filed.pages[1].named[name]['/OC'], `"${name}": /OC as in the file after the second save`);
  }
  assert.equal(other(second)['/OC'], other(filed)['/OC']);
  // The groups: the renamed one renamed, the new one added at the end of
  // each list, every other group and every state as in the file.
  assert.ok(madeGroup && !(madeGroup in filed.groups), 'the new layer has a group of its own');
  assert.deepEqual(Object.keys(second.groups), [...Object.keys(filed.groups), madeGroup], '/OCGs: the file\'s groups in their order, then the new one');
  for (const [ref, group] of Object.entries(filed.groups)) {
    if (ref === ownGroup) assert.deepEqual(second.groups[ref], { ...group, '/Name': '(Power)' }, 'the renamed layer\'s group: only its name changed');
    else assert.deepEqual(second.groups[ref], group, `group ${ref} ${group['/Name']} as in the file`);
  }
  const lists = (state) => ({ order: state.optionalContent['/D']['/Order'].map((g) => g['/Name']), off: state.optionalContent['/D']['/OFF'].map((g) => g['/Name']),
    keys: Object.keys(state.optionalContent['/D']).sort() });
  assert.deepEqual(lists(second), { ...lists(filed), order: [...lists(filed).order.map((n) => (n === '(Electrical)' ? '(Power)' : n)), '(Mechanical)'] },
    'the order with the new layer at its end; what is switched off as in the file');
});

test('layered set over 192 MB whose reduced document cannot be made: the sheets stay unread, said as before', async (t) => {
  const uri = 'content://provider/document/layered-refused.pdf';
  const bytes = await layeredSet('C:/layered/refused.pdf', { large: true });
  // The length of the catalog's stream no longer holds: the reduced document is not made.
  const at = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).indexOf(NOTE, 0, 'latin1');
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).lastIndexOf(`/Length ${NOTE.length}`, at, 'latin1');
  assert.ok(at > 0 && head > 0 && at - head < 64, 'the fixture: the stream and its length');
  bytes.set(new TextEncoder().encode(`/Length ${NOTE.length - 9}`), head);
  assert.equal(await readRangeDocument(H.bytesSource(bytes), { optionalContent: true }), null);
  closeAll(t);
  const doc = await openOnTablet(bytes, uri, 'refused-1.pdf');
  await L.ensureAnnotationsForPage(2, doc);
  assert.deepEqual(L.unreadMarkupSheets(doc).map((s) => [s.page, s.cause]), [[1, 'too-large'], [2, 'too-large']]);
  assert.equal(sheetMarkups(doc, 1).length + sheetMarkups(doc, 2).length, 0, 'no markup enters the model without its data');
  assert.equal(said.filter((m) => /too large/i.test(m) || m === 'markupsUnreadDrawingTooLarge').length, 1, `said once ${said.join(' | ')}`);
  assert.ok(served.bytes < 8 * MB, 'and the set was not read whole');
});

test('layered set under 192 MB on a tablet: read whole as before, the other program\'s markup layer is known', async (t) => {
  const uri = 'content://provider/document/layered-medium.pdf';
  // 3072 x 3072 samples: 9 MB, read by range from its staged copy.
  const bytes = await layeredSet('C:/layered/medium.pdf', { imageSize: [3072, 3072] });
  assert.ok(bytes.length > L.STAGED_RANGE_BYTES && bytes.length < L.TABLET_WHOLE_PARSE_MAX_BYTES);
  const groups = await groupRefs(bytes);
  closeAll(t);
  const doc = await openOnTablet(bytes, uri, 'medium-1.pdf');
  await L.ensureAnnotationsForPage(2, doc);
  assert.deepEqual(L.unreadMarkupSheets(doc), []);
  assert.ok(workers.some((w) => w.bytes === bytes.length), 'the worker got the whole file');
  const foreignId = lagen.vreemdLaagId(groups['Review comments']);
  assert.deepEqual(doc.annotationLayers.map((l) => l.id), ['default', 'elec', lagen.vreemdLaagId(groups['Site notes']), foreignId]);
  assert.equal(named(doc, 'foreign').layer, foreignId, 'the rectangle is on the other program\'s layer');
  assert.equal(named(doc, 'drawn').layer, undefined, 'the drawing layer is no markup layer');
});

// ─── An /OC the editor has no layer for, on any save ─────────────────────

test('a markup whose /OC is a drawing layer\'s group or a membership dictionary keeps it through a whole-file save, changed or not', async (t) => {
  const bytes = await layeredSet('C:/layered/whole.pdf');
  const filed = await held(bytes);
  const groups = await groupRefs(bytes);
  closeAll(t);
  const doc = await openWhole(bytes, 'C:/layered/whole-open.pdf');
  await L.ensureAnnotationsForPage(2, doc);
  assert.equal(sheetMarkups(doc, 2).length, 7);
  assert.equal(named(doc, 'foreign').layer, lagen.vreemdLaagId(groups['Review comments']), 'read whole, the other program\'s markup layer is known');
  for (const name of ['drawn', 'member']) assert.equal(named(doc, name).layer, undefined, `"${name}" is on no layer of the editor`);
  // One moved, one left alone.
  named(doc, 'drawn').y += 150;
  named(doc, 'drawn').modifiedAt = new Date().toISOString();
  doc.modified = true;
  const first = await saveWhole(doc);
  assert.equal(first.ok, true, `the save goes through ${first.errors.join(' | ')}`);
  const saved = await held(first.bytes);
  for (const name of ['own', 'foreign', 'adopted', 'drawn', 'member', 'plain']) {
    assert.equal(saved.pages[1].named[name]['/OC'], filed.pages[1].named[name]['/OC'], `"${name}": /OC as in the file`);
  }
  assertWrittenAsFiled(filed.pages[1].named.drawn, saved.pages[1].named.drawn, '"drawn"', { moved: true });
  assertWrittenAsFiled(filed.pages[1].named.member, saved.pages[1].named.member, '"member"');
  assert.deepEqual(saved.groups[text(groups['E-POWR'])], filed.groups[text(groups['E-POWR'])], 'the drawing layer\'s group as in the file');

  // Moved to a layer made in the editor: that layer's group.
  named(doc, 'member').layer = 'elec';
  named(doc, 'member').modifiedAt = new Date().toISOString();
  doc.modified = true;
  const again = await saveWhole(doc);
  assert.equal(again.ok, true, `the second save goes through ${again.errors.join(' | ')}`);
  const second = await held(again.bytes);
  assert.equal(second.pages[1].named.member['/OC'], second.pages[1].named.own['/OC'], '"member", moved to the layer Electrical: that layer\'s group');
  assert.equal(second.pages[1].named.drawn['/OC'], filed.pages[1].named.drawn['/OC'], '"drawn": still the drawing layer\'s group');
});

test('the same in a file the editor never wrote a layer into', async (t) => {
  const bytes = await layeredSet('C:/layered/plot.pdf', { ownLayers: false });
  const filed = await held(bytes);
  const groups = await groupRefs(bytes);
  assert.deepEqual(Object.keys(groups), ['E-POWR', 'Review comments', 'Site notes']);
  closeAll(t);
  const doc = await openWhole(bytes, 'C:/layered/plot-open.pdf');
  await L.ensureAnnotationsForPage(2, doc);
  for (const name of ['drawn', 'member']) {
    assert.equal(named(doc, name).layer, undefined);
    named(doc, name).y += 150;
    named(doc, name).modifiedAt = new Date().toISOString();
  }
  doc.modified = true;
  const out = await saveWhole(doc);
  assert.equal(out.ok, true, `the save goes through ${out.errors.join(' | ')}`);
  const saved = await held(out.bytes);
  for (const name of ['foreign', 'drawn', 'member']) {
    assert.ok(filed.pages[1].named[name]['/OC']);
    assert.equal(saved.pages[1].named[name]['/OC'], filed.pages[1].named[name]['/OC'], `"${name}": /OC as in the file`);
  }
  for (const name of ['drawn', 'member']) assertWrittenAsFiled(filed.pages[1].named[name], saved.pages[1].named[name], `"${name}"`, { moved: true });
  for (const [ref, group] of Object.entries(filed.groups)) assert.deepEqual(saved.groups[ref], group, `group ${group['/Name']} as in the file`);
});
