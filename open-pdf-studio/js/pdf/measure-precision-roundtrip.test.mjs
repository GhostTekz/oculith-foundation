// The precision of another program's takeoff Line through the real load and
// save pipeline (number-format.js): a /Measure whose /X has a /D but that has
// no /D or /A array. Its /X /D is a denominator (/D 10000 = four decimals,
// /F /F /D 16 = sixteenths), never a number of decimals: read as decimals it
// made the saver write /D 10^10000 ("Infinity", no PDF token) or a
// 101-digit /D, and pdf-lib then lost every object after it in the object
// stream on the next open.
// Synthetic sheet: 1224 x 792, CropBox (36,24), /Rotate 90, a 1:48 /VP.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFNumber, PDFRef } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { convertAndPushAnnotations } = await import('./loader/convert-page.js');
const { refreshMeasuredValue } = await import('../annotations/transforms.js');
const { carryUnmodeledAnnotationKeys } = await import('./saver/unmodeled-annotation-keys.js');
const { decimalsOfFormat, decimalDenominator } = await import('./number-format.js');

const N = (s) => PDFName.of(s);
const FT = 1 / 18; // 1:48, 18 pt = 1 ft

// [NM, /L, /X NumberFormat, /Contents as the other program shows it, decimals]
const LINES = [
  ['L-D1', [500, 300, 645.3, 300], { U: 'ft', C: FT, F: 'D', D: 1 }, '8 ft', 0],
  ['L-D10', [500, 350, 645.3, 350], { U: 'ft', C: FT, F: 'D', D: 10 }, '8.1 ft', 1],
  ['L-D100', [500, 400, 645.3, 400], { U: 'ft', C: FT, F: 'D', D: 100 }, '8.07 ft', 2],
  ['L-D10000', [300, 300, 444, 300], { U: 'ft', C: FT, F: 'D', D: 10000, RT: ',', RD: '.', SS: ' ', FD: true }, '8.0000 ft', 4],
  ['L-NOD', [500, 450, 645.3, 450], { U: 'ft', C: FT }, '8.07 ft', undefined],
  ['L-F16', [300, 400, 400.3, 400], { U: 'in', C: 12 / 18, F: 'F', D: 16, PS: ' ' }, '66 7/8 in', 2],
];

function numberFormat(ctx, x) {
  const nf = { Type: 'NumberFormat', U: PDFString.of(x.U), C: x.C };
  if (x.F) nf.F = N(x.F);
  for (const k of ['RT', 'RD', 'SS', 'PS']) if (x[k] !== undefined) nf[k] = PDFString.of(x[k]);
  if (x.FD !== undefined) nf.FD = x.FD;
  const dict = ctx.obj(nf);
  if (x.D !== undefined) dict.set(N('D'), PDFNumber.of(x.D));
  return dict;
}

/** The sheet with the foreign Lines; `damage` writes /D and /A as an older save did. */
async function sheet({ lines = LINES, damage = null, objectStreams = false } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const p = doc.addPage([1224, 792]);
  p.node.set(N('CropBox'), ctx.obj([36, 24, 1188, 768]));
  p.node.set(N('Rotate'), PDFNumber.of(90));
  p.node.set(N('VP'), ctx.obj([{ Type: 'Viewport', BBox: [36, 24, 1188, 768], Name: PDFString.of('Plan'),
    Measure: { Type: 'Measure', Subtype: 'RL', R: PDFString.of('1/4 in = 1 ft'),
      X: [{ Type: 'NumberFormat', U: PDFString.of('ft'), C: FT, D: 100 }],
      D: [{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1, D: 100 }],
      A: [{ Type: 'NumberFormat', U: PDFString.of('sq ft'), C: 1, D: 100 }] } }]));
  const refs = lines.map(([nm, L, x, txt]) => {
    const measure = ctx.obj({ Type: 'Measure', Subtype: 'RL', R: PDFString.of('1/4 in = 1 ft'), X: [numberFormat(ctx, x)] });
    if (damage) {
      // What the older save wrote: its own /X with /D 1, an OcuDraw line, /D and /A of 10^p.
      measure.set(N('X'), ctx.obj([{ C: x.C, D: 1, U: PDFString.of(x.U) }]));
      measure.set(N('D'), ctx.obj([{ Type: 'NumberFormat', U: PDFString.of(x.U), C: 1, F: N('D'), D: PDFNumber.of(damage), SS: PDFString.of('') }]));
      measure.set(N('A'), ctx.obj([{ Type: 'NumberFormat', U: PDFString.of(`sq ${x.U}`), C: 1, F: N('D'), D: PDFNumber.of(damage), SS: PDFString.of('') }]));
    }
    const annot = ctx.obj({
      Type: 'Annot', Subtype: 'Line', Rect: [L[0] - 1, L[1] - 2, L[2] + 1, L[3] + 2], L, C: [1, 0, 0], F: 4,
      NM: PDFString.of(nm), T: PDFString.of('Estimator'), Contents: PDFString.of(txt),
      IT: N('LineDimension'), M: PDFString.of('D:20260101120000Z'),
    });
    annot.set(N('Measure'), measure);
    if (damage) annot.set(N('OPS_Subtype'), PDFString.of('measureDistance'));
    return ctx.register(annot);
  });
  // Another program's markup after the Lines: it shares their object stream.
  refs.push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [800, 500, 900, 560], C: [0, 0, 1], F: 4,
    NM: PDFString.of('VENDOR-SQ-0001'), Contents: PDFString.of('Vendor review box'), XYZ_Vendor: { Job: PDFString.of('DC-7') } })));
  p.node.set(N('Annots'), ctx.obj(refs));
  return doc.save({ useObjectStreams: objectStreams });
}

async function open(bytes, id) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = { id, filePath: `C:/mp/${id}.pdf`, currentPage: 1, annotations: [], pdfDoc: { numPages: pdf.numPages },
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] };
  try {
    const lib = await PDFDocument.load(bytes.slice());
    const page = await pdf.getPage(1);
    const pdfjsAnnots = await page.getAnnotations();
    doc.pdfjsCount = pdfjsAnnots.length;
    await convertAndPushAnnotations(pdfjsAnnots, 1, page.getViewport({ scale: 1 }), new Map(), await extractAnnotationColors(1, lib), doc);
  } finally {
    await task.destroy();
  }
  return doc;
}

async function save(bytes, doc) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/mp/out.pdf', { zonderHandtekeningVraag: true }, state.documents[0]), true);
  return saved;
}

const lijnen = (doc) => new Map(doc.annotations.filter((a) => a.type === 'measureDistance').map((a) => [a.nm, a]));

// What the line shows (its label) and what a grip drag would show (the label
// recomputed at its precision), with the measured value.
function weergave(a) {
  const c = structuredClone({ ...a });
  refreshMeasuredValue(c);
  return { text: a.measureText, recomputed: c.measureText, value: c.measureValue };
}

/** Every Line's /Measure as written, read back with pdf-lib. */
async function measures(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const uit = new Map();
  const annots = doc.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((r) => ctx.lookup(r));
  for (const a of annots) {
    assert.ok(a instanceof PDFDict, 'pdf-lib reads every annotation');
    const m = a.lookup(N('Measure'));
    if (!(m instanceof PDFDict)) continue;
    const fmt = (k) => m.lookup(N(k), PDFArray).asArray().map((e) => {
      const d = ctx.lookup(e);
      return Object.fromEntries(d.entries().map(([key, v]) => [key.decodeText(), v instanceof PDFNumber ? v.asNumber()
        : v instanceof PDFName ? `/${v.decodeText()}` : v.decodeText?.() ?? v.asBoolean?.()]));
    });
    uit.set(a.lookup(N('NM')).decodeText(), { X: fmt('X'), D: fmt('D'), A: fmt('A') });
  }
  return { uit, count: annots.length };
}

// Every token in the file and its object streams: no word pdf-lib writes for
// a number that is not finite, no integer past what PDF readers hold.
function geldigeGetallen(bytes) {
  const tekst = Buffer.from(bytes).toString('latin1');
  const delen = [tekst];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(tekst))) {
    const eind = tekst.indexOf('endstream', m.index);
    try { delen.push(inflateSync(Buffer.from(bytes).subarray(m.index + m[0].length, eind)).toString('latin1')); } catch { /* not flate */ }
  }
  for (const d of delen) {
    assert.doesNotMatch(d, /(^|[\s/<>[\]()])(-?Infinity|NaN)(?=[\s/<>[\]()]|$)/, 'no Infinity or NaN token');
    for (const n of d.match(/(?<![\w.])\d{11,}(?![\w.])/g) || []) assert.ok(Number(n) <= 2147483647, `integer ${n.slice(0, 20)}…`);
  }
}

test('the decimals of a NumberFormat (ISO 32000-1, 12.9.2): /D is a denominator', () => {
  assert.equal(decimalsOfFormat({ f: 'D', d: 1 }), 0);
  assert.equal(decimalsOfFormat({ f: 'D', d: 10 }), 1);
  assert.equal(decimalsOfFormat({ d: 100 }), 2);
  assert.equal(decimalsOfFormat({ f: 'D', d: 10000 }), 4);
  assert.equal(decimalsOfFormat({ f: 'F', d: 16 }), 2); // 1/16 = 0.0625
  assert.equal(decimalsOfFormat({ f: 'F', d: 8 }), 1);
  assert.equal(decimalsOfFormat({ f: 'F', d: 64 }), 2);
  assert.equal(decimalsOfFormat({ f: 'R', d: 100 }), 0);
  for (const d of [undefined, 0, -10, 0.5, Infinity, NaN, 1e100, 2 ** 31]) assert.equal(decimalsOfFormat({ f: 'D', d }), undefined, `d ${d}`);
  for (const p of [10000, 100, 16, 7, -1, 2.5, NaN, Infinity, undefined]) assert.equal(decimalDenominator(p), 100, `p ${p}`);
  assert.equal(decimalDenominator(0), 1);
  assert.equal(decimalDenominator(6), 1e6);
});

test("another program's X-only takeoff Line: decimals read, a valid /Measure written, values and display unchanged over two saves", async () => {
  const bron = await sheet();
  const d0 = await open(bron, 'a');
  const l0 = lijnen(d0);
  assert.equal(l0.size, LINES.length);
  const voor = new Map();
  for (const [nm, , , tekst, dec] of LINES) {
    const a = l0.get(nm);
    assert.equal(a.measurePrecision, dec, `${nm} precision`);
    assert.equal(a.measureText, tekst, `${nm} shows the file's text`);
    voor.set(nm, { ...weergave(a), start: [a.startX, a.startY], end: [a.endX, a.endY], scale: a.measureScale, unit: a.measureUnit });
  }
  // Grip drag display at the file's precision.
  assert.deepEqual(LINES.map(([nm]) => voor.get(nm).recomputed),
    ['8 ft', '8.1 ft', '8.07 ft', '8.0000 ft', '8.07 ft', '66.87 in']);

  for (const a of d0.annotations) { a.color = '#0000ff'; a.strokeColor = '#0000ff'; }
  const b1 = await save(bron, d0);
  geldigeGetallen(b1);
  const { uit: m1, count } = await measures(b1);
  assert.equal(count, LINES.length + 1, 'every annotation is in the saved file');
  for (const [nm, , x, , dec] of LINES) {
    const m = m1.get(nm);
    // /X as the file had it: its /F, /D, unit, separators and labels.
    const verwacht = { Type: '/NumberFormat', U: x.U, C: x.C };
    if (x.F) verwacht.F = `/${x.F}`;
    for (const k of ['D', 'RT', 'RD', 'SS', 'PS', 'FD']) if (x[k] !== undefined) verwacht[k] = x[k];
    assert.deepEqual(m.X, [verwacht], `${nm} /X kept`);
    // /D and /A shown at the precision the line has: 10^n, or the file's fraction.
    const p = dec ?? 2;
    assert.deepEqual([m.D[0].F, m.D[0].D], x.F === 'F' ? ['/F', 16] : ['/D', 10 ** p], `${nm} /D`);
    assert.deepEqual([m.A[0].F, m.A[0].D], ['/D', 10 ** p], `${nm} /A`);
  }

  const d1 = await open(b1, 'b');
  const b2 = await save(b1, d1);
  geldigeGetallen(b2);
  const d2 = await open(b2, 'c');
  assert.equal(d2.pdfjsCount, LINES.length + 1, 'pdf.js lists every annotation');
  for (const doc of [d1, d2]) {
    const l = lijnen(doc);
    for (const [nm, , , , dec] of LINES) {
      const a = l.get(nm);
      const v = voor.get(nm);
      const w = weergave(a);
      assert.equal(a.measurePrecision, dec ?? 2, `${nm} precision after save`);
      for (const [k, na, was] of [['text', w.text, v.text], ['recomputed', w.recomputed, v.recomputed], ['value', w.value, v.value],
        ['startX', a.startX, v.start[0]], ['startY', a.startY, v.start[1]], ['endX', a.endX, v.end[0]], ['endY', a.endY, v.end[1]],
        ['scale', a.measureScale, v.scale], ['unit', a.measureUnit, v.unit]]) {
        assert.ok(Object.is(na, was), `${nm} ${k}: ${was} -> ${na}`);
      }
    }
  }
  const { uit: m2 } = await measures(b2);
  assert.deepEqual([...m2], [...m1], 'the second save writes the same /Measure');
});

test('no model precision writes a /D that is not a valid PDF integer', async () => {
  const bron = await sheet({ lines: LINES.slice(0, 1) });
  for (const p of [10000, 100, 16, 7, -1, 2.5, NaN, Infinity]) {
    const d = await open(bron, `p${p}`);
    lijnen(d).get('L-D1').measurePrecision = p;
    const b = await save(bron, d);
    geldigeGetallen(b);
    const m = (await measures(b)).uit.get('L-D1');
    assert.deepEqual([m.D[0].D, m.A[0].D], [100, 100], `precision ${p}`);
  }
});

test('a file an older save left with /D Infinity or a 101-digit /D opens whole and saves valid PDF', async () => {
  for (const damage of [Infinity, 1e100]) {
    // As that save wrote it: in an object stream, the damaged Line first.
    const bron = await sheet({ lines: [LINES[3], LINES[4]], damage, objectStreams: true });
    const d0 = await open(bron, `dmg${damage}`);
    const l0 = lijnen(d0);
    assert.deepEqual([...l0.keys()], ['L-D10000', 'L-NOD'], `${damage}: the Lines keep their /NM`);
    assert.ok(d0.annotations.some((a) => a.nm === 'VENDOR-SQ-0001'), `${damage}: the markup after them reads`);
    const voor = new Map([...l0].map(([nm, a]) => [nm, { ...weergave(a), start: [a.startX, a.startY], end: [a.endX, a.endY], scale: a.measureScale, unit: a.measureUnit }]));
    for (const v of voor.values()) assert.ok(Object.is(v.scale, FT) && v.unit === 'ft', `${damage}: scale and unit`);
    const b1 = await save(bron, d0);
    geldigeGetallen(b1);
    const d1 = await open(b1, `dmg${damage}b`);
    const b2 = await save(b1, d1);
    geldigeGetallen(b2);
    const d2 = await open(b2, `dmg${damage}c`);
    const { count } = await measures(b2);
    assert.equal(count, 3);
    for (const [nm, v] of voor) {
      const a = lijnen(d2).get(nm);
      const w = weergave(a);
      for (const [k, na, was] of [['text', w.text, v.text], ['value', w.value, v.value], ['startX', a.startX, v.start[0]],
        ['endY', a.endY, v.end[1]], ['scale', a.measureScale, v.scale]]) assert.ok(Object.is(na, was), `${damage} ${nm} ${k}: ${was} -> ${na}`);
    }
    const sq = (await PDFDocument.load(b2)).context;
    assert.match(Buffer.from(b2).toString('latin1') + [...sq.enumerateIndirectObjects()].map(([, o]) => String(o)).join(''), /XYZ_Vendor/);
  }
});

// One of the editor's own dimension lines as an older version wrote it: the
// dictionary the editor writes (its /X with the /D 1 placeholder, OPS_Subtype),
// without /OPS_Precision and without /D and /A. Optionally with /D [/D 1].
async function eigenOudeLijn({ dEen = false } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const p = doc.addPage([1224, 792]);
  p.node.set(N('CropBox'), ctx.obj([36, 24, 1188, 768]));
  p.node.set(N('Rotate'), PDFNumber.of(90));
  const measure = ctx.obj({ Subtype: 'RL', R: PDFString.of(`1 pt = ${FT} ft`), Type: 'Measure',
    X: [{ C: FT, D: 1, U: PDFString.of('ft') }] });
  if (dEen) measure.set(N('D'), ctx.obj([{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1, F: N('D'), D: 1, SS: PDFString.of('') }]));
  const lijn = ctx.obj({
    Type: 'Annot', Subtype: 'Line', BS: { S: N('S'), Type: N('Border'), W: 1 }, C: [0, 0, 1], CA: 1, CP: N('Inline'), Cap: true,
    Contents: PDFString.of('8.1 ft'), F: 4, IT: N('LineDimension'), L: [500, 300, 645.3, 300], LE: [N('Circle'), N('Circle')],
    NM: PDFString.of('OWN-0001'), OPS_Subtype: PDFString.of('measureDistance'), Rect: [480.2, 280.2, 665.1, 319.8],
    Subj: PDFString.of('Length Measurement'), T: PDFString.of('Estimator'),
  });
  lijn.set(N('Measure'), measure);
  p.node.set(N('Annots'), ctx.obj([ctx.register(lijn)]));
  return doc.save();
}

// A grip drag of the end point by 10 pt: the label it shows.
function naGreep(a) {
  const c = structuredClone({ ...a });
  c.endY += 10;
  refreshMeasuredValue(c);
  return c.measureText;
}

test("the editor's own older dimension line keeps its precision: one decimal after a grip drag, before and after a save", async () => {
  for (const dEen of [false, true]) {
    const bron = await eigenOudeLijn({ dEen });
    const d0 = await open(bron, `eigen${dEen}`);
    const a0 = lijnen(d0).get('OWN-0001');
    assert.equal(a0.measurePrecision, 1, `/D [/D 1] ${dEen}`);
    assert.equal(a0.measureText, '8.1 ft');
    assert.equal(naGreep(a0), '8.6 ft');
    const b1 = await save(bron, d0);
    geldigeGetallen(b1);
    const a1 = lijnen(await open(b1, `eigen${dEen}b`)).get('OWN-0001');
    assert.equal(a1.measurePrecision, 1);
    assert.equal(naGreep(a1), '8.6 ft');
  }
});

test("another program's /D [/D 1] is whole units; the editor's own reads it as before", async () => {
  const x = { U: 'ft', C: FT, F: 'D', D: 100 };
  const bron = await sheet({ lines: [['L-DD1', [500, 300, 645.3, 300], x, '8 ft']] });
  // Give the foreign line a /D [/D 1] next to its /X.
  const lib = await PDFDocument.load(bron);
  const annot = lib.context.lookup(lib.getPages()[0].node.lookup(N('Annots'), PDFArray).get(0));
  annot.lookup(N('Measure')).set(N('D'), lib.context.obj([{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1, F: N('D'), D: 1 }]));
  const a = lijnen(await open(await lib.save(), 'dd1')).get('L-DD1');
  assert.equal(a.measurePrecision, 0);
  assert.equal(naGreep(a), '9 ft');
});

test("a markup whose own dictionary cannot be read stops the save with words, not pdf-lib's", async () => {
  const doc = await PDFDocument.create();
  const ref = doc.context.register(doc.context.obj([1, 2]));
  const target = doc.context.obj({ Subtype: 'Square' });
  assert.throws(() => carryUnmodeledAnnotationKeys(doc.context, [ref], { id: 'm', pdfSource: { modelId: 'm', ref: ref.toString() } }, target),
    /damaged and could not be read back from the file, so the drawing was not saved/);
});
