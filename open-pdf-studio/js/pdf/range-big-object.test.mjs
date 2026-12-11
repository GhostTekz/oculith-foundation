// A set holding one stream too long to read in one piece on a tablet (an
// attached scan, a scan in a markup's appearance, a sheet's private data)
// saves by range: the stream is left out of the save's small document
// unread, copied with the rest of the file, and comes back byte for byte.
// A save that needs it is refused in words, nothing written. PDF.js reads a
// long range of such a set in parts, or is refused in words over its
// ceiling instead of waiting for ever. The sets are made at test time:
// nothing large is committed. Generated PDFs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { readRangeSaveDocument, SAVE_READ_MAX_BYTES } = await import('./range-document.js');
const { openRangeSave, missReason } = await import('./saver/range-save.js');
const { createRangeTransport, readInCalls } = await import('./file-range.js');
const { StagedRangeSource, STAGED_READ_MAX_BYTES } = await import('./staged-range.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const H = await import('./range-save.testhulp.mjs');
const B = await import('./range-big-object.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};

const MiB = 1024 * 1024;
const QPDF = H.tool('qpdf');
// One more row than the staged read answers: the smallest stream that failed before.
const JUST_OVER = 64 * MiB + 4096;
const sha = (b) => createHash('sha256').update(b).digest('hex');

function openDocument(annotations, { ready = [1, 2], ...extra } = {}) {
  state.documents = [{ id: `big-${Math.random()}`, filePath: 'content://provider/document/scanned-set.pdf', pdfDoc: {},
    currentPage: 1, annotations, pageRotations: {}, pageScales: {}, _annotationPagesReady: new Set(ready),
    textEdits: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

/** The save by range of the real saver over `source` (a tablet's staged copy, capped). */
async function saveByRange(bytes, source, annotations, options) {
  let result = null;
  let appended = 0;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole,
    writeBinaryFileAtomic: whole, writeBinaryFile: whole,
    mobileDocumentAppend: async (uri, token, increment, check) => {
      appended++;
      // What DocumentPlugin.appendCommit writes: the staged copy, then the update.
      result = { bytes: H.concatBytes(bytes, increment), increment, check };
      return { file: 'read-2.pdf', size: result.bytes.length, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc, previous, generation) => {
      doc._rangeSource = B.cappedSource(result.bytes, { token: generation.token });
      doc.pdfDoc = {};
    },
  } };
  const doc = openDocument(annotations, { _rangeSource: source, ...options });
  doc.modified = true;
  recalculateAllMeasurements();
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.map((x) => x?.message ?? String(x)).join(' '));
  let ok;
  try {
    ok = await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true });
  } finally {
    console.error = realError;
  }
  return { ok, ...result, appended, doc, errors };
}

const markups = () => [
  createAnnotation({ author: 'Field engineer', page: 1, type: 'box', x: 100, y: 120, width: 140, height: 70,
    color: '#2563eb', strokeColor: '#2563eb', subject: 'Check riser R-2' }),
  createAnnotation({ author: 'Field engineer', page: 2, type: 'cloud', x: 300, y: 300, width: 200, height: 90,
    color: '#dc2626', strokeColor: '#dc2626', subject: 'RFI 22' }),
];

/** Object numbers an appended update defines ("n g obj"). */
const numbersIn = (increment) => [...Buffer.from(increment).toString('latin1').matchAll(/(?:^|\n)(\d+) (\d+) obj\b/g)]
  .map((m) => Number(m[1]));

/** Subjects of every markup PDF.js reads on `pages` of `bytes`. */
async function subjectsOf(bytes, pages) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const out = [];
    for (const n of pages) {
      for (const a of await (await doc.getPage(n)).getAnnotations()) out.push(`${n}:${a.subtype}:${a.titleObj?.str ?? ''}:${a.subject ?? a.contentsObj?.str ?? ''}`);
    }
    return out;
  } finally {
    await doc.loadingTask.destroy();
  }
}

test('a stream too long to read in one piece is left out unread, wherever the set holds it', async () => {
  // Small sizes: a source that answers 256 KiB at most, a 1 MiB stream.
  for (const where of ['attachment', 'stamp', 'pieceinfo', 'fileattachment']) {
    const { bytes, big } = B.bigObjectSet({ bigBytes: MiB, where });
    const before = await readRangeSaveDocument(B.cappedSource(bytes, { largest: 256 * 1024 }), { leaveOutOver: Infinity });
    assert.match(before.reason, /^unreadable: staged read \d+-\d+: 262144 bytes$/u, `${where}: refused as before`);
    const source = B.cappedSource(bytes, { largest: 256 * 1024 });
    const read = await readRangeSaveDocument(source, { leaveOutOver: 256 * 1024 });
    assert.equal(read.reason, undefined, `${where}: ${read.reason}`);
    assert.deepEqual([...read.leftOut.keys()], [big.n], `${where}: the long stream is left out`);
    assert.equal(read.loaded.has(big.n), false);
    assert.ok(read.leftOut.get(big.n) > MiB, 'with its length on file');
    assert.ok(source.largestReadDone <= 64 * 1024, `${where}: largest read ${source.largestReadDone} bytes (its data is never read)`);
  }
  // A picture the sheet itself draws is in the page's resources: never reached.
  const { bytes } = B.bigObjectSet({ bigBytes: MiB, where: 'page' });
  const read = await readRangeSaveDocument(B.cappedSource(bytes, { largest: 256 * 1024 }), { leaveOutOver: Infinity });
  assert.equal(read.reason, undefined);
  assert.equal(read.leftOut.size, 0);
});

test('the leave-out starts exactly where the staged read stops answering', async () => {
  assert.equal(SAVE_READ_MAX_BYTES, STAGED_READ_MAX_BYTES);
  // A stream whose read is one byte under the limit is read as before; one byte over is left out.
  for (const [delta, leftOut] of [[0, false], [1, true]]) {
    const { bytes, big } = B.bigObjectSet({ bigBytes: 16 * 4096, where: 'attachment' });
    // The read the reader would make: [offset, data end + 32).
    const dataEnd = Buffer.from(bytes).indexOf('\nendstream', big.offset) - big.offset;
    const limit = dataEnd + 32 - delta;
    const source = B.cappedSource(bytes, { largest: limit });
    const read = await readRangeSaveDocument(source, { leaveOutOver: limit });
    assert.equal(read.reason, undefined);
    assert.equal(read.leftOut.has(big.n), leftOut, `limit ${limit}, read ${dataEnd + 32}`);
    const old = await readRangeSaveDocument(B.cappedSource(bytes, { largest: limit }), { leaveOutOver: Infinity });
    assert.equal(!!old.reason, leftOut, 'left out exactly where the read failed before');
  }
});

test('every range-save fixture builds the same small document with the leave-out on and off', async () => {
  const set = await H.drawingSet({ pages: 3, contentBytes: 250_000, imageBytes: 120_000 });
  const table = await H.asTable(set);
  const fixtures = [
    ['stream', set], ['table', table], ['prev chain', await H.withUpdate(await H.withUpdate(table, 'Rev 2'), 'Rev 3')],
    ['hybrid', await H.asHybrid(table)],
  ];
  for (const [name, bytes] of fixtures) {
    const on = await readRangeSaveDocument(H.bytesSource(bytes));
    const off = await readRangeSaveDocument(H.bytesSource(bytes), { leaveOutOver: Infinity });
    assert.equal(on.reason, undefined, name);
    assert.equal(on.leftOut.size, 0, name);
    assert.equal(sha(on.bytes), sha(off.bytes), `${name}: the small document`);
    assert.deepEqual([...on.loaded].sort((a, b) => a - b), [...off.loaded].sort((a, b) => a - b), name);
    const opened = await openRangeSave(H.bytesSource(bytes));
    assert.equal(opened.pdfDoc.context.largestObjectNumber, opened.source.size - 1, `${name}: new numbers start at /Size`);
  }
});

test(`a set with one ${JUST_OVER} byte attached scan saves by range; the scan comes back byte for byte`, async () => {
  const { bytes, big } = B.bigObjectSet({ bigBytes: JUST_OVER, where: 'attachment' });
  const original = sha(bytes.subarray(big.offset, big.end));
  // Before: the staged read refused it, in these words.
  const before = await readRangeSaveDocument(B.cappedSource(bytes), { leaveOutOver: Infinity });
  assert.match(before.reason, /staged read \d+-\d+: 67108864 bytes/u);

  const source = B.cappedSource(bytes);
  const saved = await saveByRange(bytes, source, markups());
  assert.equal(saved.ok, true, saved.errors.join('\n'));
  assert.equal(saved.appended, 1);
  assert.ok(source.largestReadDone < MiB, `largest read ${source.largestReadDone} bytes: the scan was never read`);
  // Only appended; the scan, the HIGHEST object number of the file, untouched.
  assert.equal(Buffer.compare(saved.bytes.subarray(0, bytes.length), bytes), 0, 'the file before the update is unchanged');
  assert.equal(sha(saved.bytes.subarray(big.offset, big.end)), original);
  const numbers = numbersIn(saved.increment);
  assert.ok(numbers.length > 2, 'the save wrote its markups');
  // Each object written is one the file had (changed) or a new one past the
  // scan: no new object takes the scan's number or a free one below it.
  const used = new Set(numbersIn(bytes.subarray(0, big.offset)));
  for (const n of numbers) {
    assert.notEqual(n, big.n, 'the scan is never written');
    assert.ok(n > big.n || used.has(n), `object ${n} written: an old object or past the scan (${big.n})`);
  }
  assert.ok(numbers.some((n) => n > big.n), 'new objects are numbered past the scan');
  if (QPDF) {
    const r = H.qpdfCheck(saved.bytes);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /WARNING/u);
  }
  // Reopened: both markups, and the attachment still listed.
  const subjects = await subjectsOf(saved.bytes, [1, 2]);
  assert.ok(subjects.some((s) => s.startsWith('1:Square')), subjects.join(', '));
  assert.ok(subjects.some((s) => s.startsWith('2:')), subjects.join(', '));
  const doc = await pdfjs.getDocument({ data: saved.bytes.slice(), isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const files = await doc.getAttachments();
    assert.ok(files?.get?.('scan-E-201.tif'), 'the attached scan is still listed');
    const content = await doc.getAttachmentContent('scan-E-201.tif');
    assert.equal(content.length, JUST_OVER);
    assert.equal(sha(content), sha(B.bigData(JUST_OVER)));
  } finally {
    await doc.loadingTask.destroy();
  }
  // A second save appends to the first, the scan still not read.
  const next = B.cappedSource(saved.bytes, { token: 'read-2' });
  const again = await saveByRange(saved.bytes, next, [...saved.doc.annotations, createAnnotation({ author: 'Field engineer', page: 3,
    type: 'box', x: 50, y: 50, width: 60, height: 40, color: '#16a34a', strokeColor: '#16a34a', subject: 'Second save' })], { ready: [1, 2, 3] });
  assert.equal(again.ok, true, again.errors.join('\n'));
  assert.equal(sha(again.bytes.subarray(big.offset, big.end)), original);
  assert.ok(next.largestReadDone < MiB);
  if (QPDF) assert.equal(H.qpdfCheck(again.bytes).status, 0);
});

test('a save that needs the left-out stream is refused in words, nothing written, the markups kept', async () => {
  // A File Attachment markup on a loaded sheet whose file is the long stream:
  // the saver looks the file up to tell how to keep the markup.
  const { bytes } = B.bigObjectSet({ bigBytes: JUST_OVER, where: 'fileattachment' });
  const models = markups();
  const saved = await saveByRange(bytes, B.cappedSource(bytes), models, { ready: [1, 2] });
  assert.equal(saved.ok, false);
  assert.equal(saved.appended, 0, 'nothing was handed to the native side');
  assert.equal(saved.doc.modified, true, 'the changes stay unsaved (and in recovery)');
  assert.equal(saved.doc.annotations.length, models.length);
  assert.ok(saved.errors.some((e) => e.includes('This change needs a part of the set that is too large to read on a tablet. Save it on a computer. Your markups are kept in recovery.')),
    saved.errors.join('\n'));
  // With the File Attachment's sheet not read in this session, the file is the truth: it saves.
  const other = await saveByRange(bytes, B.cappedSource(bytes), markups().filter((m) => m.page === 2), { ready: [2] });
  assert.equal(other.ok, true, other.errors.join('\n'));
});

test('which guard words a look past the small document gets', () => {
  assert.equal(missReason(new Set([12]), new Map([[12, 70 * MiB]])), 'large-part');
  assert.equal(missReason(new Set([7]), new Map([[12, 70 * MiB]])), 'structure');
  assert.equal(missReason(new Set([7]), undefined), 'structure');
});

/** PDF.js over `source` through the editor's transport. */
function openPdfjs(source, onTooLong) {
  return pdfjs.getDocument({
    range: createRangeTransport(pdfjs, source, null, { onTooLong }), rangeChunkSize: 64 * 1024,
    disableAutoFetch: true, disableStream: true, isEvalSupported: false, verbosity: 0,
  });
}

const within = (promise, ms) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);

test('PDF.js reads a long range of a tablet source in parts, and a range over its ceiling fails in words, not by waiting', async () => {
  const { bytes } = B.bigObjectSet({ bigBytes: 3 * MiB, where: 'page' });
  const source = B.cappedSource(bytes, { largest: MiB });
  source.largestRead = MiB;
  source.largestRequest = 8 * MiB;
  const task = openPdfjs(source);
  const doc = await task.promise;
  try {
    // The sheet's text: PDF.js reads the picture it draws whole to learn its kind.
    const text = await within((await doc.getPage(1)).getTextContent(), 20000);
    assert.match(text.items.map((i) => i.str).join(''), /Sheet E-201/u);
    assert.ok(source.reads.some(([b, e]) => e - b === MiB), 'the picture was read');
    assert.ok(source.largestReadDone <= MiB, `every read at most what the source answers (${source.largestReadDone})`);
  } finally {
    await task.destroy();
  }

  // Over the ceiling, in a process of its own: PDF.js leaves the failed
  // request's error unhandled once more when the document closes (the app
  // only records such errors, main.js); the test runner would count it.
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./range-big-object.ceiling.testhulp.mjs', import.meta.url))],
    { encoding: 'utf8', timeout: 60000 });
  const line = child.stdout.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, child.stdout + child.stderr);
  const r = JSON.parse(line);
  assert.equal(r.firstAsk, 'rejected', 'the sheet\'s text fails, it does not wait');
  assert.equal(r.told.length, 1, 'said once');
  assert.ok(r.told[0].bytes > 4 * MiB && r.told[0].most === 4 * MiB, JSON.stringify(r.told));
  assert.ok(r.largestRead <= MiB, 'nothing long was read');
  assert.match(r.otherSheet, /Sheet E-202/u, 'the other sheets still read');
  assert.ok(r.loose.every((m) => m.includes('range-refused-on-this-device')), r.loose.join('\n'));
});

test('a source without a read limit is read in one call, as before', async () => {
  const reads = [];
  const source = { length: 100 * MiB, read: async (b, e) => { reads.push([b, e]); return new Uint8Array(e - b); } };
  await readInCalls(source, 0, 40 * MiB);
  assert.deepEqual(reads, [[0, 40 * MiB]]);
});

test('the staged copy (64 MiB per answer) gives PDF.js a 96 MiB picture in 32 MiB parts', async () => {
  const { bytes } = B.bigObjectSet({ bigBytes: 96 * MiB, where: 'page' });
  const asked = [];
  // What mobile_document.rs answers: at most 64 MiB of the range in the query.
  const fetchImpl = async (url) => {
    const [, a, b] = /range=(\d+)-(\d+)/u.exec(url).map(Number);
    asked.push(b + 1 - a);
    const body = bytes.slice(a, Math.min(b + 1, a + STAGED_READ_MAX_BYTES, bytes.length));
    return { status: 206, arrayBuffer: async () => body.buffer };
  };
  const source = new StagedRangeSource({ path: 'content://x', file: 'read-1.pdf', size: bytes.length, end: async () => {}, token: 'read-1', fetchImpl });
  const task = openPdfjs(source);
  const doc = await task.promise;
  try {
    const text = await within((await doc.getPage(1)).getTextContent(), 60000);
    assert.match(text.items.map((i) => i.str).join(''), /Sheet E-201/u);
    assert.ok(Math.max(...asked) <= 32 * MiB, `largest ask ${Math.max(...asked)}`);
    assert.ok(asked.filter((n) => n === 32 * MiB).length >= 2, 'the picture came in 32 MiB parts');
  } finally {
    await task.destroy();
  }
  // The save's small document still reads nothing long from it.
  const read = await readRangeSaveDocument(source);
  assert.equal(read.reason, undefined);
  assert.equal(read.leftOut.size, 0, 'the picture the sheet draws is not reached at all');
});
