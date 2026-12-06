// Line endings for several arrows at once and for a tool's defaults: the
// Line Endings section is offered there, and its three fields (start, end,
// head size) reach every selected arrow, exactly, in one undo step, and the
// markup a tool's defaults are stored from.
//
// They always did, through the store's catch-all branch (it was reported as
// a silent drop; it was not). What that branch did not do is read a head
// size handed over as text: '9,25' was stored as that text. A head size is
// now stored as a number on this path as it is for one markup.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();

const { state } = await import('../../core/state.js');
const undo = await import('../../core/undo-manager.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const props = await import('./propertiesStore.js');

const arrow = (over = {}) => createAnnotation({ type: 'arrow', page: 1, startX: 10, startY: 10, endX: 200, endY: 10,
  startHead: 'none', endHead: 'open', headSize: 12, ...over });

function open(annotations) {
  state.documents = [{
    id: `heads-${Math.random().toString(36).slice(2, 8)}`, filePath: 'C:/p/in.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations,
    selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, measureScale: null,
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

test('several arrows selected: a head size is stored on each, exactly, in one undo step', async () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, headSize: 16 }), arrow({ startY: 70, endY: 70, headSize: 20 })]);
  const [a, b, c] = doc.annotations;
  select(doc, [a, b]);
  assert.equal(props.panelMode(), 'multi');
  assert.equal(props.sectionVis.lineEndings, true, 'the section is offered for several arrows');
  assert.equal(props.annotProps.headSize, 'mixed');

  props.updateAnnotProp('headSize', 7.5);
  assert.deepEqual([a.headSize, b.headSize], [7.5, 7.5]);
  assert.equal(c.headSize, 20, 'an arrow that is not selected is left alone');
  assert.equal(props.annotProps.headSize, 7.5);
  assert.equal(doc.undoStack.length, 1, 'one undo step for both');
  // A new value typed after a pause is a step of its own (the pause stands in
  // here for the 400 ms in which the field's writes are one step).
  undo.flushPropertyChange();
  // Handed over as text, with a comma: stored as the number (it was stored as the text).
  props.updateAnnotProp('headSize', '9,25');
  undo.flushPropertyChange();
  assert.deepEqual([a.headSize, b.headSize], [9.25, 9.25]);

  await undo.undo();
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [12, 16, 20], 'undo gives each its own size back');
  await undo.redo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [7.5, 7.5, 20]);
  // Selected again, the field reads the stored value.
  select(doc, [doc.annotations[0], doc.annotations[1]]);
  assert.equal(props.annotProps.headSize, 7.5);
});

test('several arrows selected: a head size typed key by key, then Enter and leaving the field, is one undo step', async () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, headSize: 10 }), arrow({ startY: 70, endY: 70, headSize: 14 })]);
  const [a, b, c] = doc.annotations;
  select(doc, [a, b]);
  const before = doc.undoStack.length;
  // The field writes on every keystroke, again on Enter and again on blur.
  for (const typed of ['7', '7.', '7.5', '7.5', '7.5']) props.updateAnnotProp('headSize', typed);
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [7.5, 7.5, 14]);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [12, 10, 14], 'one Undo gives each selected arrow its own size back');
  assert.equal(doc.undoStack.length, before, 'and leaves nothing of the typing on the undo stack');
  await undo.redo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [7.5, 7.5, 14], 'one Redo puts the typed size back on both');
  assert.equal(c.headSize, 14);
});

test('several arrows selected: typed, then Enter after a pause and leaving the field: still one undo step', async () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, headSize: 10 }), arrow({ startY: 70, endY: 70, headSize: 14 })]);
  const [a, b] = doc.annotations;
  select(doc, [a, b]);
  const before = doc.undoStack.length;
  // As on the tablet: the keys, a pause longer than 400 ms, Enter, then the
  // field left (each of the last two writes the value it already has).
  for (const typed of ['7', '7.', '7.5']) props.updateAnnotProp('headSize', typed);
  const stamps = [a.modifiedAt, b.modifiedAt];
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', '7.5');
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', '7.5');
  assert.equal(doc.undoStack.length, before + 1, 'a write of the value it already had is no step');
  assert.deepEqual([a.modifiedAt, b.modifiedAt], stamps, 'and changes nothing on the markups');
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [12, 10, 14], 'one Undo gives each selected arrow its own size back');
  assert.equal(doc.undoStack.length, before);
  await undo.redo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [7.5, 7.5, 14]);
});

test('several arrows selected [14, 10, 10]: "7.5" typed, a pause, Enter, then the field left: one step, one Undo gives [14, 10, 10] exactly', async () => {
  const doc = open([arrow({ headSize: 14 }), arrow({ startY: 40, endY: 40, headSize: 10 }), arrow({ startY: 70, endY: 70, headSize: 10 })]);
  const [a, b] = doc.annotations;
  select(doc, [a, b]);
  for (const typed of ['7', '7.', '7.5']) props.updateAnnotProp('headSize', typed);
  await new Promise((r) => setTimeout(r, 500));
  props.updateAnnotProp('headSize', '7.5'); // Enter
  props.updateAnnotProp('headSize', '7.5'); // blur
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [7.5, 7.5, 10]);
  assert.equal(doc.undoStack.length, 1);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [14, 10, 10]);
  assert.equal(doc.undoStack.length, 0);
});

test('one arrow selected: typed, a pause, Enter, then the field left: one step, one Undo gives its size back', async () => {
  const doc = open([arrow({ headSize: 14 })]);
  const [a] = doc.annotations;
  select(doc, [a]);
  for (const typed of ['7', '7.', '7.5']) props.updateAnnotProp('headSize', typed);
  await new Promise((r) => setTimeout(r, 450));
  const stamp = a.modifiedAt;
  props.updateAnnotProp('headSize', '7.5'); // Enter
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', '7.5'); // blur
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(doc.undoStack.length, 1, 'the writes of the value it already had are no steps');
  assert.equal(doc.annotations[0].modifiedAt, stamp, 'and do not touch the markup');
  await undo.undo();
  assert.equal(doc.annotations[0].headSize, 14);
  assert.equal(doc.undoStack.length, 0);
  await undo.redo();
  assert.equal(doc.annotations[0].headSize, 7.5);
});

test('one arrow selected: a real change after a pause is still its own step', async () => {
  const doc = open([arrow({ headSize: 14 })]);
  select(doc, [doc.annotations[0]]);
  props.updateAnnotProp('headSize', 8);
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', 9);
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(doc.undoStack.length, 2);
  await undo.undo();
  assert.equal(doc.annotations[0].headSize, 8);
  await undo.undo();
  assert.equal(doc.annotations[0].headSize, 14);
});

test('several arrows selected: the same value again adds no step; a real change after a pause still does', async () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, headSize: 10 })]);
  select(doc, doc.annotations.slice());
  props.updateAnnotProp('headSize', 8);
  assert.equal(doc.undoStack.length, 1);
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', 8);
  assert.equal(doc.undoStack.length, 1, 'the same value: no step');
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', 9);
  assert.equal(doc.undoStack.length, 2, 'a new value after a pause: its own step');
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [8, 8]);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [12, 10]);
});

test('several arrows selected: changes that rest are separate undo steps; another selection starts its own', async () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, headSize: 10 }), arrow({ startY: 70, endY: 70, headSize: 14 })]);
  const [a, b, c] = doc.annotations;
  select(doc, [a, b]);
  props.updateAnnotProp('headSize', 8);
  assert.equal(doc.undoStack.length, 1, 'recorded at once');
  await new Promise((r) => setTimeout(r, 450));
  props.updateAnnotProp('headSize', 9);
  assert.equal(doc.undoStack.length, 2, 'after a pause of more than 400 ms a new step');
  select(doc, [b, c]);
  props.updateAnnotProp('headSize', 11);
  assert.equal(doc.undoStack.length, 3, 'the change to the other selection is a step of its own');
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [9, 11, 11]);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [9, 9, 14]);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [8, 8, 14]);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [12, 10, 14]);
});

test('several arrows selected: the start and the end are stored on each', async () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, endHead: 'closed' })]);
  select(doc, doc.annotations.slice());
  assert.equal(props.annotProps.endHead, 'mixed');
  // Two fields: two steps, however quickly.
  props.updateAnnotProp('endHead', 'circle');
  props.updateAnnotProp('startHead', 'slash');
  assert.deepEqual(doc.annotations.map((m) => [m.startHead, m.endHead]), [['slash', 'circle'], ['slash', 'circle']]);
  assert.equal(doc.undoStack.length, 2);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.startHead), ['none', 'none']);
  await undo.undo();
  assert.deepEqual(doc.annotations.map((m) => m.endHead), ['open', 'closed']);
});

test('a locked arrow in the selection: nothing is changed, as for every other field', () => {
  const doc = open([arrow(), arrow({ startY: 40, endY: 40, locked: true })]);
  select(doc, doc.annotations.slice());
  props.updateAnnotProp('headSize', 7.5);
  assert.deepEqual(doc.annotations.map((m) => m.headSize), [12, 12]);
  assert.equal(doc.undoStack.length, 0);
});

test('where the section is not offered the fields are not there to drop: an arrow with a box', () => {
  const doc = open([arrow(), createAnnotation({ type: 'box', page: 1, x: 10, y: 100, width: 40, height: 30 })]);
  select(doc, doc.annotations.slice());
  assert.equal(props.sectionVis.lineEndings, false);
});

test('a tool\'s defaults: head size, start and end reach the tool\'s default markup, which is what gets stored', async () => {
  // The preferences module is a stand-in under these test hooks, so this
  // checks the store's part: the three values reach the markup whose style
  // setAsDefaultStyle stores (it stores start, end and head size of the
  // markup it is given), and it is asked to store it each time.
  const { readFileSync } = await import('node:fs');
  open([]);
  try {
    assert.equal(await props.showToolDefaults('arrow', { startHead: 'none', endHead: 'open', headSize: 12 }), true);
    assert.equal(props.sectionVis.lineEndings, true, 'the section is offered for the arrow tool');
    const defaults = props.getCurrentAnnotation();
    assert.equal(defaults.id, '__tool-defaults__');
    const stored = () => globalThis.__stubCalls?.setAsDefaultStyle || 0;
    const before = stored();
    props.updateAnnotProp('headSize', 7.5);
    props.updateAnnotProp('endHead', 'closed');
    props.updateAnnotProp('startHead', 'circle');
    assert.deepEqual([defaults.headSize, defaults.startHead, defaults.endHead], [7.5, 'circle', 'closed']);
    assert.deepEqual([props.annotProps.headSize, props.annotProps.startHead, props.annotProps.endHead], [7.5, 'circle', 'closed']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(stored() - before, 3, 'the default style is stored after each of the three');
    const preferences = readFileSync(new URL('../../core/preferences.js', import.meta.url), 'utf8');
    assert.match(preferences, /if \(m\.headSize && annotation\.headSize\) prefs\[p \+ m\.headSize\] = annotation\.headSize;/);
    assert.match(preferences, /if \(m\.startHead && annotation\.startHead\) prefs\[p \+ m\.startHead\] = annotation\.startHead;/);
    assert.match(preferences, /if \(m\.endHead && annotation\.endHead\) prefs\[p \+ m\.endHead\] = annotation\.endHead;/);
  } finally {
    props.storeHideProperties();
  }
});
