// A markup another program wrote keeps its PDF object on save while the user
// does not change it (saver/untouched-markups.js), through real PDF bytes with
// the real loader and saver. An edited one is written from the model, the
// editor's own markups are written as before.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFRef, PDFRawStream } from 'pdf-lib';

register('../../core/app-test-hooks.mjs', import.meta.url);
register('../saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { state } = await import('../../core/state.js');
const { savePDF } = await import('../saver.js');
const { extractAnnotationColors } = await import('../loader/color-extraction.js');
const { convertAndPushAnnotations } = await import('../loader/convert-page.js');
const { leesAnnotatieLagen, pasGelezenLagenToe } = await import('./annotatie-lagen.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { assignLayer, addLayer } = await import('../../annotations/annotatie-lagen.js');

const N = (s) => PDFName.of(s);

async function open(bytes, id) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = { id, filePath: `C:/um/${id}.pdf`, currentPage: 1, annotations: [], pdfDoc: { numPages: pdf.numPages },
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] };
  try {
    const lib = await PDFDocument.load(bytes.slice());
    pasGelezenLagenToe(doc, leesAnnotatieLagen(lib));
    const page = await pdf.getPage(1);
    const colors = await extractAnnotationColors(1, lib);
    await convertAndPushAnnotations(await page.getAnnotations(), 1, page.getViewport({ scale: 1 }), new Map(), colors, doc);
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
  assert.equal(await savePDF('C:/um/out.pdf', { zonderHandtekeningVraag: true }, state.documents[0]), true);
  return saved;
}

// Canonical text of an object, references followed (not /P, /Parent, /Popup,
// /IRT: those are compared as references), streams by their raw bytes.
function ser(ctx, o, d = 0) {
  if (d > 12) return '…';
  if (o instanceof PDFRef) return ser(ctx, ctx.lookup(o), d + 1);
  if (o instanceof PDFRawStream) return `stream(${createHash('sha1').update(o.contents).digest('hex')} ${ser(ctx, o.dict, d + 1)})`;
  if (o instanceof PDFDict) {
    return `<<${o.keys().map(String).sort().map((k) => {
      const v = o.get(N(k.slice(1)));
      return `${k} ${['/P', '/Parent', '/Popup', '/IRT', '/Length'].includes(k) ? String(v) : ser(ctx, v, d + 1)}`;
    }).join(' ')}>>`;
  }
  if (o instanceof PDFArray) return `[${o.asArray().map((x) => ser(ctx, x, d + 1)).join(' ')}]`;
  return String(o);
}

/** Every annotation of page 1 by /NM (or its reference): reference, canonical text, dictionary. */
async function perNaam(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = lib.context;
  const out = new Map();
  for (const ref of lib.getPages()[0].node.lookup(N('Annots')).asArray()) {
    const d = ctx.lookup(ref);
    const nm = d.lookup(N('NM'))?.decodeText?.() || `ref ${ref}`;
    out.set(nm, { ref: String(ref), ser: ser(ctx, d), d, ctx });
  }
  return out;
}

const basis = { page: 1, author: 'Tester', color: '#ff0000', strokeColor: '#ff0000', lineWidth: 2, opacity: 1 };

/**
 * One page: an editor markup (saved by the editor first), then markups of
 * another program: a Square with its own /AP, /Border, a private key and a
 * popup; a FreeText with a green /AP; a takeoff Line with /Measure; a note
 * with a reply and a review state; a Square without /NM.
 */
async function fixture() {
  const leeg = await PDFDocument.create();
  leeg.addPage([1224, 792]);
  const blanco = await leeg.save();
  const doc = await open(blanco, 'eigen');
  doc.annotations.push(createAnnotation({ ...basis, type: 'box', x: 50, y: 50, width: 80, height: 40 }));
  const eigen = await save(blanco, doc);

  const lib = await PDFDocument.load(eigen, { updateMetadata: false });
  const ctx = lib.context;
  const page = lib.getPages()[0];
  const stream = (text, bbox) => ctx.register(ctx.flateStream(Buffer.from(text, 'latin1'), { Type: 'XObject', Subtype: 'Form', BBox: bbox }));
  const sq = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [800, 500, 900, 560], C: [0, 0, 1], F: 4, Border: [0, 0, 2],
    NM: PDFString.of('VENDOR-SQ-0001'), T: PDFString.of('Vendor'), Contents: PDFString.of('Vendor review box'),
    M: PDFString.of('D:20260101120000Z'), AP: { N: stream('q 0 0 1 RG 2 w 1 1 98 58 re S 1 1 m 99 59 l S Q', [0, 0, 100, 60]) },
    XYZ_Vendor: { Job: PDFString.of('DC-7'), Rev: 3 }, P: page.ref,
  }));
  const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [900, 560, 1100, 660], Parent: sq, Open: false }));
  ctx.lookup(sq).set(N('Popup'), popup);
  const ft = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [500, 400, 700, 440], F: 4, DA: PDFString.of('0 g /Helv 12 Tf'),
    NM: PDFString.of('VENDOR-FT-0003'), T: PDFString.of('Vendor'), Contents: PDFString.of('RFI 443: verify tray height'),
    M: PDFString.of('D:20260101120000Z'), AP: { N: stream('q 0 0.5 0 rg 0 0 200 40 re f Q', [0, 0, 200, 40]) },
    XYZ_Vendor: { Rfi: 443 },
  }));
  const line = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Line', Rect: [299, 298, 445, 302], L: [300, 300, 444, 300], C: [1, 0, 0], F: 4,
    NM: PDFString.of('persist-AB-0001'), T: PDFString.of('Estimator'), Contents: PDFString.of('8.0000 ft'),
    IT: N('LineDimension'), M: PDFString.of('D:20260101120000Z'), AP: { N: stream('q 1 0 0 RG 1 w 1 2 m 145 2 l S Q', [0, 0, 146, 4]) },
    Measure: { Type: 'Measure', Subtype: 'RL', R: PDFString.of('1 in = 4 ft'),
      X: [{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1 / 18, D: 10000 }],
      D: [{ Type: 'NumberFormat', U: PDFString.of('ft'), C: 1, D: 10000 }] },
  }));
  const note = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [100, 700, 124, 724], Name: 'Comment', F: 4, C: [1, 1, 0],
    NM: PDFString.of('VENDOR-NOTE-01'), T: PDFString.of('Vendor'), Contents: PDFString.of('Check sleeve'),
    M: PDFString.of('D:20260101120000Z'),
  }));
  const reply = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [100, 700, 124, 724], Name: 'Comment', F: 4 | 2, IRT: note,
    NM: PDFString.of('VENDOR-REPLY-01'), T: PDFString.of('Engineer'), Contents: PDFString.of('Sleeve is 4 in'),
    M: PDFString.of('D:20260102120000Z'),
  }));
  const status = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [100, 700, 124, 724], Name: 'Comment', F: 4 | 2, IRT: note,
    NM: PDFString.of('VENDOR-STATE-01'), T: PDFString.of('Engineer'), State: PDFString.of('Accepted'),
    StateModel: PDFString.of('Review'), M: PDFString.of('D:20260103120000Z'),
  }));
  const zonderNaam = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [200, 200, 260, 240], C: [0, 0.5, 0], F: 4,
    T: PDFString.of('Vendor'), M: PDFString.of('D:20260101120000Z'),
    AP: { N: stream('q 0 0.5 0 RG 1 w 1 1 58 38 re S Q', [0, 0, 60, 40]) },
  }));
  const annots = page.node.lookup(N('Annots'));
  for (const r of [sq, popup, ft, line, note, reply, status, zonderNaam]) annots.push(r);
  return lib.save();
}

const VREEMD = ['VENDOR-SQ-0001', 'VENDOR-FT-0003', 'persist-AB-0001', 'VENDOR-NOTE-01', 'VENDOR-REPLY-01', 'VENDOR-STATE-01'];

function eigenNaam(map) {
  return [...map.keys()].find((k) => !VREEMD.includes(k) && map.get(k).d.get(N('OPS_ExactV1')) && map.get(k).d.get(N('Subtype')).toString() === '/Square'
    && map.get(k).d.get(N('OPS_MarkupIdV1')) && !map.get(k).d.get(N('C'))?.toString().includes('0.5'));
}

test('untouched markups of another program keep their object; the editor\'s own and an id-less one are written as before', async () => {
  const bron = await fixture();
  const voor = await perNaam(bron);
  const doc = await open(bron, 'onaangeroerd');
  for (const nm of ['VENDOR-SQ-0001', 'VENDOR-FT-0003', 'persist-AB-0001', 'VENDOR-NOTE-01']) {
    assert.ok(doc.annotations.some((a) => a.id === nm), `${nm} loaded`);
  }
  doc.annotations.push(createAnnotation({ ...basis, type: 'box', x: 600, y: 600, width: 50, height: 30 }));
  const uit = await save(bron, doc);
  const na = await perNaam(uit);
  for (const nm of VREEMD) {
    assert.equal(na.get(nm)?.ref, voor.get(nm).ref, `${nm}: same object`);
    assert.equal(na.get(nm).ser, voor.get(nm).ser, `${nm}: same dictionary and appearance`);
  }
  const popup = [...voor.entries()].find(([, v]) => v.d.get(N('Subtype')).toString() === '/Popup');
  assert.equal(na.get(popup[0])?.ser, popup[1].ser, 'the popup stays with its markup');
  // The editor's own box is written again (today's behaviour, its keys up to date).
  const eigen = eigenNaam(voor);
  assert.ok(eigen, 'the editor box');
  const eigenNa = [...na.values()].find((v) => v.d.lookup(N('OPS_MarkupIdV1'))?.decodeText?.() === voor.get(eigen).d.lookup(N('OPS_MarkupIdV1')).decodeText());
  assert.ok(eigenNa, 'the editor box is still there');
  assert.notEqual(eigenNa.ref, voor.get(eigen).ref, 'the editor box is written from the model');
  // No /NM: its id was made on load and is written, so the markup is written.
  const zonder = [...na.values()].filter((v) => v.d.get(N('Subtype')).toString() === '/Square' && String(v.d.get(N('C'))).includes('0.5'));
  assert.equal(zonder.length, 1);
  assert.ok(zonder[0].d.get(N('OPS_MarkupIdV1')), 'its id is written');
  assert.equal(na.size, voor.size + 1, 'one markup added, none lost');

  // Opened again and saved again: still the same objects.
  const doc2 = await open(uit, 'opnieuw');
  doc2.annotations.push(createAnnotation({ ...basis, type: 'box', x: 650, y: 650, width: 50, height: 30 }));
  const uit2 = await save(uit, doc2);
  const na2 = await perNaam(uit2);
  for (const nm of VREEMD) assert.equal(na2.get(nm)?.ser, voor.get(nm).ser, `${nm}: kept on the second save`);
});

test('an edited markup of another program is written from the model; the others stay', async () => {
  const bron = await fixture();
  const voor = await perNaam(bron);
  const gevallen = [
    ['VENDOR-SQ-0001', 'colour', (m) => { m.color = '#00ff00'; m.strokeColor = '#00ff00'; },
      (d) => assert.equal(String(d.get(N('C'))), '[ 0 1 0 ]')],
    ['VENDOR-SQ-0001', 'deleted', null, null],
    ['VENDOR-FT-0003', 'text', (m) => { m.text = 'RFI 443: verified'; },
      (d) => assert.equal(d.lookup(N('Contents')).decodeText(), 'RFI 443: verified')],
    ['VENDOR-FT-0003', 'moved', (m) => { m.x += 40; },
      (d, v) => assert.ok(Math.abs(d.lookup(N('Rect')).lookup(0).asNumber() - (v.d.lookup(N('Rect')).lookup(0).asNumber() + 40)) < 1e-6)],
    ['persist-AB-0001', 'hidden', (m) => { m.hidden = true; },
      (d) => assert.equal(d.lookup(N('F')).asNumber() & 2, 2)],
    ['VENDOR-NOTE-01', 'reply added', (m) => { m.replies = [...(m.replies || []), { id: 'r2', author: 'Me', text: 'Done', createdAt: '2026-12-10T00:00:00Z' }]; },
      null],
  ];
  for (const [nm, wat, wijzig, controle] of gevallen) {
    const doc = await open(bron, `bewerkt-${nm}-${wat}`);
    const i = doc.annotations.findIndex((a) => a.id === nm);
    assert.ok(i >= 0, nm);
    if (wijzig) wijzig(doc.annotations[i]);
    else doc.annotations.splice(i, 1);
    const na = await perNaam(await save(bron, doc));
    if (!wijzig) assert.equal(na.has(nm), false, `${nm} ${wat}: gone`);
    else {
      assert.ok(na.get(nm), `${nm} ${wat}: still there`);
      assert.notEqual(na.get(nm).ser, voor.get(nm).ser, `${nm} ${wat}: written from the model`);
      assert.ok(na.get(nm).d.get(N('OPS_MarkupIdV1')), `${nm} ${wat}: written by the editor`);
      controle?.(na.get(nm).d, voor.get(nm));
    }
    for (const ander of ['VENDOR-SQ-0001', 'VENDOR-FT-0003', 'persist-AB-0001'].filter((x) => x !== nm)) {
      assert.equal(na.get(ander)?.ser, voor.get(ander).ser, `${nm} ${wat}: ${ander} kept`);
    }
  }
});

test('layers made in the editor: a markup of another program on a new layer gets its /OC, one on the default layer the default group', async () => {
  const bron = await fixture();
  const voor = await perNaam(bron);
  const doc = await open(bron, 'laag');
  const { layer } = addLayer(doc, { name: 'Field changes' });
  assignLayer([doc.annotations.find((a) => a.id === 'VENDOR-SQ-0001')], layer.id);
  const uit = await save(bron, doc);
  const na = await perNaam(uit);
  const oc = na.get('VENDOR-SQ-0001').d.get(N('OC'));
  assert.ok(oc instanceof PDFRef, 'the square has the new layer\'s /OC');
  const lib = await PDFDocument.load(uit);
  assert.equal(lib.context.lookup(oc).lookup(N('Name')).decodeText(), 'Field changes');
  // The others stayed on the default layer, which the save now writes as a
  // group of its own: written with its /OC, so the layer switches them in
  // another reader too (a layer change of the document, not kept as read).
  const standaard = na.get('VENDOR-FT-0003').d.get(N('OC'));
  assert.ok(standaard instanceof PDFRef && standaard.toString() !== oc.toString(), 'the default layer group');
  for (const nm of ['VENDOR-FT-0003', 'persist-AB-0001']) {
    const v = na.get(nm);
    assert.equal(String(v.d.get(N('OC'))), String(standaard), `${nm}: on the default layer`);
    assert.ok(v.d.get(N('OPS_MarkupIdV1')), `${nm}: written`);
  }
});

// ── crash recovery and undo ────────────────────────────────────────────────

const { recoverySnapshot, parseRecovery, applyRecoveredMarkups } = await import('../../core/crash-recovery.js');
const undo = await import('../../core/undo-manager.js');

/** The square's own /AP stream bytes (the appearance another reader draws). */
function apBytes(entry) {
  const ap = entry.d.lookup(N('AP'))?.lookup(N('N'));
  return ap instanceof PDFRawStream ? Buffer.from(ap.contents).toString('hex') : null;
}

test('crash recovery: an untouched markup restored from the recovery file is still kept; an edited one is written with its edit', async () => {
  const bron = await fixture();
  const voor = await perNaam(bron);
  for (const bewerkt of [false, true]) {
    // Session 1: a box added (and the square recoloured), then the page ends unsaved.
    const sessie = await open(bron, `herstel-${bewerkt}`);
    sessie.modified = true;
    sessie.fileName = 'plan.pdf';
    sessie.annotations.push(createAnnotation({ ...basis, type: 'box', x: 600, y: 600, width: 50, height: 30 }));
    if (bewerkt) Object.assign(sessie.annotations.find((a) => a.id === 'VENDOR-SQ-0001'), { color: '#00ff00', strokeColor: '#00ff00' });
    const tekst = JSON.stringify(recoverySnapshot([sessie]));
    // The drawing opened again, its page read, the recovered markups put back.
    const entry = parseRecovery(tekst).documents[0];
    const doc = await open(bron, `herstel-${bewerkt}-2`);
    const r = await applyRecoveredMarkups(doc, entry, { ensurePage: async () => {} });
    assert.equal(r.restored, voor.size - 2, 'every read markup restored (replies and status ride on the note)');
    const na = await perNaam(await save(bron, doc));
    assert.equal(na.size, voor.size + 1, 'the recovered box is saved, nothing lost');
    for (const nm of VREEMD.filter((x) => x !== 'VENDOR-SQ-0001')) {
      assert.equal(na.get(nm)?.ser, voor.get(nm).ser, `${nm}: kept after recovery`);
    }
    const sq = na.get('VENDOR-SQ-0001');
    if (!bewerkt) {
      assert.equal(sq.ref, voor.get('VENDOR-SQ-0001').ref, 'untouched square: the same object after recovery');
      assert.equal(sq.ser, voor.get('VENDOR-SQ-0001').ser);
    } else {
      assert.equal(String(sq.d.get(N('C'))), '[ 0 1 0 ]', 'the recovered edit is written');
      assert.ok(apBytes(sq), 'with an appearance stream');
      assert.notEqual(apBytes(sq), apBytes(voor.get('VENDOR-SQ-0001')), 'drawn in the new colour');
    }
  }
});

test('undo back to the original: the markup keeps its object, same value and appearance; after a save in between it is written', async () => {
  const bron = await fixture();
  const voor = await perNaam(bron);
  const doc = await open(bron, 'ongedaan');
  Object.assign(doc, { modified: false, savedUndoStackLength: 0, undoStack: [], redoStack: [], selectedAnnotations: [] });
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  const sq = () => doc.annotations.find((a) => a.id === 'VENDOR-SQ-0001');
  const oud = JSON.parse(JSON.stringify(sq()));
  Object.assign(sq(), { color: '#00ff00', strokeColor: '#00ff00', x: sq().x + 30 });
  undo.recordModify(sq().id, oud, JSON.parse(JSON.stringify(sq())));
  await undo.undo();
  assert.equal(sq().color, oud.color);
  let na = await perNaam(await save(bron, doc));
  assert.equal(na.get('VENDOR-SQ-0001').ref, voor.get('VENDOR-SQ-0001').ref, 'undone: the original object');
  assert.equal(na.get('VENDOR-SQ-0001').ser, voor.get('VENDOR-SQ-0001').ser, 'same /Rect, /C and appearance bytes');

  // Edit, save (the object is replaced), undo: the file no longer holds the
  // original, so the undone markup is written from the model, with the
  // original's values.
  const doc2 = await open(bron, 'ongedaan-2');
  Object.assign(doc2, { modified: false, savedUndoStackLength: 0, undoStack: [], redoStack: [], selectedAnnotations: [] });
  state.documents = [doc2];
  state.activeDocumentIndex = 0;
  const sq2 = () => doc2.annotations.find((a) => a.id === 'VENDOR-SQ-0001');
  const oud2 = JSON.parse(JSON.stringify(sq2()));
  Object.assign(sq2(), { color: '#00ff00', strokeColor: '#00ff00' });
  undo.recordModify(sq2().id, oud2, JSON.parse(JSON.stringify(sq2())));
  const eerste = await save(bron, doc2);
  await undo.undo();
  na = await perNaam(await save(eerste, doc2));
  const d = na.get('VENDOR-SQ-0001').d;
  assert.notEqual(na.get('VENDOR-SQ-0001').ref, voor.get('VENDOR-SQ-0001').ref, 'written, not a stale object');
  assert.equal(String(d.get(N('C'))), '[ 0 0 1 ]', 'the original colour');
  assert.equal(String(d.lookup(N('Rect'))), '[ 800 500 900 560 ]', 'the original place');
});
