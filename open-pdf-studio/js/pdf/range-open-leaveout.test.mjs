// A set too large to parse whole on a tablet that holds one stream too long
// for the staged copy to answer in one piece (an attached scan): its
// open-time small document leaves that stream out unread, as the save by
// range does, so the markups of every other sheet are read and can be
// changed and saved again. A sheet whose markups reach the left-out stream
// (a File Attachment of that scan, a stamp that draws it) stays unread: its
// markups stay in the file. A set the tablet can parse whole is read as
// before. The real loadPDF by range from a staged copy that answers at most
// 64 MiB per read, the real pdf-lib worker (run in this process) and the
// real save by range. The sets are made at test time; generated PDFs only.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
  '../core/document-lifecycle.js', './range-document.js', './file-range.js', './staged-range.js', './saved-generation.js', './own-catalog.js',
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

const MiB = 1024 * 1024;
// The staged copies (staged-range.js fetches http://ocudoc.localhost/<file>?range=a-b):
// file name -> bytes. Like the shell's read_range, one answer holds at most 64 MiB.
const ANSWER_MAX = 64 * MiB;
const staged = new Map();
const served = { bytes: 0, largest: 0 };
globalThis.fetch = async (url) => {
  const m = /^http:\/\/ocudoc\.localhost\/([^?]+)\?range=(\d+)-(\d+)$/.exec(String(url));
  const bytes = m && staged.get(decodeURIComponent(m[1]));
  if (!bytes) return new Response(null, { status: 404 });
  const begin = Number(m[2]);
  const end = Math.min(bytes.length, Number(m[3]) + 1, begin + ANSWER_MAX);
  served.bytes += end - begin;
  served.largest = Math.max(served.largest, end - begin);
  return new Response(bytes.slice(begin, end), { status: 206 });
};

const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { documentClosed } = await import('../core/document-lifecycle.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { readRangeDocument, SAVE_READ_MAX_BYTES } = await import('./range-document.js');
const H = await import('./range-save.testhulp.mjs');
const B = await import('./range-big-object.testhulp.mjs');

console.log = () => {};
const informed = [];
console.info = (...parts) => { informed.push(parts.map(String).join(' ')); };
const warned = [];
console.warn = (...parts) => { warned.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };

const N = (name) => PDFName.of(name);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const said = [];
const turns = (ms = 40) => new Promise((r) => setTimeout(r, ms));
// The page objects of bigObjectSet: sheet p (1-based) is object 3 + 2p.
const pageObject = (p) => 3 + 2 * p;

function show(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

function closeAll(t) {
  t.after(async () => {
    for (const doc of state.documents) {
      L.cancelAnnotationLoading(doc);
      doc._pdfLibSource?.session?.close({ now: true });
      try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
    }
    state.documents = [];
    globalThis.__loaderTest = null;
    staged.clear();
  });
}

/** loadPDF of the document `uri` as the tablet opens it: staged as `file`, read by range from that copy. */
async function openOnTablet(bytes, uri, file) {
  staged.set(file, bytes);
  served.bytes = 0;
  served.largest = 0;
  served.staged = served.ended = 0;
  workers.length = 0;
  const doc = show(createDocument(uri));
  said.length = 0;
  warned.length = 0;
  informed.length = 0;
  globalThis.__loaderTest = { impl: {
    setViewMode: async () => { await L.ensureAnnotationsForPage(1, doc); },
    loadBookmarksFromPdf: async () => [],
    showMessage: (message) => { said.push(String(message)); },
    isTauri: () => true,
    isMobile: () => true,
    nativeRenderAvailable: () => false,
    mobileDocumentStage: async () => {
      served.staged++;
      return { file, size: bytes.length, token: 'read-1', end: async () => { served.ended++; }, again: null };
    },
    offerBeforeOpen: async () => ({ asked: [], unsettled: [] }),
  } };
  const errors = [];
  const quiet = console.error;
  console.error = (...parts) => { errors.push(parts.map((p) => p?.message ?? String(p)).join(' ')); };
  try {
    await L.loadPDF(uri, 0, null, { exactScopeGranted: true });
  } finally { console.error = quiet; }
  assert.ok(doc.pdfDoc, `the set opened ${errors.join(' | ')}`);
  await doc._catalogApplied;
  for (let p = 1; p <= doc.pdfDoc.numPages; p++) await L.ensureAnnotationsForPage(p, doc);
  await turns();
  return doc;
}

/** Save on the tablet: by range, the update appended to the staged copy and staged as `nextFile`. */
async function saveOnTablet(doc, bytes, nextFile, duringWrite = null) {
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
      await duringWrite?.();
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

const boxes = (doc, page) => doc.annotations.filter((a) => a.page === page && a.type === 'box');
const box = (page, x, y, subject) => createAnnotation({ author: 'Field engineer', page, type: 'box', x, y, width: 140, height: 70,
  color: '#2563eb', strokeColor: '#2563eb', subject });
const sameBox = (a, b) => ['x', 'y', 'width', 'height'].every((k) => Object.is(a[k], b[k]));
/** Object numbers an appended update defines ("n g obj"). */
const numbersIn = (increment) => [...Buffer.from(increment).toString('latin1').matchAll(/(?:^|\n)(\d+) (\d+) obj\b/g)]
  .map((m) => Number(m[1]));

/** The subtypes of the markups pdf-lib finds on each sheet of `bytes`. */
async function subtypesBySheet(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  return lib.getPages().map((page) => {
    const annots = page.node.lookup(N('Annots'));
    return (annots instanceof PDFArray ? annots.asArray() : []).map((ref) => {
      const dict = lib.context.lookup(ref);
      return dict instanceof PDFDict ? String(dict.get(N('Subtype'))) : null;
    });
  });
}

// ─── The small document ──────────────────────────────────────────────────

test('the open-time small document leaves a stream too long to read in one piece out, and names the sheets whose markups reach it', async () => {
  // Small sizes: a source that answers 256 KiB at most, a 1 MiB stream.
  const want = { attachment: [], fileattachment: [pageObject(1)], stamp: [pageObject(1)], pieceinfo: [], page: [] };
  for (const [where, pages] of Object.entries(want)) {
    const { bytes, big } = B.bigObjectSet({ bigBytes: MiB, where });
    // As before: without the leave-out the open-time small document cannot be made.
    const before = await readRangeDocument(B.cappedSource(bytes, { largest: 256 * 1024 }), { optionalContent: true });
    if (where === 'page') assert.ok(before?.bytes, 'a picture a sheet draws is never reached');
    else assert.equal(before, null, `${where}: no small document without the leave-out`);
    const source = B.cappedSource(bytes, { largest: 256 * 1024 });
    const read = await readRangeDocument(source, { optionalContent: true, leaveOutOver: 256 * 1024 });
    assert.ok(read?.bytes, `${where}: the small document is made`);
    assert.deepEqual([...read.leftOut.keys()], where === 'page' ? [] : [big.n], `${where}: the long stream is left out`);
    assert.deepEqual([...read.leftOutPages], pages, `${where}: the sheets whose markups reach it`);
    assert.ok(source.largestReadDone <= 64 * 1024, `${where}: largest read ${source.largestReadDone} bytes (its data is never read)`);
    // pdf-lib reads the small document: the three sheets, the left-out stream not in it.
    const lib = await PDFDocument.load(read.bytes, { updateMetadata: false });
    assert.equal(lib.getPageCount(), 3);
    assert.equal([...lib.context.enumerateIndirectObjects()].some(([ref]) => ref.objectNumber === big.n), false, `${where}: not in the small document`);
  }
});

test('without the leave-out the open-time small document is the same as before', async () => {
  for (const where of ['attachment', 'fileattachment', 'stamp', 'page']) {
    const { bytes } = B.bigObjectSet({ bigBytes: MiB, where });
    const plain = await readRangeDocument(H.bytesSource(bytes), { optionalContent: true });
    const unlimited = await readRangeDocument(H.bytesSource(bytes), { optionalContent: true, leaveOutOver: Infinity });
    // Over half the file: refused as before; else the same bytes.
    if (plain === null) { assert.equal(unlimited, null, where); continue; }
    assert.equal(sha(plain.bytes), sha(unlimited.bytes), `${where}: the same small document`);
    assert.equal(plain.leftOut.size, 0);
    assert.equal(plain.leftOutPages.size, 0);
  }
  assert.equal(SAVE_READ_MAX_BYTES, ANSWER_MAX, 'the leave-out is the staged copy\'s answer');
});

// ─── On the tablet ───────────────────────────────────────────────────────

// The PDF.js task has no document until its first ranges arrive. A
// missing range or a tab closed during that interval must free the queue.
for (const when of ['staging', 'reading', 'failure']) {
  test(`an open releases the tablet and the document queue on ${when === 'failure' ? 'range failure' : 'close while ' + when}`, { timeout: 5000 }, async (t) => {
    closeAll(t);
    const uri = `content://provider/document/${when}.pdf`;
    const doc = show(createDocument(uri));
    let hidden = false, ends = 0, asked = 0, messages = 0;
    let started, resume;
    const firstRead = new Promise((resolve) => { started = resolve; });
    const waiting = new Promise((resolve) => { resume = resolve; });
    const fetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = fetch;
      resume();
      L.clearCachedPdfBytes(uri);
    });
    globalThis.fetch = async () => {
      started();
      if (when !== 'failure') await waiting;
      return new Response(null, { status: 500 });
    };
    globalThis.__loaderTest = { impl: {
      showLoading: () => { hidden = false; },
      hideLoading: () => { hidden = true; },
      showMessage: () => { messages++; },
      isTauri: () => true, isMobile: () => true, nativeRenderAvailable: () => false,
      mobileDocumentStage: async () => {
        if (when === 'staging') { started(); await waiting; }
        return { file: 'read-pending.pdf', size: 256 * MiB, token: 'pending', end: async () => { ends++; } };
      },
      offerBeforeOpen: async () => ({ asked: [], unsettled: [] }),
      offerAfterFailedOpen: async () => { asked++; return { handled: false }; },
    } };
    const loading = L.loadPDF(uri, 0, null, { exactScopeGranted: true });
    await firstRead;
    if (when !== 'failure') {
      state.documents = [];
      documentClosed(doc);
    }
    await loading;
    assert.ok(hidden, 'the loading panel is gone');
    assert.equal(doc._isLoading, false);
    assert.ok(!doc.pdfDoc);
    assert.equal(asked, when === 'failure' ? 1 : 0, 'the interrupted-save check still runs on failure');
    assert.equal(messages, when === 'failure' ? 1 : 0);
    L.clearCachedPdfBytes(uri);
    resume();
    await turns();
    assert.equal(ends, 1, 'including a staged copy returned after close');
    assert.ok(!doc.pdfDoc, 'a late answer never reopens a closed tab');
  });
}

test('a small tablet drawing opens whole from one staged copy and preserves the original bytes and marks', async (t) => {
  closeAll(t);
  const uri = 'content://provider/document/marked-sheet.pdf';
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([800, 600]);
  const mark = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [10, 30, 150, 130] }));
  page.node.set(N('Annots'), pdf.context.obj([mark]));
  const bytes = await pdf.save({ useObjectStreams: false });
  assert.ok(bytes.length < L.STAGED_RANGE_BYTES);
  const doc = await openOnTablet(bytes, uri, 'read-small.pdf');
  assert.equal(served.staged, 1);
  assert.equal(served.ended, 1);
  assert.equal(served.bytes, bytes.length);
  assert.equal(L.getStagedRangeSource(uri), undefined);
  assert.equal(sha(L.getCachedPdfBytes(uri)), sha(bytes));
  assert.equal(boxes(doc, 1).length, 1);
});

// 193 MiB of attached scan: the set is over the 192 MiB a tablet parses whole.
const LARGE_SCAN = 193 * MiB;

test('a set over 192 MB whose File Attachment holds a 193 MiB scan: that sheet stays unread, the others are read, saved and read again', async (t) => {
  closeAll(t);
  const uri = 'content://provider/document/attached-scan.pdf';
  const { bytes, big } = B.bigObjectSet({ bigBytes: LARGE_SCAN, where: 'fileattachment' });
  assert.ok(bytes.length > L.TABLET_WHOLE_PARSE_MAX_BYTES, `the set is ${(bytes.length / MiB).toFixed(0)} MiB`);
  const scan = sha(bytes.subarray(big.offset, big.end));

  const doc = await openOnTablet(bytes, uri, 'read-1.pdf');
  assert.deepEqual(L.unreadMarkupSheets(doc).map((s) => [s.page, s.cause]), [[1, 'too-large']], `only sheet 1 stays unread ${warned.join(' | ')}`);
  assert.equal(doc.annotations.length, 0, 'the File Attachment does not enter the model without its file');
  assert.deepEqual([...doc._annotationPagesReady].sort(), [2, 3], 'sheets 2 and 3 are read');
  assert.equal(said.filter((m) => /too large/i.test(m) || m === 'markupsUnreadDrawingTooLarge').length, 0, `no notice for the whole set ${said.join(' | ')}`);
  assert.ok(informed.some((l) => l.includes('[loader] range document: 1 stream(s) too long to read in one piece left out unread (193 MB); markups on 1 sheet(s)')), informed.join('\n'));
  assert.ok(workers.length >= 1 && workers.every((w) => w.bytes < 4 * MiB), 'the worker got the small document');
  assert.ok(served.largest <= ANSWER_MAX && served.bytes < 8 * MiB, `read ${(served.bytes / MiB).toFixed(1)} MiB of the set`);

  // A rectangle on sheets 2 and 3; saved by range.
  const made = [box(2, 300, 300, 'Check riser R-2'), box(3, 500, 400, 'RFI 22')];
  doc.annotations.push(...made);
  doc.modified = true;
  const out = await saveOnTablet(doc, bytes, 'read-2.pdf');
  assert.equal(out.ok, true, `the save by range goes through ${[...out.errors, ...out.said].join(' | ')}`);
  assert.equal(Buffer.compare(out.bytes.subarray(0, bytes.length), bytes), 0, 'only appended');
  assert.equal(sha(out.bytes.subarray(big.offset, big.end)), scan, 'the scan byte for byte');
  assert.equal(numbersIn(out.increment).includes(big.n), false, 'the update does not take the scan\'s number');
  assert.deepEqual(await subtypesBySheet(out.bytes), [['/FileAttachment'], ['/Square'], ['/Square']], 'the File Attachment kept, the rectangles added');
  if (H.tool('qpdf')) assert.equal(H.qpdfCheck(out.bytes).status, 0, 'qpdf finds the saved set whole');

  // Opened again: the rectangles with exactly their boxes; sheet 1 still unread.
  for (const d of state.documents) { L.cancelAnnotationLoading(d); d._pdfLibSource?.session?.close({ now: true }); }
  const again = await openOnTablet(out.bytes, uri, 'read-3.pdf');
  assert.deepEqual(L.unreadMarkupSheets(again).map((s) => [s.page, s.cause]), [[1, 'too-large']], `sheet 1 unread again ${warned.join(' | ')}`);
  for (const m of made) {
    const there = boxes(again, m.page);
    assert.equal(there.length, 1, `sheet ${m.page}: its rectangle is read`);
    assert.ok(sameBox(there[0], m), `sheet ${m.page}: exactly its box ${JSON.stringify([there[0].x, there[0].y, there[0].width, there[0].height])}`);
  }

  // Changed and saved again after the reopen: the scan still byte for byte.
  boxes(again, 3)[0].x += 40;
  boxes(again, 3)[0].modifiedAt = new Date().toISOString();
  again.annotations.push(box(2, 600, 200, 'Second check'));
  again.modified = true;
  const second = await saveOnTablet(again, out.bytes, 'read-4.pdf');
  assert.equal(second.ok, true, `the second save goes through ${[...second.errors, ...second.said].join(' | ')}`);
  assert.equal(Buffer.compare(second.bytes.subarray(0, out.bytes.length), out.bytes), 0, 'only appended again');
  assert.equal(sha(second.bytes.subarray(big.offset, big.end)), scan, 'the scan byte for byte after the second save');
  assert.equal(numbersIn(second.increment).includes(big.n), false);
  assert.deepEqual(await subtypesBySheet(second.bytes), [['/FileAttachment'], ['/Square', '/Square'], ['/Square']]);
  if (H.tool('qpdf')) assert.equal(H.qpdfCheck(second.bytes).status, 0);
});

test('a set over 192 MB whose 193 MiB scan is only attached to the set: every sheet is read', async (t) => {
  closeAll(t);
  const uri = 'content://provider/document/attached-only.pdf';
  const { bytes, big } = B.bigObjectSet({ bigBytes: LARGE_SCAN, where: 'attachment' });
  const doc = await openOnTablet(bytes, uri, 'only-1.pdf');
  assert.deepEqual(L.unreadMarkupSheets(doc), [], `no sheet unread ${warned.join(' | ')}`);
  doc.annotations.push(box(1, 200, 200, 'Sheet 1'), box(3, 500, 400, 'Sheet 3'));
  doc.modified = true;
  const out = await saveOnTablet(doc, bytes, 'only-2.pdf');
  assert.equal(out.ok, true, [...out.errors, ...out.said].join(' | '));
  assert.equal(sha(out.bytes.subarray(big.offset, big.end)), sha(bytes.subarray(big.offset, big.end)));
  for (const d of state.documents) { L.cancelAnnotationLoading(d); d._pdfLibSource?.session?.close({ now: true }); }
  const again = await openOnTablet(out.bytes, uri, 'only-3.pdf');
  // Before, the reopened set had no small document and no whole parse: every sheet with markups stayed unread.
  assert.deepEqual(L.unreadMarkupSheets(again), [], `the saved rectangles are read again ${warned.join(' | ')}`);
  assert.deepEqual([1, 3].map((p) => boxes(again, p).length), [1, 1]);
});

test('a set under 192 MB with a 96 MiB attached scan: read whole as before, nothing left out', async (t) => {
  closeAll(t);
  const uri = 'content://provider/document/attached-medium.pdf';
  const { bytes } = B.bigObjectSet({ bigBytes: 96 * MiB, where: 'fileattachment' });
  assert.ok(bytes.length > L.STAGED_RANGE_BYTES && bytes.length < L.TABLET_WHOLE_PARSE_MAX_BYTES);
  const doc = await openOnTablet(bytes, uri, 'medium-1.pdf');
  assert.deepEqual(L.unreadMarkupSheets(doc), [], `no sheet unread ${warned.join(' | ')}`);
  assert.ok(workers.some((w) => w.bytes === bytes.length), 'the worker got the whole file, as before');
  assert.equal(informed.some((l) => l.includes('left out unread')), false, 'nothing left out');
  assert.deepEqual(doc.annotations.map((a) => a.page), [1], 'the File Attachment on sheet 1 is read');
});

test('a staged drawing below the whole-file limit saves twice without reading the page image', async (t) => {
  closeAll(t);
  const uri = 'content://provider/document/staged-scan.pdf';
  const { bytes } = B.bigObjectSet({ bigBytes: 50 * MiB, where: 'page' });
  const doc = await openOnTablet(bytes, uri, 'scan-1.pdf');
  const previous = state.preferences.incrementalSave;
  t.after(() => { state.preferences.incrementalSave = previous; L.clearCachedPdfBytes(uri); });
  state.preferences.incrementalSave = true;
  assert.equal(L.getCachedPdfBytes(uri), undefined);
  const before = served.bytes;
  let base = bytes;
  for (const page of [2, 3]) {
    doc.annotations.push(box(page, 100, 200, 'Check clearance'));
    doc.modified = true;
    const out = await saveOnTablet(doc, base, `scan-${page}.pdf`);
    assert.equal(out.ok, true, out.errors.join(' | '));
    assert.equal(out.token, `read-${page - 1}`);
    assert.equal(out.check.base, base.length);
    assert.equal(L.getPdfByteLength(uri), out.bytes.length);
    assert.equal(L.getCachedPdfBytes(uri), undefined);
    assert.equal(doc._rangeSource.memory, null);
    base = out.bytes;
  }
  assert.ok(served.bytes - before < 4 * MiB, 'only the catalog, page tree and markups were needed');
  assert.deepEqual(await subtypesBySheet(base), [[], ['/Square'], ['/Square']]);
  if (H.tool('qpdf')) assert.equal(H.qpdfCheck(base).status, 0);
});

test('a whole read during a tablet write cannot hide the saved version on the next save', async (t) => {
  closeAll(t);
  const uri = 'content://provider/document/export-overlap.pdf';
  const { bytes } = B.bigObjectSet({ bigBytes: 48 * MiB, where: 'page' });
  const doc = await openOnTablet(bytes, uri, 'before.pdf');
  const previous = state.preferences.incrementalSave;
  t.after(() => { state.preferences.incrementalSave = previous; L.clearCachedPdfBytes(uri); });
  state.preferences.incrementalSave = true;
  doc.annotations.push(box(3, 100, 200, 'Check opening'));
  doc.modified = true;
  let read;
  const out = await saveOnTablet(doc, bytes, 'after.pdf', async () => {
    read = await L.getPdfBytes(uri);
  });
  assert.equal(out.ok, true, out.errors.join(' | '));
  assert.equal(read.length, bytes.length);
  assert.equal(L.getPdfByteLength(uri), out.bytes.length);
  assert.equal(sha(await L.getPdfBytes(uri)), sha(out.bytes));
});
