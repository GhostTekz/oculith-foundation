// An imported count symbol travels with the drawing: the count saves the
// symbol's definition (/OPS_SymbolDefV1) next to its vector appearance, a
// reader that never imported it registers it on load, and a second save
// keeps both. Also the electrical starter set: a starter count round-trips.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { registerCountSymbol, getCountSymbol } = await import('../symbols/count-symbols.js');
const { makeSymbolDef, svgPaths, drawSymbolDef } = await import('../symbols/symbol-import.js');
const { registerStarterSymbols } = await import('../symbols/electrical-starter.js');

async function save(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  state.documents = [{ id: `sym-${Math.random()}`, filePath: 'C:/s/in.pdf', pdfDoc: {}, currentPage: 1, annotations,
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/s/out.pdf', { zonderHandtekeningVraag: true }), true);
  return new Uint8Array(saved);
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const out = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (m) out.push(m);
    }
    return out;
  } finally {
    await task.destroy();
  }
}

const defKeys = async (bytes) => {
  const lib = await PDFDocument.load(bytes);
  return lib.getPage(0).node.lookup(PDFName.of('Annots')).asArray().map((r) => lib.context.lookup(r))
    .filter((d) => d.get(PDFName.of('OPS_SymbolDefV1'))).length;
};

test('an imported symbol is saved with the count and comes back on another device', async () => {
  const def = makeSymbolDef('Box', svgPaths('<svg viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="none" stroke="black"/><circle cx="5" cy="5" r="2"/></svg>'), { id: 'user.box-rt1' });
  registerCountSymbol({ id: def.id, label: def.name, labelEn: def.name, def, draw: drawSymbolDef(def) });
  const doc = await PDFDocument.create();
  doc.addPage([600, 400]).setRotation(degrees(90));
  const count = createAnnotation({ type: 'count', page: 1, x: 120, y: 90, categoryId: 'box', number: 1, markerStyle: 'symbol', symbolId: def.id, symbolSize: 24, color: '#2563eb', showNumber: false });
  const first = await save(await doc.save(), [count]);
  assert.equal(await defKeys(first), 1, 'the definition is in the PDF');
  const back = (await reopen(first)).find((m) => m.type === 'count');
  assert.equal(back.symbolId, def.id);
  assert.ok(Math.abs(back.x - 120) < 0.05 && Math.abs(back.y - 90) < 0.05);
  const second = await save(first, [back]);
  assert.equal(await defKeys(second), 1, 'kept on the second save');
});

test('a definition read from a PDF registers a symbol this device did not have', async () => {
  const { registerSymbolFromPdf } = await import('../symbols/symbol-in-pdf.js');
  const def = makeSymbolDef('Star', svgPaths('<svg><path d="M5 0 L6 4 L10 4 L7 6 L8 10 L5 7 L2 10 L3 6 L0 4 L4 4 Z"/></svg>'), { id: 'user.star-new1' });
  assert.equal(getCountSymbol(def.id), null);
  assert.equal(registerSymbolFromPdf(JSON.stringify(def)), true);
  assert.ok(getCountSymbol(def.id));
  assert.equal(registerSymbolFromPdf('{"v":1,"id":"count.circle"}'), false, 'an invalid definition is refused');
});

test('a starter set count saves without a definition and reopens with its symbol', async () => {
  registerStarterSymbols();
  const doc = await PDFDocument.create();
  doc.addPage([600, 400]).setCropBox(20, 20, 500, 300);
  const count = createAnnotation({ type: 'count', page: 1, x: 100, y: 100, categoryId: 'duplex', number: 3, markerStyle: 'symbol', symbolId: 'elec.rec.gfci', symbolSize: 22, color: '#2563eb' });
  const first = await save(await doc.save(), [count]);
  assert.equal(await defKeys(first), 0);
  const back = (await reopen(first)).find((m) => m.type === 'count');
  assert.equal(back.symbolId, 'elec.rec.gfci');
  assert.equal(back.number, 3);
});
