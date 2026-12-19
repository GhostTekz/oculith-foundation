// The outline colour of a single polygon or cloud, picked in the Properties
// pane, through a real save and page read: the colour is in the saved PDF and
// the pane offers and shows it again for the reopened markup. (That the pane
// offers the field at all: properties-outline-colour.test.mjs.)
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../../core/app-test-hooks.mjs', import.meta.url);
register('../../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };

const { state } = await import('../../core/state.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { savePDF } = await import('../../pdf/saver.js');
const { extractAnnotationColors } = await import('../../pdf/loader/color-extraction.js');
const { convertAndPushAnnotations } = await import('../../pdf/loader/convert-page.js');
const H = await import('../../pdf/range-save.testhulp.mjs');
const props = await import('./propertiesStore.js');

console.log = () => {};

function open(annotations) {
  state.documents = [{
    id: `outline-${Math.random().toString(36).slice(2, 8)}`, filePath: 'C:/outline/in.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations,
    selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, pageScales: {}, measureScale: null,
    _annotationPagesReady: new Set([1]),
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

function select(doc, a) {
  doc.selectedAnnotations = [a];
  doc.selectedAnnotation = a;
  props.storeShowProperties(a);
}

async function saveAndReopen(annotations) {
  const bytes = await H.drawingSet({ pages: 1, contentBytes: 2_000, imageBytes: 500 });
  let saved;
  globalThis.__saverTest = { impl: { getCachedPdfBytes: () => bytes, writeBinaryFileAtomic: (_p, data) => { saved = new Uint8Array(data); return true; } } };
  open(annotations);
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = { id: 'reopen', filePath: 'C:/outline/in.pdf', currentPage: 1, annotations: [], selectedAnnotations: [],
    pdfDoc: { numPages: 1 }, pageRotations: {}, textEdits: [] };
  try {
    const page = await pdf.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(saved.slice()));
    await convertAndPushAnnotations(await page.getAnnotations(), 1, page.getViewport({ scale: 1 }), new Map(), colors, doc, {});
  } finally {
    await task.destroy();
  }
  return doc.annotations;
}

const shapes = {
  polygon: { type: 'polygon', points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 180 }] },
  cloud: { type: 'cloud', points: [{ x: 300, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 180 }, { x: 300, y: 180 }] },
};

for (const [name, spec] of Object.entries(shapes)) {
  test(`a single ${name}: the outline colour picked in the pane is saved, read back and shown again`, async () => {
    const mark = createAnnotation({ page: 1, color: '#ff0000', strokeColor: '#ff0000', lineWidth: 2, subject: `one-${name}`, ...spec });
    const doc = open([mark]);
    select(doc, mark);
    assert.equal(props.sectionVis.strokeColorGroup, true, 'the pane offers the outline colour');
    props.updateAnnotProp('strokeColor', '#1f6feb');
    assert.equal(mark.strokeColor, '#1f6feb');

    const back = await saveAndReopen(doc.annotations.map((a) => JSON.parse(JSON.stringify(a))));
    const again = back.find((a) => a.subject === `one-${name}`);
    assert.ok(again, `${name} read back`);
    assert.equal(String(again.strokeColor).toLowerCase(), '#1f6feb');
    const reopened = open(back);
    select(reopened, again);
    assert.equal(props.sectionVis.strokeColorGroup, true, 'offered again');
    assert.equal(String(props.annotProps.strokeColor).toLowerCase(), '#1f6feb', 'and shown');
  });
}
