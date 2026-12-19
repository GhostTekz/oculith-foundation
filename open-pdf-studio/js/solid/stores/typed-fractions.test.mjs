// A typed fraction is stored as typed. Font size fields parsed their text
// with parseInt, so 10.5 became 10; so did the other style fields whose
// stored property is a real number (head size, hatch angle and scale,
// rotation, the scale bar's height, a run label's size). Through the real
// properties store, the saver and the page read: 10.5 stays 10.5 and is
// shown as 10.5; whole numbers and what existing files show are unchanged.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';

register('../../core/app-test-hooks.mjs', import.meta.url);
register('../../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { installXmlParser } = await import('../../annotations/xfdf-dom.testhulp.mjs');
installXmlParser();

const { state } = await import('../../core/state.js');
const { typedNumber } = await import('../../core/typed-number.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { sanitizeFontSizeInput } = await import('../../annotations/stavenreeks.js');
const { headerFooterSpec } = await import('../../batch/ops.js');
const { exportToXFDF, importFromXFDF } = await import('../../annotations/xfdf.js');
const { savePDF } = await import('../../pdf/saver.js');
const { extractAnnotationColors } = await import('../../pdf/loader/color-extraction.js');
const { convertAndPushAnnotations } = await import('../../pdf/loader/convert-page.js');
const H = await import('../../pdf/range-save.testhulp.mjs');
const props = await import('./propertiesStore.js');

console.log = () => {};

function open(annotations) {
  state.documents = [{
    id: `typed-${Math.random().toString(36).slice(2, 8)}`, filePath: 'C:/typed/in.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations,
    selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, pageScales: {}, measureScale: null,
    _annotationPagesReady: new Set([1]),
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

function select(doc, anns) {
  doc.selectedAnnotations = anns;
  doc.selectedAnnotation = anns[0] || null;
  if (anns.length > 1) props.storeShowMultiSelection(doc.selectedAnnotations);
  else props.storeShowProperties(doc.selectedAnnotations[0]);
}

const textbox = (over = {}) => createAnnotation({ type: 'textbox', page: 1, x: 40, y: 40, width: 200, height: 60, text: 'PDU-3',
  fontSize: 12, fontFamily: 'Helvetica', textColor: '#000000', ...over });
const length = (over = {}) => createAnnotation({ type: 'measureDistance', page: 1, startX: 100, startY: 300, endX: 500, endY: 300, ...over });

test('a typed number: the fraction is kept, a comma is the decimal point, whole numbers are what parseInt gave', () => {
  assert.equal(typedNumber('10.5'), 10.5);
  assert.equal(typedNumber('10,5'), 10.5);
  assert.equal(typedNumber(10.5), 10.5);
  assert.equal(typedNumber(' 7.25 '), 7.25);
  assert.equal(typedNumber('0.35'), 0.35);
  for (const whole of ['12', 12, '8', '72', '12pt', '-45', '0', ' 14 ']) {
    assert.equal(typedNumber(whole), parseInt(whole), `${JSON.stringify(whole)} as before`);
  }
  for (const none of ['', 'abc', null, undefined, 'pt12']) assert.ok(Number.isNaN(typedNumber(none)), `${JSON.stringify(none)} is no number`);
});

test('a text box: a typed 10.5 is stored as 10.5 and shown as 10.5, also typed with a comma', () => {
  const doc = open([textbox(), textbox({ x: 300 })]);
  const [box] = doc.annotations;
  select(doc, [box]);
  assert.equal(props.annotProps.textFontSize, 12, 'an existing size shows as it did');
  props.updateAnnotProp('textFontSize', '10.5');
  assert.equal(box.fontSize, 10.5);
  // Selected again: the field reads the stored value back.
  select(doc, [doc.annotations[1]]);
  select(doc, [box]);
  assert.equal(props.annotProps.textFontSize, 10.5);
  props.updateAnnotProp('textFontSize', '9,25');
  assert.equal(box.fontSize, 9.25);
  // The combo box hands over a number.
  props.updateAnnotProp('textFontSize', 11.75);
  assert.equal(box.fontSize, 11.75);
  // Whole sizes as before.
  props.updateAnnotProp('textFontSize', '14');
  assert.equal(box.fontSize, 14);
  assert.equal(doc.annotations[1].fontSize, 12, 'the other text box was not touched');
});

test('several text boxes selected: each gets the typed 10.5, and the shared value shows 10.5', () => {
  const doc = open([textbox(), textbox({ x: 300, fontSize: 16 })]);
  select(doc, doc.annotations.slice());
  assert.equal(props.annotProps.textFontSize, 'mixed');
  props.updateAnnotProp('textFontSize', '10.5');
  assert.deepEqual(doc.annotations.map((a) => a.fontSize), [10.5, 10.5]);
  select(doc, doc.annotations.slice());
  assert.equal(props.annotProps.textFontSize, 10.5);
});

test('a measurement label and a typewriter text: the size field keeps the fraction', () => {
  const doc = open([length(), createAnnotation({ type: 'text', page: 1, x: 40, y: 500, width: 120, height: 20, text: 'Sleeve', fontSize: 12 })]);
  select(doc, [doc.annotations[0]]);
  props.updateAnnotProp('fontSize', '7.5');
  assert.equal(doc.annotations[0].fontSize, 7.5);
  select(doc, [doc.annotations[0]]);
  assert.equal(props.annotProps.fontSize, 7.5);
  select(doc, [doc.annotations[1]]);
  props.updateAnnotProp('fontSize', '9.25');
  assert.equal(doc.annotations[1].fontSize, 9.25);
});

test('the other style fields that store a real number keep a typed fraction', () => {
  const doc = open([
    createAnnotation({ type: 'filledArea', page: 1, points: [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 80 }], hatchPattern: 'ansi31' }),
    createAnnotation({ type: 'arrow', page: 1, startX: 10, startY: 200, endX: 200, endY: 200, endHead: 'open' }),
    createAnnotation({ type: 'box', page: 1, x: 300, y: 300, width: 80, height: 40 }),
    createAnnotation({ type: 'scaleBar', page: 1, x: 100, y: 600, width: 200, height: 14, divisions: 5 }),
  ]);
  const [hatch, arrow, box, bar] = doc.annotations;
  select(doc, [hatch]);
  props.updateAnnotProp('hatchAngle', '22.5');
  props.updateAnnotProp('hatchScale', '112.5');
  assert.deepEqual([hatch.hatchAngle, hatch.hatchScale], [22.5, 112.5]);
  props.updateAnnotProp('hatchAngle', '45');
  assert.equal(hatch.hatchAngle, 45);
  select(doc, [arrow]);
  props.updateAnnotProp('headSize', '7.5');
  assert.equal(arrow.headSize, 7.5);
  select(doc, [arrow]);
  assert.equal(props.annotProps.headSize, 7.5);
  select(doc, [box]);
  props.updateAnnotProp('rotation', '22.5');
  assert.equal(box.rotation, 22.5);
  props.updateAnnotProp('rotation', '400.5');
  assert.equal(box.rotation, 360, 'still within a turn');
  props.updateAnnotProp('rotation', '');
  assert.equal(box.rotation, 0, 'an empty field is no rotation, as before');
  select(doc, [bar]);
  props.updateAnnotProp('scaleBarHeight', '12.5');
  assert.equal(bar.height, 12.5);
  props.updateAnnotProp('scaleBarHeight', '2.5');
  assert.equal(bar.height, 4, 'not lower than before');
  // Several selected.
  select(doc, [hatch, box]);
  props.updateAnnotProp('rotation', '12.5');
  assert.deepEqual([hatch.rotation, box.rotation], [12.5, 12.5]);
});

test('fields that stay whole on purpose: opacity is a whole percent, a precision and a count are whole numbers', () => {
  const doc = open([textbox(), length()]);
  select(doc, [doc.annotations[0]]);
  props.updateAnnotProp('opacity', '12.5');
  assert.equal(doc.annotations[0].opacity, 0.12);
  // The field shows what is stored as soon as it is given: 12, not the typed 12.5.
  assert.equal(props.annotProps.opacity, 12);
  select(doc, [doc.annotations[1]]);
  props.updateAnnotProp('measurePrecision', '2.7');
  assert.equal(doc.annotations[1].measurePrecision, 2);
});

test('opacity typed with several markups selected: stored as a whole percent on each, and shown as stored', () => {
  const doc = open([textbox(), textbox({ x: 300 })]);
  select(doc, doc.annotations.slice());
  props.updateAnnotProp('opacity', 12.5);
  assert.deepEqual(doc.annotations.map((a) => a.opacity), [0.12, 0.12]);
  assert.equal(props.annotProps.opacity, 12);
});

test('the Properties opacity field: typed 12.5, then Enter or leaving it, shows the stored 12', async () => {
  const { readFileSync } = await import('node:fs');
  const { shownAfterCommit } = await import('../components/preferences/combo-shown.js');
  const doc = open([textbox()]);
  select(doc, [doc.annotations[0]]);
  // The field's round trip: its value goes to the store, then it shows what
  // the store gives back (the field reads annotProps.opacity).
  props.updateAnnotProp('opacity', 12.5);
  assert.equal(doc.annotations[0].opacity, 0.12);
  assert.equal(shownAfterCommit(12.5, props.annotProps.opacity, true), 12);
  props.updateAnnotProp('opacity', 40);
  assert.equal(shownAfterCommit(40, props.annotProps.opacity, true), 40);
  // Fields without it show what was typed, as before; a mixed selection too.
  assert.equal(shownAfterCommit(10.5, 10, false), 10.5);
  assert.equal(shownAfterCommit(30, 'mixed', true), 30);
  const combo = readFileSync(new URL('../components/preferences/PrefComboBox.jsx', import.meta.url), 'utf8');
  const section = readFileSync(new URL('../components/properties-panel/AppearanceSection.jsx', import.meta.url), 'utf8');
  assert.match(combo, /const shownAfter = \(val\) => shownAfterCommit\(val, props\.value\?\.\(\), props\.showStored\);/);
  // Leaving the field and Enter (which leaves it) both end in the one commit.
  assert.equal((combo.match(/el\.value = shownAfter\(val\);/g) || []).length, 1, 'in the one commit');
  assert.match(combo, /function handleBlur\(e\) \{\s*if \(isDisabled\(\)\) return;\s*commit\(e\.target\);/, 'on blur');
  assert.match(combo, /if \(e\.key === 'Enter'\) \{[\s\S]{0,260}e\.target\.blur\(\);/, 'on Enter');
  assert.match(section, /updateAnnotProp\('opacity', val\)\}[\s\S]{0,160}showStored/);
});

test('opacity 12.5 typed, saved and read back: 0.12 in the reopened drawing, and its field shows 12', async () => {
  const doc = open([textbox({ subject: 'see-through' })]);
  select(doc, [doc.annotations[0]]);
  props.updateAnnotProp('opacity', '12.5');
  const back = await saveAndReopen(doc.annotations.map((a) => JSON.parse(JSON.stringify(a))));
  const mark = back.find((a) => a.subject === 'see-through');
  assert.equal(mark.opacity, 0.12);
  const again = open(back);
  select(again, [mark]);
  assert.equal(props.annotProps.opacity, 12);
});

test('a run label size, a header and footer size: as typed, within their limits', () => {
  assert.equal(sanitizeFontSizeInput('10.5', 12), 10.5);
  assert.equal(sanitizeFontSizeInput('10,5', 12), 10.5);
  assert.equal(sanitizeFontSizeInput('12', 9), 12);
  assert.equal(sanitizeFontSizeInput('abc', 10.5), 10.5, 'no number: the current size, as it is');
  assert.equal(sanitizeFontSizeInput('100', 12), 72);
  assert.equal(sanitizeFontSizeInput('2.5', 12), 6);
  assert.equal(headerFooterSpec({ fontSize: '10.5' }).fontSize, 10.5);
  assert.equal(headerFooterSpec({ fontSize: '9' }).fontSize, 9);
  assert.equal(headerFooterSpec({}).fontSize, 10);
});

test('the size of text found on the page shows in whole points as before; a size typed for it shows as typed', () => {
  open([]);
  props.storeShowTextEditProperties({ text: 'Existing', fontSize: 10.47, page: 1 });
  assert.equal(props.annotProps.textFontSize, 10);
  props.storeShowTextEditProperties({ text: 'Existing', fontSize: 10.5, page: 1 });
  assert.equal(props.annotProps.textFontSize, 11, 'found in the page: rounded, as before');
  props.storeShowTextEditProperties({ text: 'Existing', fontSize: 10.5, fontSizeTyped: true, page: 1 });
  assert.equal(props.annotProps.textFontSize, 10.5);
  props.storeShowTextEditProperties({ text: 'Existing', page: 1 });
  assert.equal(props.annotProps.textFontSize, 12);
  props.storeHideProperties();
});

// ── Saved and read back: the PDF holds the fraction ──

async function saveAndReopen(annotations) {
  const bytes = await H.drawingSet({ pages: 1, contentBytes: 2_000, imageBytes: 500 });
  let saved;
  globalThis.__saverTest = { impl: { getCachedPdfBytes: () => bytes, writeBinaryFileAtomic: (_p, data) => { saved = new Uint8Array(data); return true; } } };
  open(annotations);
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = { id: 'reopen', filePath: 'C:/typed/in.pdf', currentPage: 1, annotations: [], selectedAnnotations: [],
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

test('saved and read back: a text box of 10.5 pt and a label of 7.5 pt are 10.5 and 7.5; whole sizes are unchanged', async () => {
  const doc = open([textbox({ subject: 'typed' }), textbox({ subject: 'whole', x: 300 }), length({ subject: 'label' })]);
  select(doc, [doc.annotations[0]]);
  props.updateAnnotProp('textFontSize', '10.5');
  select(doc, [doc.annotations[2]]);
  props.updateAnnotProp('fontSize', '7.5');
  const back = await saveAndReopen(doc.annotations.map((a) => JSON.parse(JSON.stringify(a))));
  const by = (subject) => back.find((a) => a.subject === subject);
  assert.equal(by('typed').fontSize, 10.5);
  assert.equal(by('whole').fontSize, 12);
  assert.equal(by('label').fontSize, 7.5);
  // And shown so when it is selected in the reopened drawing.
  const again = open(back);
  select(again, [by('typed')]);
  assert.equal(props.annotProps.textFontSize, 10.5);
});

test('through XFDF: a text box of 10.5 pt comes back 10.5 (it came back 10)', () => {
  const source = [textbox({ fontSize: 10.5, subject: 'typed' }), textbox({ fontSize: 14, subject: 'whole', x: 300 })];
  open(source);
  const xml = exportToXFDF();
  assert.match(xml, /fontsize="10\.5"/);
  const target = open([]);
  importFromXFDF(xml);
  assert.equal(target.annotations.find((a) => a.subject === 'typed').fontSize, 10.5);
  assert.equal(target.annotations.find((a) => a.subject === 'whole').fontSize, 14);
});

// ── The fields in dialogs and preferences are components: their parse is checked in the source ──

test('no font size, head size, hatch or default line width field parses its text with parseInt', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const names = '(?:[fF]ontSize|[hH]eadSize|defaultLineWidth|hatchScale|hatchAngle)';
  const whole = new RegExp(`${names}[^\\n;]*parseInt\\(|parseInt\\([^)\\n]*${names}`);
  for (const path of [
    'solid/stores/propertiesStore.js', 'solid/components/dialogs/WatermarkDialog.jsx', 'solid/components/dialogs/HeaderFooterDialog.jsx',
    'solid/components/dialogs/StyleTypeEditorDialog.jsx', 'solid/components/preferences/AnnotationsTab.jsx', 'solid/MobileApp.jsx',
    'batch/ops.js', 'tools/text-edit-tool.js', 'annotations/xfdf.js',
  ]) {
    const hit = read(path).split('\n').find((line) => whole.test(line));
    assert.equal(hit, undefined, `${path}: ${hit}`);
  }
  // The check itself finds what it is for.
  assert.ok(whole.test("    case 'fontSize': ann.fontSize = parseInt(value); break;"));
  assert.ok(whole.test('      fontSize: parseInt(fontSize()) || 72,'));
  assert.ok(whole.test("onInput={e => p.arrowHeadSize[1](parseInt(e.target.value) || 12)}"));
  // The fields that take a typed size accept a fraction (no whole-number step).
  assert.match(read('solid/components/properties-panel/ContentSection.jsx'), /type="number" min="8" max="72" step="any"/);
  assert.match(read('solid/components/properties-panel/StavenreeksSection.jsx'), /id="prop-sr-fontsize" step="any"/);
  // The size list of the text dialog is a list of whole sizes: nothing is typed there.
  assert.match(read('solid/components/dialogs/TextAnnotationDialog.jsx'), /<select\s+id="text-annot-font-size"/);
});
