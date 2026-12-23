// A markup save by range (saver/range-save.js) writes what the whole-file
// save writes: the same markups, appearances, measurements, calibration and
// photo attachments, after save and reopen, for a set in each
// cross-reference form (classic table, cross-reference stream with object
// streams, hybrid, earlier updates on a /Prev chain, linearized). The real
// saver runs both ways on the same edits; the range save never reads the
// whole file and only appends. Where qpdf and poppler are installed, they
// check the result independently and render it. Generated PDFs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFArray, PDFRef } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { loadFileAttachmentContents } = await import('./loader/capture-load.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { ratioPixelsPerUnit } = await import('../annotations/scale-entry.js');
const { makePhoto } = await import('../annotations/capture.js');
const { exifJpeg, tinyPng } = await import('../annotations/capture.testhulp.mjs');
const { createPolylengthMeasurement } = await import('../tools/measure-extra-creators.js');
const { rangeSaveBlocker, openRangeSave } = await import('./saver/range-save.js');
const { readRangeSaveDocument } = await import('./range-document.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};

const QPDF = H.tool('qpdf');
const POPPLER = H.tool('pdftoppm') && H.tool('pdfinfo');
const FT_48 = { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:48' };
const FT_96 = { pixelsPerUnit: ratioPixelsPerUnit(96, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:96' };

// New /NM names come from crypto.randomUUID: the same sequence for each
// save, so two saves of the same edits name the same markups alike.
let uuidCount = 0;
const realUuid = globalThis.crypto.randomUUID.bind(globalThis.crypto);
globalThis.crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++uuidCount).padStart(12, '0')}`;
void realUuid;

function openDocument(annotations, { ready = [1, 2], pageScales = {}, ...extra } = {}) {
  state.documents = [{ id: `range-${Math.random()}`, filePath: 'content://provider/document/set.pdf', pdfDoc: {},
    currentPage: 1, annotations, pageRotations: {}, pageScales, _annotationPagesReady: new Set(ready),
    textEdits: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  uuidCount = 0;
  return state.documents[0];
}

/**
 * The whole-file save (a full rewrite), as on a computer or a smaller set,
 * to the document's own file: the models then follow the file just written,
 * as in an editing session. Returns { bytes, doc }.
 */
async function saveWhole(bytes, annotations, options) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  const doc = openDocument(annotations, { filePath: 'C:/range/whole.pdf', ...options });
  recalculateAllMeasurements();
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true, 'the whole-file save wrote');
  return { bytes: new Uint8Array(saved), doc };
}

/**
 * The save by range: the saver reads the set through a range source and
 * hands the appended bytes to the native side (here: joined to the source,
 * as DocumentPlugin.appendCommit does). Fails if anything reads the whole file.
 */
async function saveByRange(bytes, annotations, options) {
  const source = H.bytesSource(bytes, 'read-1');
  let result = null;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole,
    writeBinaryFileAtomic: whole, writeBinaryFile: whole,
    mobileDocumentAppend: async (uri, token, increment, check) => {
      assert.equal(token, 'read-1', 'appends to the staged read it came from');
      result = { bytes: H.concatBytes(bytes, increment), increment, check };
      return { file: 'read-2.pdf', size: result.bytes.length, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc, previous, generation) => {
      assert.equal(previous, source);
      doc._rangeSource = H.bytesSource(result.bytes, generation.token);
      doc.pdfDoc = {};
    },
  } };
  const doc = openDocument(annotations, { _rangeSource: source, ...options });
  recalculateAllMeasurements();
  const ok = await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true });
  return { ok, ...result, source, doc };
}

async function reopen(bytes, pages = [1, 2]) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pdfLibDoc = await PDFDocument.load(bytes.slice());
    const models = [];
    for (const pageNum of pages) {
      const page = await doc.getPage(pageNum);
      const colors = await extractAnnotationColors(pageNum, pdfLibDoc);
      const annots = await page.getAnnotations();
      await loadFileAttachmentContents(annots, doc);
      for (const annotation of annots) {
        const model = await convertPdfAnnotation(annotation, pageNum, page.getViewport({ scale: 1 }), new Map(), colors);
        if (model && !model.__textboxLeader) models.push(model);
      }
    }
    return models;
  } finally {
    await task.destroy();
  }
}

// What a reopened model is, without the moment it was saved and the id a
// reopen gives a markup that stores none (the stored ones are compared in
// savedContent).
const modelView = (models) => JSON.parse(JSON.stringify(models.map((m) => {
  const copy = { ...m };
  for (const k of ['modifiedAt', 'modified', 'modifiedDate', 'createdAt']) delete copy[k];
  delete copy.id;
  // Where it came from in the file: its object number, which a rewrite may
  // give differently.
  if (copy.pdfSource) copy.pdfSource = { nm: copy.pdfSource.nm };
  return copy;
})));

async function initialMarkups() {
  const base = { author: 'Field engineer' };
  const jpeg = exifJpeg('2026:11:20 08:30:00');
  const tray = createAnnotation({ ...base, page: 1, type: 'polyline', points: [{ x: 120, y: 200 }, { x: 420, y: 200 }, { x: 420, y: 480 }],
    color: '#0f766e', strokeColor: '#0f766e', subject: 'Cable tray 600 mm' });
  const run = createPolylengthMeasurement([{ x: 140, y: 600 }, { x: 540, y: 600 }, { x: 540, y: 720 }]);
  run.page = 1; run.subject = 'Feeder F-12';
  const area = createAnnotation({ ...base, page: 1, type: 'measureArea', points: [{ x: 600, y: 120 }, { x: 900, y: 120 },
    { x: 900, y: 380 }, { x: 600, y: 380 }], strokeColor: '#ff0000', subject: 'Hall A' });
  const dist = createAnnotation({ ...base, page: 2, type: 'measureDistance', startX: 100, startY: 300, endX: 700, endY: 300,
    strokeColor: '#ff0000', subject: 'Busway run' });
  const cloud = createAnnotation({ ...base, page: 2, type: 'cloud', x: 300, y: 420, width: 220, height: 120,
    color: '#dc2626', strokeColor: '#dc2626', subject: 'RFI 17' });
  cloud.capturePhotos = [makePhoto(jpeg, { name: 'IMG_0412.jpg', mimeType: 'image/jpeg', width: 4032, height: 3024, date: '2026-11-20T08:30:00' })];
  const box = createAnnotation({ ...base, page: 3, type: 'box', x: 80, y: 100, width: 120, height: 60,
    color: '#2563eb', strokeColor: '#2563eb', subject: 'Not loaded in the edit session' });
  const note = createAnnotation({ ...base, page: 1, type: 'textbox', x: 700, y: 520, width: 220, height: 50,
    text: 'PDU-3 moves to row C', color: '#000000', strokeColor: '#000000', fontSize: 12, fontFamily: 'Helvetica' });
  return [tray, run, area, dist, cloud, box, note];
}

/**
 * The edits of a site walk on a reopened set: move one markup, delete one,
 * add a measurement, a box with a photo and a count of three, and change the
 * calibration of page 1.
 */
async function edit(models) {
  const png = await H.pngBytes();
  const out = models.filter((m) => m.subject !== 'Busway run');
  const tray = out.find((m) => m.subject === 'Cable tray 600 mm');
  tray.points = tray.points.map((p) => ({ x: p.x + 12.5, y: p.y - 7.25 }));
  const added = createAnnotation({ author: 'Field engineer', page: 2, type: 'measureDistance',
    startX: 150, startY: 650, endX: 950, endY: 650, strokeColor: '#ff0000', subject: 'Busway run (revised)' });
  const photo = createAnnotation({ author: 'Field engineer', page: 1, type: 'box', x: 820, y: 640, width: 90, height: 60,
    color: '#ea580c', strokeColor: '#ea580c', subject: 'Damaged ladder' });
  photo.capturePhotos = [makePhoto(png, { name: 'ladder.png', mimeType: 'image/png', width: 2, height: 2 })];
  out.push(added, photo);
  return out;
}

const SCALES_1 = { 1: FT_48, 2: FT_48 };
const SCALES_2 = { 1: FT_96, 2: FT_48 };

/** A set with the editor's markups on pages 1 to 3, in pdf-lib's stream form. */
async function markedSet() {
  const blank = await H.drawingSet({ pages: 3, contentBytes: 250_000, imageBytes: 120_000 });
  return (await saveWhole(blank, await initialMarkups(), { ready: [1, 2, 3], pageScales: SCALES_1 })).bytes;
}

const VARIANTS = [
  ['cross-reference stream with object streams', async (b) => b],
  ['classic table', async (b) => H.asTable(b)],
  ['updates by another program on a /Prev chain', async (b) => H.withUpdate(await H.withUpdate(await H.asTable(b), 'Rev 2'), 'Rev 3')],
  ['hybrid section with /XRefStm', async (b) => H.asHybrid(await H.asTable(b))],
  ['cross-reference stream after an earlier appended update', async (b) => {
    const first = await saveByRange(b, await reopen(b), { pageScales: SCALES_1 });
    assert.equal(first.ok, true);
    return first.bytes;
  }],
];
if (QPDF) {
  VARIANTS.push(['linearized', async (b) => H.qpdf(b, ['--linearize', '--compress-streams=n'])]);
  VARIANTS.push(['object streams with predictors (qpdf)', async (b) => H.qpdf(b, ['--object-streams=generate', '--compress-streams=y'])]);
}

let marked;
async function source(make) {
  marked ??= await markedSet();
  return make(marked);
}

for (const [name, make] of VARIANTS) {
  test(`same markups as the whole-file save, twice: ${name}`, async () => {
    const original = await source(make);
    if (QPDF) assert.equal(H.qpdfCheck(original).status, 0, `the source checks out: ${H.qpdfCheck(original).stderr}`);

    // Save 1: the same edits both ways (one edit, two copies of it).
    const edited = await edit(await reopen(original));
    const whole = await saveWhole(original, structuredClone(edited), { pageScales: SCALES_2 });
    const range = await saveByRange(original, structuredClone(edited), { pageScales: SCALES_2 });
    assert.equal(range.ok, true, 'the save by range wrote');
    assert.ok(range.source.bytesRead < original.length / 2, `read ${range.source.bytesRead} of ${original.length} bytes`);
    assert.deepEqual(range.bytes.subarray(0, original.length), original, 'the original bytes stay as they were');
    assert.equal(range.check.base, original.length);
    assert.ok(range.check.freed >= 1, 'the deleted and replaced markups get free entries');
    await sameResult(range.bytes, whole.bytes, 'save 1');

    // Save 2 in the same session: the models as save 1 left them (their
    // sources now in the file it wrote), on the document that moved to it.
    const cloud = createAnnotation({ author: 'Field engineer', page: 1, type: 'cloud', x: 140, y: 60, width: 160, height: 80,
      color: '#dc2626', strokeColor: '#dc2626', subject: 'RFI 18' });
    const more = (models) => [...models.filter((m) => m.subject !== 'Hall A'), structuredClone(cloud)];
    const whole2 = await saveWhole(whole.bytes, more(whole.doc.annotations), { pageScales: SCALES_2 });
    const range2 = await saveByRange(range.bytes, more(range.doc.annotations), { pageScales: SCALES_2 });
    assert.equal(range2.ok, true, 'the second save by range wrote');
    assert.deepEqual(range2.bytes.subarray(0, range.bytes.length), range.bytes, 'the second save only appends');
    await sameResult(range2.bytes, whole2.bytes, 'save 2 of the session');

    // Save 2 after reopening each file: the markups read back from it.
    const reopenedWhole = await reopen(whole.bytes);
    const reopenedRange = await reopen(range.bytes);
    // Every markup stores its id: both files reopen with the same ids.
    assert.deepEqual(reopenedRange.map((m) => m.id), reopenedWhole.map((m) => m.id), 'the same markup ids both ways');
    const whole3 = await saveWhole(whole.bytes, more(reopenedWhole), { pageScales: SCALES_2 });
    const range3 = await saveByRange(range.bytes, more(reopenedRange), { pageScales: SCALES_2 });
    assert.equal(range3.ok, true, 'the save by range after reopening wrote');
    await sameResult(range3.bytes, whole3.bytes, 'save 2 after reopening');
  });
}

async function sameResult(rangeBytes, wholeBytes, what) {
  assert.deepEqual(await H.savedContent(rangeBytes), await H.savedContent(wholeBytes),
    `${what}: every markup, appearance, measurement, scale and attachment as the whole-file save wrote it`);
  const pages = [1, 2, 3];
  assert.deepEqual(modelView(await reopen(rangeBytes, pages)), modelView(await reopen(wholeBytes, pages)),
    `${what}: the markups reopen identically`);
  independentChecks(rangeBytes, wholeBytes);
}

function independentChecks(rangeBytes, wholeBytes) {
  if (QPDF) {
    const r = H.qpdfCheck(rangeBytes);
    assert.equal(r.status, 0, `qpdf --check: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /WARNING/u, 'qpdf has no warnings');
  }
  if (POPPLER) {
    const info = H.pdfinfo(rangeBytes);
    assert.equal(info.status, 0, info.stderr);
    assert.match(info.stdout, /Pages:\s+3/u);
    assert.deepEqual(H.render(rangeBytes), H.render(wholeBytes), 'the pages render to the same pixels');
  }
}

test('an encrypted set is refused cleanly, the document left as it was', async () => {
  const original = await H.asTable(await source(async (b) => b));
  const encrypted = QPDF ? H.qpdf(original, ['--encrypt', 'u', 'o', '256', '--']) : H.withEncryptEntry(original);
  for (const bytes of [encrypted, H.withEncryptEntry(original)]) {
    const range = await saveByRange(bytes, await initialMarkups(), {});
    assert.equal(range.ok, false, 'refused');
    assert.equal(range.bytes, undefined, 'nothing was handed to the native side');
  }
});

test('a vector snippet (drawn into page content) is refused, nothing written', async () => {
  const original = await source(async (b) => b);
  const models = await reopen(original);
  const range = await saveByRange(original, [...models, { id: 'snip', type: 'vectorSnippet', page: 1 }], {});
  assert.equal(range.ok, false);
  assert.equal(range.bytes, undefined);
});

test('a read of what the small document left out is recorded, unless the walk expects it', async () => {
  const original = await source(async (b) => b);
  const opened = await openRangeSave(H.bytesSource(original));
  assert.equal(opened.reason, undefined);
  const page = opened.pdfDoc.getPages()[0];
  assert.equal(opened.tracker.missed.size, 0, 'the page tree and its markups are all there');
  const contents = page.node.get(PDFName.of('Contents'));
  const first = contents instanceof PDFArray ? contents.get(0) : contents;
  opened.tracker.paused(() => opened.pdfDoc.context.lookup(first));
  assert.equal(opened.tracker.missed.size, 0, 'a paused walk records nothing');
  assert.equal(opened.pdfDoc.context.lookup(first), undefined, 'page content is not read');
  assert.deepEqual([...opened.tracker.missed], [first.objectNumber], 'and its lookup is recorded');
  assert.ok(opened.stats.bytes < original.length / 4, `small document ${opened.stats.bytes} of ${original.length} bytes`);
});

test('a deleted markup whose appearance page content also uses keeps that appearance', async () => {
  // The text box's appearance is also a form of page 1's resources (another
  // program shared it): deleting the markup must not free it.
  const marked = await source(async (b) => b);
  const doc = await PDFDocument.load(marked, { updateMetadata: false });
  const page = doc.getPages()[0];
  const ctx = doc.context;
  const textbox = page.node.lookup(PDFName.of('Annots'), PDFArray).asArray()
    .map((r) => [r, ctx.lookup(r)]).find(([, d]) => d.get(PDFName.of('Subtype'))?.toString() === '/FreeText');
  const ap = textbox[1].lookup(PDFName.of('AP')).get(PDFName.of('N'));
  assert.ok(ap instanceof PDFRef, 'the appearance is its own object');
  // Resources as their own object, as most producers write them: the save
  // by range does not read them.
  const resources = page.node.Resources();
  resources.lookup(PDFName.of('XObject')).set(PDFName.of('Fx9'), ap);
  page.node.set(PDFName.of('Resources'), ctx.register(resources));
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }));
  const models = (await reopen(original)).filter((m) => m.type !== 'textbox');
  const whole = await saveWhole(original, structuredClone(models), {});
  const range = await saveByRange(original, structuredClone(models), {});
  assert.equal(range.ok, true);
  await sameResult(range.bytes, whole.bytes, 'deleted text box');
  const after = await readRangeSaveDocument(H.bytesSource(range.bytes));
  assert.ok(after.xref.entries.get(textbox[0].objectNumber).free, 'the text box itself is freed');
  assert.equal(after.xref.entries.get(ap.objectNumber).free, undefined, 'its shared appearance stays in use');
});

test('only markup changes go by range; the rest keeps the whole-file save and says why', () => {
  const doc = { _rangeSource: { token: 'read-1' }, filePath: 'content://x/y', annotations: [], textEdits: [] };
  assert.equal(rangeSaveBlocker(doc), null);
  assert.equal(rangeSaveBlocker(doc, { saveAsPath: 'content://x/z' }), 'save-as');
  assert.equal(rangeSaveBlocker({ ...doc, textEdits: [{ baked: false }] }), 'text-edits');
  assert.equal(rangeSaveBlocker({ ...doc, textEdits: [{ baked: true }] }), null);
  assert.equal(rangeSaveBlocker({ ...doc, ocrResults: { 1: {} } }), 'ocr');
  assert.equal(rangeSaveBlocker({ ...doc, watermarks: [{}] }), 'watermarks');
  assert.equal(rangeSaveBlocker({ ...doc, pageRotations: { 2: 90 } }), 'rotation');
  assert.equal(rangeSaveBlocker({ ...doc, pageRotations: { 2: 360 } }), null);
  assert.equal(rangeSaveBlocker({ ...doc, annotations: [{ type: 'vectorSnippet' }] }), 'snippets');
  assert.equal(rangeSaveBlocker(doc, { formValues: true }), 'forms');
  assert.equal(rangeSaveBlocker({ ...doc, saveTargetPath: 'content://x/other' }), 'structure');
  assert.equal(rangeSaveBlocker({ ...doc, _rangeSource: null }), 'source');
  assert.equal(rangeSaveBlocker({ ...doc, _rangeSaveStale: true }), 'source');
});

test('too little free space on the tablet: refused before anything is written, with the space needed', async () => {
  const original = await source(async (b) => b);
  const models = await reopen(original);
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.map((x) => x?.message ?? String(x)).join(' '));
  try {
    const source1 = H.bytesSource(original, 'read-1');
    const whole = () => { throw new Error('a save by range read the whole file'); };
    globalThis.__saverTest = { impl: {
      getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole, writeBinaryFileAtomic: whole,
      // What DocumentPlugin.appendBegin answers when the cache is short.
      mobileDocumentAppend: async () => {
        throw new Error(`not-enough-space ${2 * 300 * 1048576 + 64 * 1048576} ${200 * 1048576}: the tablet needs 664 MB`);
      },
      adoptSavedGeneration: () => assert.fail('nothing was saved'),
    } };
    const doc = openDocument(models, { _rangeSource: source1 });
    doc.modified = true;
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true }), false);
    assert.equal(doc._rangeSource, source1, 'the document still reads the file it had');
    assert.equal(doc.modified, true, 'its changes stay unsaved');
  } finally {
    console.error = realError;
  }
  // (The test i18n leaves {{needed}} and {{free}} as they are; spaceShortfall
  // reads the numbers, interrupted-saves.test.mjs.)
  assert.ok(errors.some((e) => /not enough free space on this tablet to save this set/u.test(e)), errors.join('\n'));
});

test('every markup reopens with exactly the values it was saved with, by range and whole, on a rotated and cropped sheet', async () => {
  // A sheet turned a quarter and cropped: the page-space round trip of these
  // coordinates (near the top, uneven) drops their last bits without the
  // kept exact values (exact-values.js).
  const blank = await PDFDocument.load(await H.drawingSet({ pages: 2, contentBytes: 30_000, imageBytes: 10_000 }));
  const { degrees } = await import('pdf-lib');
  blank.getPage(0).setRotation(degrees(90));
  blank.getPage(0).setCropBox(13.5, 21.25, 1150, 800);
  const set = await blank.save();
  const pts = [{ x: 120.7, y: 47.63819095477385 }, { x: 602.1356783919598, y: 120.7 }, { x: 602.1356783919598, y: 401.25628140703516 }];
  const make = () => {
    const run = createPolylengthMeasurement(structuredClone(pts));
    run.page = 1; run.subject = 'poly'; run.strokeColor = '#0000FF'; run.color = '#0000FF'; run.measurePrecision = 2;
    const area = createAnnotation({ author: 'Field engineer', page: 1, type: 'measureArea', subject: 'area',
      points: [{ x: 33.3, y: 120.7 }, { x: 300.1, y: 99.9 }, { x: 250.123456789, y: 300.3 }], color: '#00AA00', strokeColor: '#00AA00' });
    area.measurePrecision = 2;
    const dist = createAnnotation({ author: 'Field engineer', page: 1, type: 'measureDistance', subject: 'dist',
      startX: 40.7, startY: 120.7, endX: 460.3, endY: 120.7, color: '#FF0000', strokeColor: '#FF0000' });
    dist.measurePrecision = 2;
    dist.dimExtension = false;
    const box = createAnnotation({ author: 'Field engineer', page: 1, type: 'box', subject: 'box', x: 80.1, y: 30.7, width: 120.3, height: 60.9,
      color: '#2563EB', strokeColor: '#2563EB' });
    return [run, area, dist, box];
  };
  // Every markup keeps its id too (durable-markup-id.js).
  const SKIP = new Set(['modifiedAt', 'modified', 'modifiedDate', 'pdfSource']);
  const differences = (before, after) => before.flatMap((m) => {
    const back = after.find((x) => x.subject === m.subject);
    if (!back) return [`${m.subject}: missing`];
    return Object.keys(m).filter((k) => !SKIP.has(k) && !k.startsWith('_') && m[k] != null
      && JSON.stringify(m[k]) !== JSON.stringify(back[k])).map((k) => `${m.subject}.${k}: ${JSON.stringify(m[k])} -> ${JSON.stringify(back[k])}`);
  });
  const whole = await saveWhole(set, make(), { ready: [1, 2], pageScales: SCALES_1 });
  const savedWhole = JSON.parse(JSON.stringify(whole.doc.annotations));
  assert.deepEqual(differences(savedWhole, await reopen(whole.bytes, [1])), [], 'whole-file save, reopened');
  const range = await saveByRange(set, make(), { ready: [1, 2], pageScales: SCALES_1 });
  assert.equal(range.ok, true, 'the save by range wrote');
  const savedRange = JSON.parse(JSON.stringify(range.doc.annotations));
  assert.deepEqual(differences(savedRange, await reopen(range.bytes, [1])), [], 'save by range, reopened');
  // A second save by range after reopening (as on the tablet): the same again.
  const reopened = await reopen(range.bytes, [1]);
  const second = await saveByRange(range.bytes, reopened, { ready: [1, 2], pageScales: SCALES_1 });
  assert.equal(second.ok, true, 'the second save by range wrote');
  assert.deepEqual(differences(savedRange, await reopen(second.bytes, [1])), [], 'second save by range, reopened');
});

test('too little free space to open a set: the native refusal is read and said plainly, not as a save refusal', async () => {
  const { openSpaceShortfall, openSpaceMessage, spaceShortfall } = await import('./saver/range-save.js');
  const { readFileSync } = await import('node:fs');
  const en = JSON.parse(readFileSync(new URL('../i18n/locales/en/common.json', import.meta.url), 'utf8'));
  const nl = JSON.parse(readFileSync(new URL('../i18n/locales/nl/common.json', import.meta.url), 'utf8'));
  assert.ok(nl.openNoSpace && nl.openNoSpaceUnknown, 'in Dutch too');
  // As DocumentPlugin.readBegin rejects (SpaceCheck.openRefusal).
  const native = 'not-enough-space-to-open 381681664 104857600: the tablet needs 364 MB of free space to open this set, and has 100 MB';
  assert.deepEqual(openSpaceShortfall(native), { needed: 381681664, free: 104857600 });
  assert.equal(spaceShortfall(native), null, 'not taken for a save refusal');
  assert.equal(openSpaceShortfall('not-enough-space 700 100: save'), null);
  const t = (k, o) => en[k].replace(/\{\{(\w+)\}\}/gu, (_, n) => String(o[n]));
  const words = openSpaceMessage(openSpaceShortfall(native), t);
  assert.match(words, /364 MB/u);
  assert.match(words, /100 MB/u);
  assert.doesNotMatch(words, /not-enough-space|ENOSPC/u, 'no code words for the user');
  const unknown = openSpaceMessage(openSpaceShortfall('not-enough-space-to-open 0 5242880: the tablet needs more'), t);
  assert.match(unknown, /5 MB/u);
});

test('optional tablet append only falls back before writing and never overwrites from a stale source', async t => {
  const { bigObjectSet } = await import('./range-big-object.testhulp.mjs');
  const { bytes } = bigObjectSet({ bigBytes: 48 * 1024 * 1024, where: 'page' });
  const original = state.preferences.incrementalSave;
  t.after(() => { state.preferences.incrementalSave = original; });
  const staged = H.bytesSource(bytes);
  const doc = openDocument([], { _rangeSource: staged, modified: true });
  staged.path = doc.filePath;
  const calls = [];
  let failWrite = true;
  globalThis.__saverTest = { impl: {
    isMobile: () => true,
    getPdfBytes: () => { calls.push('read'); return bytes; },
    writeBinaryFileAtomic: () => { calls.push('rewrite'); },
    mobileDocumentAppend: () => {
      calls.push('append');
      if (failWrite) throw new Error('not-enough-space 200000000 10000');
      return { token: 'read-2' };
    },
    adoptSavedGeneration: () => { throw new Error('could not open replacement'); },
  } };
  const save = () => savePDF(null, { zonderHandtekeningVraag: true }, doc);
  const quiet = console.error;
  console.error = () => {};
  t.after(() => { console.error = quiet; });
  state.preferences.incrementalSave = true;
  assert.equal(await save(), false);
  assert.deepEqual(calls.splice(0), ['append'], 'a failed write never triggers a second write');
  assert.equal(doc.modified, true);
  failWrite = false;
  assert.equal(await save(), true);
  assert.ok(doc._rangeSaveStale);
  assert.deepEqual(calls.splice(0), ['append']);
  doc.modified = true;
  assert.equal(await save(), false);
  assert.deepEqual(calls, [], 'do not save over the replacement using the previous PDF');
  assert.equal(doc.modified, true);
});

test('a tablet can still rewrite a drawing with Fast save off, a newer cache or an unsupported index', async t => {
  const { bigObjectSet } = await import('./range-big-object.testhulp.mjs');
  const { bytes } = bigObjectSet({ bigBytes: 48 * 1024 * 1024, where: 'page' });
  const original = state.preferences.incrementalSave;
  t.after(() => { state.preferences.incrementalSave = original; });
  const newer = await H.drawingSet({ pages: 4 });
  for (const mode of ['off', 'cached', 'index']) {
    const staged = H.bytesSource(bytes);
    const doc = openDocument([], { _rangeSource: staged });
    staged.path = doc.filePath;
    state.preferences.incrementalSave = mode !== 'off';
    let attempts = 0;
    staged.read = async () => { attempts++; throw new Error('unsupported index'); };
    const counts = [];
    globalThis.__saverTest = { impl: {
      isMobile: () => true,
      getCachedPdfBytes: () => mode === 'cached' ? newer : undefined,
      getPdfBytes: () => bytes,
      writeBinaryFileAtomic: async (_path, data) => counts.push((await PDFDocument.load(data)).getPageCount()),
      mobileDocumentAppend: () => assert.fail('whole save expected'),
    } };
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }, doc), true, mode);
    assert.equal(attempts > 0, mode === 'index', mode);
    assert.deepEqual(counts, [mode === 'cached' ? 4 : 3], mode);
  }
});
