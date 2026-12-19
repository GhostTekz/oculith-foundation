// A text box whose text runs past its bottom edge keeps all its text through
// save and reopen. The appearance clips the text to the box, but writes every
// line: the loader takes /Contents when the appearance shows the same text
// (loader/tekstvak-tekst.js), so an appearance cut to the lines that fit made
// the reopened box lose the rest of its text. With all of it, the box grows
// on reopening to show it, as it does for text from other programs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { degrees, PDFDocument } from 'pdf-lib';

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

// Four lines in a box with room for about two.
const TEXT = '(4) - ground bar to 250 mcm - 2 hole compression\n(36) - 250 to 4/0 - H-tap with clear cover\n(324) - 4/0 to #6 - H-tap with clear cover\n(12) - #6 to rack - 2 hole lug';

async function save(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  state.documents = [{
    id: 'textbox-overflow', filePath: 'C:/markups/input.pdf', pdfDoc: {}, currentPage: 1,
    annotations: annotations.map((a) => JSON.parse(JSON.stringify(a))),
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
  }];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/markups/output.pdf', { zonderHandtekeningVraag: true }), true);
  return saved;
}

async function reopen(bytes) {
  const pdfLibDoc = await PDFDocument.load(bytes.slice());
  const colors = await extractAnnotationColors(1, pdfLibDoc);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const reader = await task.promise;
  const annotations = [];
  try {
    const page = await reader.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    for (const annot of await page.getAnnotations()) {
      const model = await convertPdfAnnotation(annot, 1, viewport, new Map(), colors);
      if (model) annotations.push(model);
    }
  } finally {
    await task.destroy();
  }
  return annotations;
}

const lines = (s) => String(s).split(/\r\n?|\n/).filter(Boolean);

for (const [name, rotation, own] of [
  ['a text box', 0, { rotation: 0 }],
  ['a text box turned with the page', 90, { rotation: 0 }],
  ['a text box turned on its own', 0, { rotation: 90 }],
]) {
  test(`${name} keeps the text that runs past its bottom edge, through two saves`, async () => {
    const source = await PDFDocument.create();
    const page = source.addPage([792, 612]);
    if (rotation) page.setRotation(degrees(rotation));
    const box = createAnnotation({ type: 'textbox', page: 1, x: 120, y: 120, width: 220, height: 34, ...own,
      text: TEXT, fontSize: 10, color: '#000000', textColor: '#000000', lineWidth: 1 });
    let bytes = await save(await source.save(), [box]);
    let height = 0;
    for (let round = 1; round <= 2; round++) {
      const back = await reopen(bytes);
      assert.equal(back.length, 1);
      assert.deepEqual(lines(back[0].text), lines(TEXT), `round ${round}: every line`);
      // The loader grows a box to show all of its text (annotation-converter.js): once, then it stays.
      assert.ok(Math.abs(back[0].width - 220) < 0.01, `round ${round}: the box keeps its width`);
      if (round === 1) height = back[0].height;
      assert.ok(height > 34 + 10, `round ${round}: the box grown to the text (${back[0].height})`);
      assert.ok(Math.abs(back[0].height - height) < 0.01, `round ${round}: the same height as after the first save`);
      bytes = await save(bytes, back);
    }
  });
}
