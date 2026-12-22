import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('../core/app-test-hooks.mjs', import.meta.url, { data: {
  stubs: ['/js/ui/chrome/status-bar.js', '/js/tools/tool-dispatcher.js'],
} });
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.requestAnimationFrame = fn => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { state } = await import('../core/state.js');
const { undo, redo } = await import('../core/undo-manager.js');
const { cloneAnnotation } = await import('../annotations/factory.js');
const { commitInlineText, startTextEditing } = await import('./text-editing.js');
const { typewriterTool, flagTool, hyperlinkTool, snapshotTool } = await import('./tools/ext-tools.js');
const { setTool } = await import('./manager.js');
const { commentTool } = await import('./tools/text-tool.js');
const {
  openStickyPopup, closeStickyPopup, closeAllPopups, getOpenPopups,
  updatePopupText, updatePopupPosition, commitPopupText,
} = await import('../solid/stores/stickyNotePopupStore.js');

function drawing(props = {}) {
  const ann = { id: 'note', type: 'comment', page: 1, x: 35, y: 45, width: 130, height: 40,
    text: 'Original', modifiedAt: 'initial', ...props };
  state.documents = [{
    id: 'source', currentPage: 1, viewMode: 'single', pdfDoc: { numPages: 1 }, scale: 2,
    annotations: [ann], selectedAnnotation: null, selectedAnnotations: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], pageRotations: {},
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

test('the press that opens a new note keeps keyboard focus there and ignores non-primary clicks', () => {
  const events = [];
  const context = { x: 44, y: 12, addComment: (...coords) => events.push(coords) };
  for (const button of [2, 1, 0]) commentTool.onPointerDown(context, { button, preventDefault: () => events.push('keep focus') });
  assert.deepEqual(events, ['keep focus', [44, 12]]);
});

test('typewriter, flag and rectangle gestures stop at the sheet, PDF and tab boundary', () => {
  for (const tool of [typewriterTool, flagTool, hyperlinkTool, snapshotTool]) {
    for (const change of ['sheet', 'pdf', 'tab']) {
      const doc = drawing();
      const ctx = { state: { startX: 1, startY: 2 }, x: 60, y: 40, pageNum: 1, redraw() {} };
      tool.onPointerDown(ctx, { button: 0 });
      assert.equal(ctx.state.isDrawing, true);
      if (change === 'sheet') ctx.pageNum = 2;
      if (change === 'pdf') doc.pdfDoc = { numPages: 2 };
      if (change === 'tab') drawing();
      assert.equal(tool.onPointerUp(ctx, { button: 0 }), true);
      assert.equal(ctx.state.isDrawing, false);
      assert.equal(doc.annotations.length, 1);
      assert.equal(doc.undoStack.length, 0);
    }
  }
});

test('closing after a blur and an undo does not turn the undo into a new edit', async () => {
  const doc = drawing();
  const ann = doc.annotations[0];
  openStickyPopup(ann);
  updatePopupText(ann.id, 'Typed');
  commitPopupText(getOpenPopups()[0]);
  await undo();
  closeAllPopups();
  assert.equal(doc.annotations[0].text, 'Original');
  assert.equal(doc.undoStack.length, 0);
  assert.equal(doc.redoStack.length, 1);
});

test('closing a detached popup cannot add history to another drawing with the same note id', () => {
  const doc = drawing();
  openStickyPopup(doc.annotations[0]);
  updatePopupText('note', 'Before switching');
  const next = drawing();
  closeAllPopups();
  assert.equal(next.annotations[0].text, 'Original');
  assert.equal(next.undoStack.length, 0);
});

test('locking commits pending typing once and prevents subsequent text and position changes', async () => {
  const doc = drawing();
  const ann = doc.annotations[0];
  openStickyPopup(ann);
  updatePopupText(ann.id, 'Edited');
  commitPopupText(getOpenPopups()[0]);
  assert.equal(doc.undoStack.length, 1);
  ann.locked = true;
  updatePopupText(ann.id, 'Unauthorized');
  updatePopupPosition(ann.id, 60, 90);
  closeStickyPopup(ann.id);
  assert.equal(ann.text, 'Edited');
  assert.equal(ann.popupX, undefined);
  assert.equal(doc.undoStack.length, 1);
  ann.locked = false;
  await undo();
  assert.equal(doc.annotations[0].text, 'Original');
  await redo();
  assert.equal(doc.annotations[0].text, 'Edited');
});

test('read-only comments, including PDF/A and locked layers, can be read without modifying them', () => {
  for (const scenario of ['readOnly', 'pdfa', 'layer']) {
    const doc = drawing();
    const ann = doc.annotations[0];
    if (scenario === 'readOnly') ann.readOnly = true;
    if (scenario === 'pdfa') doc.pdfaCompliance = { part: '1' };
    if (scenario === 'layer') {
      ann.layer = 'protected';
      doc.annotationLayers = [{ id: 'protected', locked: true }];
    }
    openStickyPopup(ann);
    updatePopupText(ann.id, 'Changed');
    updatePopupPosition(ann.id, 12, 34);
    closeAllPopups();
    assert.equal(ann.text, 'Original', scenario);
    assert.equal(ann.popupX, undefined);
    assert.equal(doc.undoStack.length, 0);
    assert.equal(doc.modified, false);
  }
});

test('switching tabs closes the popup before the active drawing changes', () => {
  const src = readFileSync(new URL('../ui/chrome/tabs.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('export function switchToTab'));
  const before = fn.slice(0, fn.indexOf('state.activeDocumentIndex = '));
  assert.match(before, /if \(index !== state\.activeDocumentIndex\) \{[^}]*closeAllPopups\(\);/);
  assert.match(before, /querySelector\('\.inline-text-editor'\)\?\.blur\(\)/);
});

test('an unchanged box preserves imported formatting, height, timestamp and redo history', () => {
  const doc = drawing({ type: 'textbox', textRuns: [[{ text: 'Ori', color: '#990000' }, { text: 'ginal' }]] });
  const ann = doc.annotations[0];
  const original = cloneAnnotation(ann);
  doc.redoStack = [{ type: 'addAnnotation' }];
  assert.equal(commitInlineText(ann, cloneAnnotation(ann), ann.text, [[{ text: ann.text }]], 6), false);
  assert.deepEqual(cloneAnnotation(ann), original);
  assert.equal(doc.modified, false);
  assert.equal(doc.undoStack.length, 0);
  assert.equal(doc.redoStack.length, 1);
});

test('callout text, formatting, and auto-growth are a single undoable edit', async () => {
  const doc = drawing({ type: 'callout' });
  const ann = doc.annotations[0];
  const before = cloneAnnotation(ann);
  ann.fontUnderline = true;
  assert.equal(commitInlineText(ann, before, 'New', [[{ text: 'New', bold: true }]], 6), true);
  assert.equal(doc.undoStack.length, 1);
  assert.equal(ann.height, 43);
  assert.equal(ann.textRuns[0][0].bold, true);
  await undo();
  assert.equal(doc.annotations[0].text, 'Original');
  assert.equal(doc.annotations[0].height, 40);
  assert.ok(!doc.annotations[0].fontUnderline);
  await redo();
  assert.equal(doc.annotations[0].text, 'New');
  assert.equal(doc.annotations[0].fontUnderline, true);
});

test('locked, read-only and detached text editors cannot overwrite current annotations', () => {
  const doc = drawing({ type: 'textbox', readOnly: true });
  const ann = doc.annotations[0];
  startTextEditing(ann);
  assert.ok(!state.isEditingText);
  for (const key of ['locked', 'readOnly']) {
    ann[key] = true;
    assert.equal(commitInlineText(ann, cloneAnnotation(ann), 'Overwritten', null, 0), false);
    ann[key] = false;
  }
  doc.annotations = [cloneAnnotation(ann)];
  assert.equal(commitInlineText(ann, cloneAnnotation(ann), 'Detached', null, 0), false);
  assert.equal(doc.undoStack.length, 0);
});

test('hyperlink Enter submits the same form as Apply, and Reply opens the thread', () => {
  const src = (name) => readFileSync(new URL('../solid/components/' + name, import.meta.url), 'utf8');
  const dialog = src('dialogs/HyperlinkDialog.jsx');
  assert.match(dialog, /<form id="hyperlink-target"[^\n]*onSubmit=/);
  assert.match(dialog, /<button type="submit" form="hyperlink-target"/);
  assert.match(dialog, /onMount\(\(\) => queueMicrotask\(focusTarget\)\)/);
  const note = src('StickyNotePopup.jsx');
  assert.match(note, /class="sticky-popup-reply-btn"[^>]+onClick=\{handleReply\}/);
  assert.match(note, /switchLeftPanelTab\('annotations'\);\s+startMarkupReply\(id\)/);
  assert.match(src('left-panel/panels/AnnotationsPanel.jsx'), /row\.isReplyInput && row\.parentId === target[\s\S]{0,120}scrollToRowIndex\(index\)/);
});

test('the marquee armed by Escape ends when leaving Select, so the next note opens on the first click', () => {
  drawing();
  state.currentTool = 'select';
  state.armedMarquee = true;
  setTool('select');
  assert.equal(state.armedMarquee, true, 'Select retains the requested marquee');
  setTool('comment');
  assert.equal(state.currentTool, 'comment');
  setTool('select');
  assert.equal(state.armedMarquee, false, 'the first click on the placed note is a normal hit');
});
