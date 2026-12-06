// Every markup keeps its id through save and reopen (/OPS_MarkupIdV1,
// annotations/durable-markup-id.js): a Length, Area, polyline, cloud, text
// box or note as much as a box. Through the whole-file save and the save by
// range, read back with the real page conversion (its uniqueness pass), with
// duplicates in the file, files without the key, copies, and no modified
// flag from loading alone. Generated PDFs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { convertAndPushAnnotations } = await import('./loader/convert-page.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { createPolylengthMeasurement } = await import('../tools/measure-extra-creators.js');
const { cloneForInsert } = await import('../tools/edit-ops.js');
const { cloneAnnotationsInPlace } = await import('../annotations/paste-in-place.js');
const { validDurableMarkupId, markupIdPlan, fileMarkupIdSource } = await import('../annotations/durable-markup-id.js');
const { createRacewayAnnotation } = await import('../tools/raceway/raceway-creator.js');
const { MEASURE_EXTRA_KEY, RUN_KEY } = await import('../annotations/measure-extras.js');
const { movedMarkupIdPageOrder } = await import('./markup-id-page-order.js');
const { markupIdClaims, utf16HexText } = await import('./loader/markup-id-claims.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};

const N = (s) => PDFName.of(s);

function openDocument(annotations, extra = {}) {
  state.documents = [{ id: `ids-${Math.random()}`, filePath: 'C:/ids/set.pdf', pdfDoc: {},
    currentPage: 1, annotations, pageRotations: {}, pageScales: {}, _annotationPagesReady: new Set([1, 2]),
    textEdits: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

async function saveWhole(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  const doc = openDocument(annotations);
  recalculateAllMeasurements();
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true, 'the whole-file save wrote');
  return new Uint8Array(saved);
}

async function saveByRange(bytes, annotations) {
  const source = H.bytesSource(bytes, 'read-1');
  let result = null;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole,
    writeBinaryFileAtomic: whole, writeBinaryFile: whole,
    mobileDocumentAppend: async (_uri, _token, increment) => {
      result = H.concatBytes(bytes, increment);
      return { file: 'read-2.pdf', size: result.length, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc, _previous, generation) => {
      doc._rangeSource = H.bytesSource(result, generation.token);
      doc.pdfDoc = {};
    },
  } };
  openDocument(annotations, { filePath: 'content://provider/document/set.pdf', _rangeSource: source });
  recalculateAllMeasurements();
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true }), true, 'the save by range wrote');
  return result;
}

/**
 * Opens `bytes` with the real page conversion, its pages read in the order of
 * `pages`; returns the document. As the loader does, every page's id pass
 * asks the plan of the whole file's claims (`plan: false`: without one).
 */
async function reopen(bytes, pages = [1, 2], { plan = true, into = null, places = null } = {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = into || { id: `reopen-${Math.random()}`, filePath: 'C:/ids/set.pdf', currentPage: 1, annotations: [],
    selectedAnnotations: [], pdfDoc: { numPages: pdf.numPages }, pageRotations: {}, textEdits: [] };
  try {
    const lib = await PDFDocument.load(bytes.slice());
    const idPlan = plan ? markupIdPlan(markupIdClaims(lib), places) : null;
    for (const pageNum of pages) {
      const page = await pdf.getPage(pageNum);
      const colors = await extractAnnotationColors(pageNum, lib);
      await convertAndPushAnnotations(await page.getAnnotations(), pageNum, page.getViewport({ scale: 1 }),
        new Map(), colors, doc, { idPlan });
    }
  } finally {
    await task.destroy();
  }
  return doc;
}

const base = { author: 'Site engineer' };
const pts = (...xy) => xy.map(([x, y]) => ({ x, y }));

/** One markup of every kind a field drawing carries, each named by its subject. */
function everyKind() {
  const make = (subject, props) => createAnnotation({ ...base, page: 1, subject, color: '#2563EB', strokeColor: '#2563EB', ...props });
  const run = createPolylengthMeasurement(pts([140, 600], [540, 600], [540, 720]));
  run.page = 2; run.subject = 'polylength';
  return [
    make('box', { type: 'box', x: 80, y: 100, width: 120, height: 60 }),
    make('circle', { type: 'circle', x: 240, y: 100, width: 80, height: 60 }),
    make('line', { type: 'line', startX: 60, startY: 200, endX: 260, endY: 200 }),
    make('arrow', { type: 'arrow', startX: 60, startY: 230, endX: 260, endY: 230, endHead: 'open' }),
    make('draw', { type: 'draw', path: pts([300, 200], [320, 220], [350, 210], [380, 240]) }),
    make('polyline', { type: 'polyline', points: pts([420, 200], [520, 200], [520, 260]) }),
    make('polygon', { type: 'polygon', points: pts([560, 200], [660, 200], [610, 280]) }),
    make('cloud', { type: 'cloud', x: 700, y: 180, width: 160, height: 90 }),
    make('cloudPolyline', { type: 'cloudPolyline', points: pts([900, 180], [1000, 180], [1000, 260], [900, 260]) }),
    make('textbox', { type: 'textbox', x: 80, y: 320, width: 200, height: 50, text: 'PDU-3 moves to row C',
      fontSize: 12, fontFamily: 'Helvetica', textColor: '#000000' }),
    make('note', { type: 'comment', x: 320, y: 320, width: 24, height: 24, text: 'Check the sleeve', icon: 'comment' }),
    make('highlight', { type: 'highlight', x: 380, y: 320, width: 120, height: 14 }),
    make('length', { type: 'measureDistance', startX: 100, startY: 420, endX: 700, endY: 420 }),
    make('area', { type: 'measureArea', points: pts([600, 480], [900, 480], [900, 640], [600, 640]) }),
    make('perimeter', { type: 'measurePerimeter', points: pts([80, 480], [300, 480], [300, 600]) }),
    make('angle', { type: 'measureAngle', point1: { x: 980, y: 420 }, vertex: { x: 900, y: 500 }, point2: { x: 1060, y: 500 } }),
    make('count', { type: 'count', x: 400, y: 700, number: 1 }),
    make('mask', { type: 'mask', x: 950, y: 600, width: 60, height: 40, fillColor: '#ffffff' }),
    make('arc', { type: 'arc', centerX: 1050, centerY: 120, radius: 40, startAngle: 0, endAngle: Math.PI / 2 }),
    make('spline', { type: 'spline', controlPoints: pts([60, 760], [120, 720], [180, 790], [240, 740]) }),
    make('filledArea', { type: 'filledArea', points: pts([700, 700], [800, 700], [800, 780]), fillColor: '#00AA00' }),
    run,
    // Page 2: stamps, callouts, links and the redaction mark.
    make('stamp', { page: 2, type: 'stamp', x: 60, y: 60, width: 120, height: 40, stampName: 'Approved',
      stampText: 'APPROVED', stampColor: '#ef4444', color: '#ef4444' }),
    make('callout', { page: 2, type: 'callout', x: 300, y: 60, width: 150, height: 40, text: 'D-02',
      arrowX: 260, arrowY: 160, fontSize: 12, fontFamily: 'Helvetica', textColor: '#000000' }),
    // A typewriter text keeps no subject: named by its text.
    make('', { page: 2, type: 'text', x: 520, y: 60, width: 120, height: 20, text: 'Sleeve 4"',
      fontSize: 12, fontFamily: 'Helvetica', textColor: '#000000' }),
    make('redaction', { page: 2, type: 'redaction', x: 700, y: 60, width: 50, height: 50 }),
    make('splineArrow', { page: 2, type: 'splineArrow', points: pts([800, 300], [860, 260], [940, 320]), endHead: 'open' }),
    make('hyperlink', { page: 2, type: 'hyperlink', x: 60, y: 780, width: 60, height: 14, linkPage: 1,
      lineWidth: 1, linkBorder: 1 }),
  ];
}

// A markup by the name it was made with: its subject, else its text, else its type.
const nameOf = (m) => m.subject || m.text || m.type;
const byName = (doc) => new Map(doc.annotations.map((m) => [nameOf(m), m]));

async function blankSet() {
  return H.drawingSet({ pages: 2, contentBytes: 20_000, imageBytes: 5_000 });
}

test('every markup type keeps its id through the whole-file save, the save by range and a second save', async () => {
  const markups = everyKind();
  const ids = new Map(markups.map((m) => [nameOf(m), m.id]));
  assert.equal(ids.size, markups.length, 'one name each');
  const blank = await blankSet();

  const whole = await saveWhole(blank, structuredClone(markups));
  const fromWhole = byName(await reopen(whole));
  const range = await saveByRange(blank, structuredClone(markups));
  const fromRange = byName(await reopen(range));
  for (const [name, id] of ids) {
    assert.ok(validDurableMarkupId(id), `${name}: a valid id to start with`);
    assert.equal(fromWhole.get(name)?.id, id, `${name}: id after the whole-file save`);
    assert.equal(fromRange.get(name)?.id, id, `${name}: id after the save by range`);
  }
  // Each written dictionary carries the key, whatever its subtype.
  const lib = await PDFDocument.load(whole);
  for (const page of lib.getPages()) {
    for (const ref of page.node.lookup(N('Annots'))?.asArray() || []) {
      const dict = lib.context.lookup(ref);
      const subtype = dict.get(N('Subtype'))?.toString();
      // Not markups: a reply, a popup, the set's own form field and link.
      if (['/Popup', '/Widget'].includes(subtype) || dict.get(N('IRT'))) continue;
      if (subtype === '/Link' && !dict.get(N('OPS_Subtype'))) continue;
      assert.ok(dict.get(N('OPS_MarkupIdV1')), `${subtype}: carries /OPS_MarkupIdV1`);
    }
  }
  // Reopened and saved again (as on the tablet): the same ids again.
  const again = await saveByRange(range, [...fromRange.values()]);
  const fromAgain = byName(await reopen(again));
  for (const [name, id] of ids) assert.equal(fromAgain.get(name)?.id, id, `${name}: id after a second save by range`);
});

test('loading alone marks nothing modified, and a reopen gives the same ids every time', async () => {
  const bytes = await saveWhole(await blankSet(), everyKind());
  const first = await reopen(bytes);
  const second = await reopen(bytes);
  assert.equal(first.modified, undefined, 'not modified by loading');
  assert.deepEqual(first.annotations.map((m) => m.id), second.annotations.map((m) => m.id));
});

/** Rewrites the file: `fn(dict, index)` on every markup dictionary of page `pageNum`, in file order. */
async function editDicts(bytes, pageNum, fn) {
  const lib = await PDFDocument.load(bytes);
  const annots = lib.getPages()[pageNum - 1].node.lookup(N('Annots')).asArray();
  let i = 0;
  for (const ref of annots) {
    const dict = lib.context.lookup(ref);
    // The markups only: not the set's form field, a popup or a reply.
    if (!['/Popup', '/Widget', '/Link'].includes(dict.get(N('Subtype'))?.toString()) && !dict.get(N('IRT'))) fn(dict, i++);
  }
  return lib.save({ useObjectStreams: false });
}

test('two markups with the same id in the file: the first keeps it, the others get a derived id, the same each open', async () => {
  const markups = everyKind().filter((m) => m.page === 1);
  const bytes = await saveWhole(await blankSet(), markups);
  // As another program pasting or merging would: every markup the same id.
  const merged = await editDicts(bytes, 1, (dict) => dict.set(N('OPS_MarkupIdV1'), PDFString.of('shared-1')));
  const doc = await reopen(merged, [1]);
  const ids = doc.annotations.map((m) => m.id);
  assert.equal(ids[0], 'shared-1', 'the first markup in the file keeps it');
  assert.equal(new Set(ids).size, ids.length, 'every id unique');
  assert.ok(ids.every(validDurableMarkupId));
  assert.deepEqual((await reopen(merged, [1])).annotations.map((m) => m.id), ids, 'the same ids on the next open');
  // Saved, the repaired ids stay.
  const saved = await saveWhole(merged, doc.annotations);
  assert.deepEqual((await reopen(saved, [1])).annotations.map((m) => m.id), ids);
});

test('a file without the key: an /NM that is a valid id names the markup, else one id made on load and kept from the save on', async () => {
  const markups = everyKind().filter((m) => m.page === 1);
  const bytes = await saveWhole(await blankSet(), markups);
  // An older file: no key; half the markups with an /NM another program wrote.
  const legacy = await editDicts(bytes, 1, (dict, i) => {
    dict.delete(N('OPS_MarkupIdV1'));
    if (i % 2) dict.set(N('NM'), PDFString.of(i === 1 ? '{not an id}' : `PEXSWQZYVOKDTRMW${i}`));
    else dict.delete(N('NM'));
  });
  const first = await reopen(legacy, [1]);
  const second = await reopen(legacy, [1]);
  assert.equal(first.modified, undefined, 'not modified by loading');
  first.annotations.forEach((m, i) => {
    assert.ok(validDurableMarkupId(m.id), `${m.subject}: a valid id`);
    const nm = m.nm;
    if (nm && validDurableMarkupId(nm)) {
      assert.equal(m.id, nm, `${m.subject}: the /NM names it`);
      assert.equal(second.annotations[i].id, nm, `${m.subject}: the same on every open`);
    }
  });
  assert.ok(first.annotations.some((m) => m.nm === '{not an id}' && m.id !== m.nm), 'an /NM that is no id is not taken');
  // Saved once: from then on every id stays, the /NM kept as it was.
  const saved = await saveWhole(legacy, first.annotations);
  const back = await reopen(saved, [1]);
  assert.deepEqual(back.annotations.map((m) => m.id), first.annotations.map((m) => m.id));
  assert.deepEqual(back.annotations.map((m) => m.nm), first.annotations.map((m) => m.nm));
});

test('a copy (duplicate, paste in place) gets a new id, keeps it through save and reopen, and the original keeps its own', async () => {
  const markups = everyKind().filter((m) => m.page === 1);
  const copies = markups.map((m) => Object.assign(cloneForInsert(m), { subject: `${m.subject} copy` }));
  const pasted = cloneAnnotationsInPlace(markups, 2).map((m) => Object.assign(m, { subject: `${m.subject} pasted` }));
  for (const [i, copy] of copies.entries()) {
    assert.notEqual(copy.id, markups[i].id, `${markups[i].subject}: a duplicate has a new id`);
    assert.notEqual(pasted[i].id, markups[i].id, `${markups[i].subject}: a pasted copy has a new id`);
  }
  const bytes = await saveWhole(await blankSet(), [...markups, ...copies, ...pasted]);
  const back = byName(await reopen(bytes, [1, 2]));
  for (const m of [...markups, ...copies, ...pasted]) assert.equal(back.get(nameOf(m))?.id, m.id, `${nameOf(m)}: id kept`);
});

test('a page pasted from another file with the same ids: the second page reads derived ids', async () => {
  const markups = everyKind().filter((m) => m.page === 1);
  const bytes = await saveWhole(await blankSet(), markups);
  const lib = await PDFDocument.load(bytes);
  const [copied] = await lib.copyPages(lib, [0]);
  lib.removePage(1);
  lib.addPage(copied);
  const pasted = await lib.save({ useObjectStreams: false });
  const doc = await reopen(pasted, [1, 2]);
  const one = doc.annotations.filter((m) => m.page === 1);
  const two = doc.annotations.filter((m) => m.page === 2);
  assert.deepEqual(one.map((m) => m.id), markups.map((m) => m.id), 'the first page keeps the ids');
  assert.equal(two.length, one.length);
  assert.ok(two.every((m, i) => m.id === `${one[i].id.slice(0, 40)}-p2-1`), 'the copied page: derived ids');
});

// A file as another program leaves it after a page was copied: page 2
// carries page 1's markups again, under the same names and without the
// editor's key (only /NM names them).
async function copiedPageFile() {
  const markups = everyKind().filter((m) => m.page === 1 && ['box', 'line', 'cloud', 'measureDistance'].includes(m.type));
  const bytes = await saveWhole(await blankSet(), markups);
  const lib = await PDFDocument.load(bytes);
  const [copied] = await lib.copyPages(lib, [0]);
  lib.removePage(1);
  lib.addPage(copied);
  for (const page of lib.getPages()) {
    for (const ref of page.node.lookup(N('Annots')).asArray()) {
      const dict = lib.context.lookup(ref);
      const key = dict.get(N('OPS_MarkupIdV1'));
      if (!key) continue;
      // The id moves to /NM, as a file from before the key (or another program's) has it.
      dict.set(N('NM'), PDFString.of(lib.context.lookup(key).decodeText()));
      dict.delete(N('OPS_MarkupIdV1'));
    }
  }
  return { bytes: new Uint8Array(await lib.save({ useObjectStreams: false })), ids: markups.map((m) => m.id) };
}
const idsByPage = (doc) => Object.fromEntries([1, 2].map((p) => [p, doc.annotations.filter((m) => m.page === p).map((m) => m.id).sort()]));

test('the claims of a file: the key before the /NM, per page in list order, popups none', async () => {
  const { bytes, ids } = await copiedPageFile();
  const claims = markupIdClaims(await PDFDocument.load(bytes));
  assert.equal(claims.length, 2);
  for (const page of claims) {
    assert.deepEqual(page.map(([, id]) => id).sort(), [...ids].sort());
    assert.ok(page.every(([rank]) => rank === 2), 'named by /NM only');
  }
  const plan = markupIdPlan(claims);
  for (const id of ids) assert.deepEqual(plan.keeper.get(id), { rank: 2, page: 1 });
  // With the key, the same markups claim by it.
  const keyed = await saveWhole(await blankSet(), everyKind().filter((m) => m.page === 1 && m.type === 'box'));
  assert.ok(markupIdClaims(await PDFDocument.load(keyed))[0].every(([rank]) => rank === 0));
});

test('a copied page read before the page it was copied from: the same ids as in page order, and nothing is renamed later', async () => {
  const { bytes, ids } = await copiedPageFile();
  const inOrder = idsByPage(await reopen(bytes, [1, 2]));
  assert.deepEqual(inOrder[1], [...ids].sort(), 'page 1 keeps the ids');
  assert.deepEqual(inOrder[2], ids.map((id) => `${id.slice(0, 40)}-p2-1`).sort(), 'page 2: derived ids');
  // Page 2 first (the page the user turned to), page 1 later.
  const doc = await reopen(bytes, [2]);
  const early = doc.annotations.map((m) => [m, m.id]);
  assert.deepEqual(idsByPage(doc)[2], inOrder[2], 'page 2 alone already has its derived ids');
  await reopen(bytes, [1], { into: doc });
  assert.deepEqual(idsByPage(doc), inOrder);
  for (const [model, id] of early) assert.equal(model.id, id, 'no id of a markup already made changed');
  assert.ok(!doc.modified, 'reading marks nothing changed');
  // Without the plan the read order decides (the old behaviour this replaces).
  assert.notDeepEqual(idsByPage(await reopen(bytes, [2, 1], { plan: false })), inOrder);
});

test('saved after reading only the copied page, then opened fresh: the same ids as saved after reading only the first page', async () => {
  const { bytes } = await copiedPageFile();
  const fresh = idsByPage(await reopen(bytes, [1, 2]));
  for (const only of [2, 1]) {
    const doc = await reopen(bytes, [only]);
    // The save writes the page that was read; the other page stays as the file has it.
    let saved;
    globalThis.__saverTest = { impl: { getCachedPdfBytes: () => bytes, writeBinaryFileAtomic: (_path, data) => { saved = data; return true; } } };
    openDocument(doc.annotations, { _annotationPagesReady: new Set([only]), pdfDoc: { numPages: 2 } });
    // Something to save: a markup moved on the page that was read.
    const first = state.documents[0].annotations[0];
    if (typeof first.x === 'number') first.x += 1; else if (typeof first.startX === 'number') first.startX += 1;
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true, `saved with only page ${only} read`);
    const after = new Uint8Array(saved);
    for (const order of [[1, 2], [2, 1]]) {
      assert.deepEqual(idsByPage(await reopen(after, order)), fresh, `read only page ${only}, saved, opened fresh reading ${order.join(' then ')}`);
    }
  }
});

// ── An id named by a run's own data (a file from before the key) ──

// Conduit and tray runs as an editor from before the id key saved them: the
// id only as `rid` in the run's extras, and a /NM that is another valid id.
// `copies`: page 1 copied to that many further pages, as another program
// copies a page.
async function legacyRunFile({ pages = 2 } = {}) {
  const runs = [
    createRacewayAnnotation(pts([100, 100], [400, 100], [400, 300]), { kind: 'conduit', conduitType: 'EMT', tradeSize: '3/4' }, 1),
    createRacewayAnnotation(pts([100, 400], [500, 400]), { kind: 'tray', trayStyle: 'ladder', widthIn: 24, railIn: 4 }, 1),
    // A run older editors cannot read: its data is under /OPS_RunV1.
    createRacewayAnnotation(pts([100, 500], [500, 500], [500, 700]), { kind: 'pipe', service: 'CHWS', nominalSize: '4' }, 1),
  ];
  const box = createAnnotation({ ...base, page: 1, subject: 'box', type: 'box', x: 600, y: 100, width: 120, height: 60 });
  const perimeter = createAnnotation({ ...base, page: 1, subject: 'perimeter', type: 'measurePerimeter', points: pts([600, 300], [800, 300], [800, 400]) });
  const bytes = await saveWhole(await H.drawingSet({ pages, contentBytes: 20_000, imageBytes: 5_000 }), [...runs, box, perimeter]);
  const lib = await PDFDocument.load(bytes);
  const first = lib.getPages()[0].node.lookup(N('Annots')).asArray().map((ref) => lib.context.lookup(ref));
  let n = 0;
  for (const dict of first) {
    if (!dict.get(N('OPS_MarkupIdV1'))) continue;
    const id = lib.context.lookup(dict.get(N('OPS_MarkupIdV1'))).decodeText();
    dict.delete(N('OPS_MarkupIdV1'));
    // A run: a /NM of its own, not its id. Any other markup: its id as /NM.
    const isRun = runs.some((r) => r.id === id);
    dict.set(N('NM'), PDFString.of(isRun ? `NAME-${++n}` : id));
  }
  for (let p = 1; p < pages; p++) {
    const [copied] = await lib.copyPages(lib, [0]);
    lib.removePage(p);
    lib.insertPage(p, copied);
  }
  return { bytes: new Uint8Array(await lib.save({ useObjectStreams: false })),
    runIds: runs.map((r) => r.id), otherIds: [box.id, perimeter.id] };
}
const idsOn = (doc, page) => doc.annotations.filter((m) => m.page === page).map((m) => m.id).sort();
const allPermutations = (list) => (list.length <= 1 ? [list]
  : list.flatMap((first, i) => allPermutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [first, ...rest])));

test('a run without the key: its claim is the id its data names (rank 1), before its /NM; the page read agrees', async () => {
  const { bytes, runIds, otherIds } = await legacyRunFile({ pages: 1 });
  const lib = await PDFDocument.load(bytes);
  const dicts = lib.getPages()[0].node.lookup(N('Annots')).asArray().map((ref) => lib.context.lookup(ref));
  assert.equal(dicts.filter((d) => d.has(N(RUN_KEY))).length, 1, 'one run under /OPS_RunV1');
  assert.equal(dicts.filter((d) => d.has(N(MEASURE_EXTRA_KEY)) && !d.has(N(RUN_KEY))).length >= 2, true, 'two under /OPS_MeasureExtra');
  const claims = markupIdClaims(lib);
  assert.deepEqual(claims[0].filter(([rank]) => rank === 1).map(([, id]) => id).sort(), [...runIds].sort());
  assert.deepEqual(claims[0].filter(([rank]) => rank === 2).map(([, id]) => id).sort(), [...otherIds].sort());
  assert.ok(!claims[0].some(([, id]) => /^NAME-/.test(id)), 'a run\'s /NM is no claim beside its data id');
  // The page read gives every markup the id and the source the claims list.
  const doc = await reopen(bytes, [1], { plan: false });
  const RANK = { key: 0, data: 1, nm: 2 };
  const read = doc.annotations.filter((m) => fileMarkupIdSource(m)).map((m) => [RANK[fileMarkupIdSource(m)], m.id]);
  const sorted = (list) => list.map(([rank, id]) => `${rank}:${id}`).sort();
  assert.deepEqual(sorted(read), sorted(claims[0]), 'claims and page read name the same ids by the same source');
});

test('the claims pass and the page read agree for every kind of markup, with the key and without', async () => {
  const RANK = { key: 0, data: 1, nm: 2 };
  const sorted = (list) => list.map(([rank, id]) => `${rank}:${id}`).sort();
  const keyed = await saveWhole(await blankSet(), everyKind());
  const legacy = await editDicts(await editDicts(keyed, 1, (dict) => dict.delete(N('OPS_MarkupIdV1'))), 2,
    (dict) => dict.delete(N('OPS_MarkupIdV1')));
  for (const [name, bytes] of [['with the key', keyed], ['without the key', legacy]]) {
    const claims = markupIdClaims(await PDFDocument.load(bytes));
    const doc = await reopen(bytes, [1, 2], { plan: false });
    for (const page of [1, 2]) {
      const read = doc.annotations.filter((m) => m.page === page && fileMarkupIdSource(m))
        .map((m) => [RANK[fileMarkupIdSource(m)], m.id]);
      assert.deepEqual(sorted(read), sorted(claims[page - 1]), `${name}, page ${page}`);
    }
  }
});

test('a copied page of runs without the key: the lower page keeps each run id, in every read order of three pages', async () => {
  const { bytes, runIds, otherIds } = await legacyRunFile({ pages: 3 });
  const all = [...runIds, ...otherIds];
  const want = {
    1: [...all].sort(),
    2: all.map((id) => `${id.slice(0, 40)}-p2-1`).sort(),
    3: all.map((id) => `${id.slice(0, 40)}-p3-1`).sort(),
  };
  for (const order of allPermutations([1, 2, 3])) {
    const doc = await reopen(bytes, order);
    for (const page of [1, 2, 3]) assert.deepEqual(idsOn(doc, page), want[page], `read ${order.join(', ')}: page ${page}`);
    assert.ok(!doc.modified, 'reading marks nothing changed');
  }
  // Page 3 alone: its runs already carry their derived ids, and reading the
  // other pages afterwards renames nothing.
  const doc = await reopen(bytes, [3]);
  const early = doc.annotations.map((m) => [m, m.id]);
  assert.deepEqual(idsOn(doc, 3), want[3]);
  await reopen(bytes, [2, 1], { into: doc });
  for (const [model, id] of early) assert.equal(model.id, id, 'no id of a markup already made changed');
  // Without the data ids in the claims the read order decided (what this replaces).
  const unlisted = markupIdPlan(markupIdClaims(await PDFDocument.load(bytes)).map((list) => list.filter(([rank]) => rank !== 1)));
  assert.equal(unlisted.keeper.has(runIds[0]), false);
});

test('run data saved as UTF-16 hex: the claims read the text pdf-lib decodes, and step aside for anything else', async () => {
  const json = (label) => JSON.stringify({ v: 1, kind: 'raceway', rw: { label }, rid: 'run-7', out: { segT: ['16′-1½″'] } });
  for (const text of [json('plain'), json('Koelwater µ € 中'), '', 'x', '�', 'a'.repeat(9000)]) {
    const hex = PDFHexString.fromText(text);
    assert.equal(utf16HexText(hex.value), hex.decodeText(), JSON.stringify(text.slice(0, 20)));
    assert.equal(utf16HexText(hex.value), text);
    assert.equal(utf16HexText(hex.value.toLowerCase()), text, 'lower case hex digits');
  }
  // Not for the fast reader: surrogate pairs, no byte order mark, the other
  // byte order, half a unit, something that is not hex. pdf-lib decodes those.
  assert.equal(utf16HexText(PDFHexString.fromText('pipe \u{1F527}').value), null);
  for (const hex of ['00410042', 'FFFE4100', 'FEFF004', 'FEFF00', 'FEFF 0041', 'FEFF00G1', '', 'FE']) {
    assert.equal(utf16HexText(hex), null, hex);
  }
  // In a file: a run whose label holds a character outside ASCII is saved as
  // hex, with and without a surrogate pair; both claim their id by data.
  const texts = ['Koelwater µ', 'pipe \u{1F527}'];
  const runs = texts.map((_, i) => createRacewayAnnotation(pts([100, 100 + i * 100], [400, 100 + i * 100]),
    { kind: 'conduit', conduitType: 'EMT', tradeSize: '3/4' }, 1));
  const bytes = await saveWhole(await blankSet(), runs);
  const lib = await PDFDocument.load(bytes);
  lib.getPages()[0].node.lookup(N('Annots')).asArray().map((ref) => lib.context.lookup(ref))
    .filter((dict) => dict.has(N(MEASURE_EXTRA_KEY))).forEach((dict, i) => {
      const data = JSON.parse(lib.context.lookup(dict.get(N(MEASURE_EXTRA_KEY))).decodeText());
      dict.set(N(MEASURE_EXTRA_KEY), PDFHexString.fromText(JSON.stringify({ ...data, note: texts[i] })));
      dict.delete(N('OPS_MarkupIdV1'));
    });
  const claims = markupIdClaims(await PDFDocument.load(await lib.save({ useObjectStreams: false })));
  assert.deepEqual(claims[0].map(([rank, id]) => `${rank}:${id}`).sort(), runs.map((r) => `1:${r.id}`).sort());
});

// ── Pages moved, removed or inserted in the open document ──

// What a page operation leaves: the file's pages in a new order (pdf-lib
// copies the annotation dictionaries as they are), and the place each page
// counts with (markup-id-page-order.js).
async function pagesMoved(bytes, newOrder) {
  const src = await PDFDocument.load(bytes);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, newOrder.map((p) => p - 1));
  copied.forEach((page) => out.addPage(page));
  const mapping = {};
  for (let old = 1; old <= src.getPageCount(); old++) {
    const at = newOrder.indexOf(old);
    mapping[old] = at < 0 ? null : at + 1;
  }
  return { bytes: new Uint8Array(await out.save({ useObjectStreams: false })), mapping,
    places: movedMarkupIdPageOrder(null, mapping, newOrder.length) };
}

test('pages moved in the open document: the pages not read yet get the ids they would have had, in every read order', async () => {
  const { bytes, runIds, otherIds } = await legacyRunFile({ pages: 3 });
  const all = [...runIds, ...otherIds];
  // Page 3 to the front: the document shows [old 3, old 1, old 2].
  const moved = await pagesMoved(bytes, [3, 1, 2]);
  assert.deepEqual(moved.places, [3, 1, 2]);
  // The claims of the changed file are listed by its new page numbers.
  const plan = markupIdPlan(markupIdClaims(await PDFDocument.load(moved.bytes)), moved.places);
  for (const id of all) assert.equal(plan.keeper.get(id).page, 2, 'the page opened as page 1 is page 2 now and keeps the id');
  const want = {
    1: all.map((id) => `${id.slice(0, 40)}-p1-1`).sort(),
    2: [...all].sort(),
    3: all.map((id) => `${id.slice(0, 40)}-p3-1`).sort(),
  };
  for (const order of allPermutations([1, 2, 3])) {
    const doc = await reopen(moved.bytes, order, { places: moved.places });
    for (const page of [1, 2, 3]) assert.deepEqual(idsOn(doc, page), want[page], `read ${order.join(', ')}: page ${page}`);
  }
  // By page number alone (no places) the new page 1 would take every id.
  assert.deepEqual(idsOn(await reopen(moved.bytes, [1, 2, 3]), 1), [...all].sort());
});

test('a page read before the move keeps its ids through it, and the rest follow the rule in every read order', async () => {
  const { bytes, runIds, otherIds } = await legacyRunFile({ pages: 3 });
  const all = [...runIds, ...otherIds];
  for (const before of [2, 3]) {
    // Read one page of the file as opened: not the keeper's page, so derived ids.
    const opened = await reopen(bytes, [before]);
    assert.deepEqual(idsOn(opened, before), all.map((id) => `${id.slice(0, 40)}-p${before}-1`).sort());
    // Swap pages 1 and 2; the model's markups follow their page.
    const moved = await pagesMoved(bytes, [2, 1, 3]);
    const rest = [1, 2, 3].filter((p) => p !== moved.mapping[before]);
    for (const order of [rest, [...rest].reverse()]) {
      const doc = { ...opened, annotations: opened.annotations.map((m) => ({ ...m, page: moved.mapping[m.page] })) };
      const made = doc.annotations.map((m) => m.id).sort();
      await reopen(moved.bytes, order, { into: doc, places: moved.places });
      assert.deepEqual(idsOn(doc, moved.mapping[before]), made, 'the ids made before the move are the same');
      assert.deepEqual(idsOn(doc, 2), [...all].sort(), `read ${before} before, ${order} after: the page opened as page 1 keeps the ids`);
      assert.equal(new Set(doc.annotations.map((m) => m.id)).size, doc.annotations.length, 'every id unique');
    }
  }
});

test('a page removed and a page inserted: the places follow, and an inserted page never takes an id from the file\'s own', async () => {
  const { bytes, runIds, otherIds } = await legacyRunFile({ pages: 2 });
  const all = [...runIds, ...otherIds];
  // Page 1 (the keeper's page) removed: page 2 is the only page and keeps the ids.
  const removed = await pagesMoved(bytes, [2]);
  assert.deepEqual(removed.places, [2]);
  assert.deepEqual(idsOn(await reopen(removed.bytes, [1], { places: removed.places }), 1), [...all].sort());
  // A copy of the page inserted in front (as a paste of the page clipboard):
  // new page 1 is the new one, the file's page 1 is page 2 now.
  const lib = await PDFDocument.load(bytes);
  const [copy] = await lib.copyPages(lib, [0]);
  lib.insertPage(0, copy);
  const inserted = new Uint8Array(await lib.save({ useObjectStreams: false }));
  const places = movedMarkupIdPageOrder(null, { 1: 2, 2: 3 }, 3);
  assert.deepEqual(places, [3, 1, 2]);
  for (const order of allPermutations([1, 2, 3])) {
    const doc = await reopen(inserted, order, { places });
    assert.deepEqual(idsOn(doc, 2), [...all].sort(), `read ${order.join(', ')}: the file's first page keeps the ids`);
    assert.deepEqual(idsOn(doc, 1), all.map((id) => `${id.slice(0, 40)}-p1-1`).sort());
    assert.deepEqual(idsOn(doc, 3), all.map((id) => `${id.slice(0, 40)}-p3-1`).sort());
  }
});

test('a /Circle that carries OPS_Subtype keeps its id and the key', async () => {
  const circle = createAnnotation({ ...base, page: 1, type: 'circle', x: 240, y: 100, width: 80, height: 60, subject: 'specialty' });
  const bytes = await saveWhole(await blankSet(), [circle]);
  const marked = await editDicts(bytes, 1, (dict) => dict.set(N('OPS_Subtype'), PDFString.of('specialty')));
  const [loaded] = (await reopen(marked, [1])).annotations;
  assert.equal(loaded.id, circle.id);
  const saved = await saveWhole(marked, [loaded]);
  const lib = await PDFDocument.load(saved);
  const dict = lib.getPages()[0].node.lookup(N('Annots')).asArray().map((r) => lib.context.lookup(r))
    .find((d) => d.get(N('Subtype'))?.toString() === '/Circle');
  assert.equal(dict.get(N('OPS_MarkupIdV1')).decodeText(), circle.id);
  assert.equal(dict.get(N('OPS_Subtype')).decodeText(), 'specialty');
});
