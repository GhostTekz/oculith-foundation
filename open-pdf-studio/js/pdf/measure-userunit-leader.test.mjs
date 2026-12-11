// A save by range corrects the app's own old derived /Measure (per model
// point, as v.53 wrote it) on UserUnit sheets it does not rewrite, to what a
// save of the read sheet writes (per PDF unit), and nothing else: not a
// moved markup, not a /Measure without the app's marker, not a read sheet,
// not a set without UserUnit sheets. Generated PDFs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFNumber, PDFArray, PDFDict } from 'pdf-lib';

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
const { measureVoorMeting } = await import('./saver/ext-natief.js');
const { correctDerivedMeasures } = await import('./saver/measure-userunit.js');
const { snapshotObjects } = await import('./saver/incremental.js');
const H = await import('./range-save.testhulp.mjs');

console.log = () => {};
console.info = () => {};
console.warn = () => {};
const N = (s) => PDFName.of(s);
const QPDF = H.tool('qpdf');
const basis = { author: 'Field engineer' };

/** Three sheets: 1 without /UserUnit, 2 at 2 (with a CropBox off the origin), 3 at 0.5. */
async function blankSet({ userUnits = true } = {}) {
  const d = await PDFDocument.create();
  d.addPage([1191, 842]);
  const p2 = d.addPage([1191, 842]);
  const p3 = d.addPage([1191, 842]);
  if (userUnits) {
    p2.node.set(N('UserUnit'), PDFNumber.of(2));
    p3.node.set(N('UserUnit'), PDFNumber.of(0.5));
  }
  p2.node.set(N('CropBox'), d.context.obj([10, 20, 1181, 822]));
  return new Uint8Array(await d.save({ useObjectStreams: false }));
}

const models = () => [
  createAnnotation({ ...basis, page: 1, type: 'box', x: 100, y: 100, width: 80, height: 40, color: '#2563eb', strokeColor: '#2563eb' }),
  createAnnotation({ ...basis, page: 2, type: 'measureDistance', startX: 120, startY: 318, endX: 1720, endY: 318,
    leaderStartX: 120, leaderStartY: 300, leaderEndX: 1720, leaderEndY: 300, dimExtension: true,
    measureValue: 12.5, measureUnit: 'm', measureText: '12.50 m', subject: 'Busway B-1' }),
  createAnnotation({ ...basis, page: 2, type: 'measureArea', points: [{ x: 200, y: 400 }, { x: 1400, y: 400 },
    { x: 1400, y: 1100 }, { x: 200, y: 1100 }], measureValue: 84.37, measureUnit: 'm²', measureText: '84.37 m²', subject: 'Hall A' }),
  createAnnotation({ ...basis, page: 2, type: 'measurePerimeter', points: [{ x: 300, y: 1200 }, { x: 900, y: 1200 },
    { x: 900, y: 1500 }], measureValue: 7.25, measureUnit: 'm', measureText: '7.25 m', subject: 'Tray run' }),
  createAnnotation({ ...basis, page: 2, type: 'measureDistance', startX: 120, startY: 1618, endX: 820, endY: 1618,
    leaderStartX: 120, leaderStartY: 1600, leaderEndX: 820, leaderEndY: 1600, dimExtension: true,
    measureValue: 5.5, measureUnit: 'm', measureText: '5.50 m', subject: 'Moved by another program' }),
  createAnnotation({ ...basis, page: 3, type: 'measureDistance', startX: 60, startY: 118, endX: 460, endY: 118,
    leaderStartX: 60, leaderStartY: 100, leaderEndX: 460, leaderEndY: 100, dimExtension: true,
    measureValue: 30, measureUnit: 'ft', measureText: '30.00 ft', subject: 'Feeder F-3' }),
  createAnnotation({ ...basis, page: 3, type: 'measureArea', points: [{ x: 50, y: 150 }, { x: 450, y: 150 },
    { x: 450, y: 350 }], measureValue: 1200.5, measureUnit: 'sq ft', measureText: '1200.50 sq ft', subject: 'Room 3' }),
  createAnnotation({ ...basis, page: 3, type: 'measureDistance', startX: 60, startY: 380, endX: 260, endY: 380,
    measureValue: 15, measureUnit: 'ft', measureText: '15.00 ft', subject: 'Another program\'s scale' }),
];

function openDocument(annotations, extra) {
  state.documents = [{ id: `uu-${Math.random()}`, filePath: 'content://provider/document/uu-set.pdf', pdfDoc: {},
    currentPage: 1, annotations, pageRotations: {}, pageScales: {}, textEdits: [], ...extra }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

/** The whole-file save with every sheet read (what a read sheet's save writes). */
async function saveWhole(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
    writeBinaryFile: (_p, data) => { saved = data; return true; },
  } };
  openDocument(annotations, { filePath: 'C:/uu/whole.pdf', _annotationPagesReady: new Set([1, 2, 3]) });
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
  return new Uint8Array(saved);
}

async function saveByRange(bytes, annotations, ready) {
  let result = null;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole, writeBinaryFileAtomic: whole, writeBinaryFile: whole,
    mobileDocumentAppend: async (_uri, _token, increment) => {
      result = { bytes: H.concatBytes(bytes, increment), increment };
      return { file: 'read-2.pdf', size: result.bytes.length, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc) => { doc.pdfDoc = {}; },
  } };
  const infos = [];
  const realInfo = console.info;
  console.info = (...a) => infos.push(a.join(' '));
  try {
    openDocument(annotations, { _rangeSource: H.bytesSource(bytes, 'read-1'), _annotationPagesReady: new Set(ready) });
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true }), true);
  } finally {
    console.info = realInfo;
  }
  return { ...result, infos };
}

/** Every measurement markup of `bytes` by subject: its /Measure /X /C, /R, /L or /Vertices, value, page. */
async function measures(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = new Map();
  doc.getPages().forEach((page, i) => {
    const annots = page.node.lookup(N('Annots'));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const d = doc.context.lookup(ref);
      const m = d?.lookup?.(N('Measure'));
      if (!(m instanceof PDFDict)) continue;
      const x0 = m.lookup(N('X')).lookup(0);
      out.set(d.lookup(N('Subj')).decodeText(), {
        page: i + 1, c: x0.lookup(N('C')).asNumber(), r: m.lookup(N('R'))?.decodeText(), marked: m.get(N('OPS_RevuMeasure')) !== undefined,
        value: d.lookup(N('OPS_MeasureValue'))?.asNumber(),
        l: d.lookup(N('L'))?.asArray().map((n) => n.asNumber()), v: d.lookup(N('Vertices'))?.asArray().map((n) => n.asNumber()),
      });
    }
  });
  return out;
}

const shoelace = (v) => { let s = 0; for (let i = 0; i < v.length; i += 2) { const j = (i + 2) % v.length; s += v[i] * v[j + 1] - v[j] * v[i + 1]; } return Math.abs(s) / 2; };
const pathLength = (v) => { let s = 0; for (let i = 2; i < v.length; i += 2) s += Math.hypot(v[i] - v[i - 2], v[i + 1] - v[i - 1]); return s; };
/** What another reader makes of /L or /Vertices and /X /C. */
const readerValue = (m, kind) => (kind === 'area' ? shoelace(m.v) * m.c * m.c : m.l ? Math.hypot(m.l[2] - m.l[0], m.l[3] - m.l[1]) * m.c : pathLength(m.v) * m.c);

/**
 * The set as v.53 saved it: each derived /Measure per model point (the old
 * writer: measureVoorMeting without the UserUnit), one distance moved by
 * another program afterwards, one distance whose /Measure lost the app's
 * marker (another program's scale).
 */
async function asV53(saved, made) {
  const doc = await PDFDocument.load(saved, { updateMetadata: false });
  const bySubject = new Map(made.map((m) => [m.subject, m]));
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(N('Annots'));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const d = doc.context.lookup(ref);
      const subject = d.lookup(N('Subj'))?.decodeText();
      const model = bySubject.get(subject);
      if (!model || !(d.lookup(N('Measure')) instanceof PDFDict)) continue;
      d.set(N('Measure'), measureVoorMeting(doc.context, model, 1));
      if (subject === 'Moved by another program') {
        const l = d.lookup(N('L')).asArray().map((n) => n.asNumber());
        d.set(N('L'), doc.context.obj([l[0] + 15, l[1], l[2] + 15, l[3]]));
      }
      if (subject === 'Another program\'s scale') d.lookup(N('Measure')).delete(N('OPS_RevuMeasure'));
    }
  }
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const CORRECTED = ['Busway B-1', 'Hall A', 'Tray run', 'Feeder F-3', 'Room 3'];
const kindOf = (s) => (s === 'Hall A' || s === 'Room 3' ? 'area' : 'length');

test('a save by range corrects the old derived /Measure on UserUnit sheets not read to what a read sheet\'s save writes; nothing else (lengths with a leader, as the Length tool draws them)', async () => {
  const blank = await blankSet();
  const made = models();
  const current = await saveWhole(blank, made);
  const now = await measures(current);
  const v53 = await asV53(current, made);
  const before = await measures(v53);
  // The v.53 file: other readers get the value over u (lengths) or u^2 (areas).
  for (const s of CORRECTED) {
    const u = before.get(s).page === 2 ? 2 : 0.5;
    const ratio = readerValue(before.get(s), kindOf(s)) / before.get(s).value;
    assert.ok(Math.abs(ratio - (kindOf(s) === 'area' ? 1 / (u * u) : 1 / u)) < 1e-6, `${s}: v.53 gave ${ratio}`);
  }

  // Sheet 1 read (a box added there), sheets 2 and 3 never read.
  const box = createAnnotation({ ...basis, page: 1, type: 'box', x: 400, y: 400, width: 60, height: 30, color: '#16a34a', strokeColor: '#16a34a', subject: 'New box' });
  const saved = await saveByRange(v53, [box], [1]);
  assert.deepEqual(saved.bytes.subarray(0, v53.length), v53, 'only appended');
  assert.ok(saved.infos.some((t) => /5 derived scale\(s\) on UserUnit sheets not read corrected \(6 looked at on 2 sheet\(s\)/u.test(t)), saved.infos.join('\n'));
  const after = await measures(saved.bytes);
  for (const s of CORRECTED) {
    const a = after.get(s);
    assert.equal(a.c, now.get(s).c, `${s}: /X /C as a read sheet's save writes it, to the bit`);
    assert.equal(a.r, now.get(s).r, `${s}: /R as a read sheet's save writes it`);
    // (/C is rounded to 1e-9 by the writer, read sheets alike.)
    assert.ok(Math.abs(readerValue(a, kindOf(s)) / a.value - 1) < 1e-6, `${s}: another reader now gets the value (${readerValue(a, kindOf(s))} for ${a.value})`);
    assert.deepEqual(a.l ?? a.v, before.get(s).l ?? before.get(s).v, `${s}: geometry unchanged`);
    assert.equal(a.value, before.get(s).value, `${s}: value unchanged`);
  }
  for (const s of ['Moved by another program', 'Another program\'s scale']) {
    assert.deepEqual(after.get(s), before.get(s), `${s}: left as the file has it`);
  }
  assert.equal(after.get('Another program\'s scale').marked, false);
  if (QPDF) assert.equal(H.qpdfCheck(saved.bytes).status, 0);

  // The same sheets read and saved by range: the same factors.
  const read = await saveByRange(v53, [...made, box], [1, 2, 3]);
  const readMeasures = await measures(read.bytes);
  for (const s of CORRECTED) assert.equal(readMeasures.get(s).c, after.get(s).c, `${s}: read and not read alike`);
});

test('the correction looks only at UserUnit sheets not read, and changes nothing on a set without them (lengths with a leader)', async () => {
  const made = models();
  const v53 = await asV53(await saveWhole(await blankSet(), made), made);
  const allRead = await PDFDocument.load(v53, { updateMetadata: false });
  assert.deepEqual({ ...correctDerivedMeasures(allRead, { isRead: () => true }), ms: 0 }, { sheets: 0, markups: 0, corrected: 0, left: {}, ms: 0 });

  const madeFlat = models();
  const flat = await asV53(await saveWhole(await blankSet({ userUnits: false }), madeFlat), madeFlat);
  const doc = await PDFDocument.load(flat, { updateMetadata: false });
  const snap = snapshotObjects(doc);
  const r = correctDerivedMeasures(doc, { isRead: () => false });
  assert.equal(r.sheets, 0);
  assert.equal(r.corrected, 0);
  const again = snapshotObjects(doc);
  for (const [n, s] of snap.objects) assert.equal(again.objects.get(n).hash, s.hash, `object ${n} unchanged`);

  // The not-read pass on the UserUnit set says why it left what it left.
  const uu = await PDFDocument.load(v53, { updateMetadata: false });
  const counted = correctDerivedMeasures(uu, { isRead: (n) => n === 1 });
  assert.equal(counted.corrected, 5);
  assert.deepEqual(counted.left, { geometry: 1 }, 'the moved distance (the unmarked /Measure is not looked at)');
  assert.equal(correctDerivedMeasures(uu, { isRead: (n) => n === 1 }).corrected, 0, 'a second pass finds them right');
});
