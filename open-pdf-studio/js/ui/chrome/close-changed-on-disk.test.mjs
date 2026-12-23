// Closing a tab, and quitting, when the save they ask for is refused because
// the file changed on disk since it was opened (pdf/disk-identity.js): the
// tab stays open with its changes, and the app does not close. The real
// closeTab (tabs.js); the saver is a stand-in that answers as the real one
// does for a refused save.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
register('../../pdf/saver-test-hooks.mjs', import.meta.url, { data: {
  real: ['js/ui/chrome/tabs.js'], stub: ['js/pdf/saver.js', 'js/pdf/renderer.js'],
} });
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../../core/state.js');
const { closeTab, closeActiveTab, markDocumentSaved } = await import('./tabs.js');
const { ChangedOnDiskError } = await import('../../pdf/disk-identity.js');

const { recordPropertyChange, flushPropertyChange } = await import('../../core/undo-manager.js');
const { openStickyPopup, updatePopupText, closeAllPopups } = await import('../../solid/stores/stickyNotePopupStore.js');
const { runCommand } = await import('../../solid/commands/registry.js');

console.warn = () => {};
console.info = () => {};
console.log = () => {};

const PATH = '/sets/E-101.pdf';

/** One modified drawing open; `savePDF` stands in for the saver. Returns the calls it got. */
function open(savePDF, { answer = 'Save' } = {}) {
  const calls = [];
  const doc = { id: 'close-1', filePath: PATH, fileName: 'E-101.pdf', modified: true, annotations: [{ id: 'a1' }], undoStack: [{}], redoStack: [] };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  const live = state.documents[0];
  globalThis.__saverTest = { impl: {
    savePDF: async (path, options, target) => { calls.push(['save', path, options, target === live]); return savePDF(target); },
    unlockIfUnused: async (path) => { calls.push(['unlock', path]); },
  } };
  // The question "Do you want to save changes?" answered with Save.
  window.__TAURI__ = { dialog: { message: async () => { calls.push(['asked to save']); return answer; } } };
  return { doc: live, calls };
}

test('closing a tab and choosing Save: the refused save\'s own question is asked, and cancelling it keeps the tab open', async () => {
  // The real saver resolves to false after its changed-on-disk question was cancelled.
  const { doc, calls } = open(async () => false);
  assert.equal(await closeTab(0), false);
  // An interactive save: no `changedOnDisk: 'refuse'`, so the saver asks.
  assert.deepEqual(calls, [['asked to save'], ['save', null, {}, true]]);
  assert.deepEqual(state.documents.map((d) => d.filePath), [PATH], 'the tab is still open');
  assert.equal(doc.modified, true, 'with its changes');
  assert.equal(doc.annotations.length, 1);
});

test('closing a tab with nobody to ask (the MCP bridge): the refused save rejects, the tab stays open', async () => {
  const { doc, calls } = open(async () => { throw new ChangedOnDiskError(PATH, 'content'); });
  assert.equal(await closeTab(0, false, 'save'), false);
  assert.deepEqual(calls, [['save', null, { zonderHandtekeningVraag: true, changedOnDisk: 'refuse' }, true]]);
  assert.deepEqual(state.documents.map((d) => d.filePath), [PATH]);
  assert.equal(doc.modified, true);
  assert.equal(calls.some((c) => c[0] === 'unlock'), false, 'nothing of the close ran');
});

test('quitting: the window\'s close stops at the first drawing whose save was refused and not resolved', async () => {
  // The window close handler (main.js) closes the active tab until none is
  // left, and keeps the window when a close says no.
  const main = readFileSync(new URL('../../main.js', import.meta.url), 'utf8');
  assert.match(main, /onCloseRequested\(async \(event\) => \{\s+while \(state\.documents\.length > 0\) \{\s+const closed = await closeActiveTab\(\);\s+if \(!closed\) \{\s+event\.preventDefault\(\);\s+return;/u);
  // The same loop, on the real closeActiveTab.
  const { calls } = open(async () => false);
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  const onCloseRequested = async (e) => {
    while (state.documents.length > 0) {
      if (!await closeActiveTab()) { e.preventDefault(); return; }
    }
  };
  await onCloseRequested(event);
  assert.equal(event.prevented, true, 'the window stays');
  assert.equal(state.documents.length, 1);
  assert.equal(calls.filter((c) => c[0] === 'save').length, 1, 'asked once, not in a loop');
});

test('quitting by the Exit command saves nothing: it asks about the unsaved drawings and closes the window', () => {
  const src = readFileSync(new URL('../../solid/commands/oculith.js', import.meta.url), 'utf8');
  const exit = src.slice(src.indexOf("id: 'oculith.exit'"), src.indexOf('// --- Help'));
  assert.match(exit, /if \(hasUnsavedChanges\(\)\) \{/u);
  assert.doesNotMatch(exit, /savePDF|saveAll|writeBinaryFile/u);
});

test('closing a tab and choosing Don\'t Save writes nothing, whatever the file on disk holds', async () => {
  const { calls } = open(async () => { throw new Error('a save ran'); }, { answer: "Don't Save" });
  assert.equal(await closeTab(0), true);
  assert.equal(calls.some((c) => c[0] === 'save'), false);
  assert.equal(state.documents.length, 0);
});

function cleanDrawing() {
  const { doc, calls } = open(() => false, { answer: 'Cancel' });
  doc.pdfDoc = { numPages: 1 };
  Object.assign(doc.annotations[0], { type: 'box', page: 1, width: 100, height: 80 });
  markDocumentSaved(doc);
  return { doc, calls };
}

test('an immediate close asks about an edit before the Properties timer runs', async () => {
  const { doc, calls } = cleanDrawing();
  recordPropertyChange(doc.annotations[0]);
  doc.annotations[0].width = 120;
  try {
    assert.equal(await closeTab(0), false);
    assert.deepEqual(calls, [['asked to save']]);
    assert.equal(doc.modified, true);
    assert.equal(doc.annotations[0].width, 120);
  } finally { flushPropertyChange(); }
});

test('closing with a tablet note still open asks before losing its typed text', async () => {
  const { doc, calls } = cleanDrawing();
  const note = doc.annotations[0];
  Object.assign(note, { type: 'comment', text: 'Existing' });
  openStickyPopup(note);
  updatePopupText(note.id, 'Revised');
  try {
    assert.equal(await closeTab(0), false);
    assert.deepEqual(calls, [['asked to save']]);
    assert.equal(doc.modified, true);
    assert.equal(note.text, 'Revised');
  } finally { closeAllPopups(); }
});

for (const id of ['file.save', 'file.saveAs']) {
  test(id + ' commits the current tablet field and takes its clean point after the edit', async () => {
    const { doc } = cleanDrawing();
    const seen = [];
    const save = target => {
      seen.push([target === doc, target.modified, target.annotations[0].width]);
      markDocumentSaved(target);
      return true;
    };
    globalThis.__saverTest.impl.savePDF = (path, options, target) => save(target);
    globalThis.__saverTest.impl.savePDFAs = save;
    document.activeElement = {
      tagName: 'INPUT', closest: s => s === '#tablet-properties',
      blur() {
        recordPropertyChange(doc.annotations[0]);
        doc.annotations[0].width = 122.75;
        document.activeElement = null;
      },
    };
    try { assert.equal(await runCommand(id), true); }
    finally { document.activeElement = null; flushPropertyChange(); }
    assert.deepEqual(seen, [[true, true, 122.75]]);
    assert.equal(doc.modified, false, 'the property timer cannot dirty the saved drawing again');
  });
}

test('a newer edit after the write keeps the tab open, even when the save reported success', async () => {
  const { doc, calls } = open(target => {
    markDocumentSaved(target);
    recordPropertyChange(target.annotations[0]);
    target.annotations[0].width = 90;
    return true;
  });
  try {
    assert.equal(await closeTab(0), false);
    assert.equal(state.documents[0], doc);
    assert.equal(doc.modified, true);
    assert.equal(calls.some(([name]) => name === 'unlock'), false);
  } finally { flushPropertyChange(); }
});

test('Exit asks before throwing away an edit still waiting for the Properties timer', async () => {
  await import('../../solid/commands/oculith.js');
  const { doc, calls } = cleanDrawing();
  window.__TAURI__.dialog.ask = async () => { calls.push(['asked to exit']); return false; };
  globalThis.__saverTest.impl.closeWindow = () => calls.push(['closed']);
  recordPropertyChange(doc.annotations[0]);
  doc.annotations[0].width = 110;
  try {
    await runCommand('oculith.exit');
    assert.deepEqual(calls, [['asked to exit']]);
    assert.equal(doc.modified, true);
  } finally { flushPropertyChange(); }
});

test('two close taps during a save question cannot discard the unsaved tab next to it', async () => {
  let answer;
  const prompt = new Promise(resolve => { answer = resolve; });
  const { calls } = open(() => false, { answer: prompt });
  state.documents.unshift({ id: 'active' });
  state.documents.push({ id: 'keep', modified: true });
  const first = closeTab(1);
  const again = closeTab(1);
  answer("Don't Save");
  await Promise.all([first, again]);
  assert.deepEqual(state.documents.map(d => d.id), ['active', 'keep']);
  assert.deepEqual(calls, [['asked to save'], ['unlock', PATH]]);
});

test('a close stays with the chosen drawing when tabs move while the question is open', async () => {
  let answer;
  const prompt = new Promise(resolve => { answer = resolve; });
  open(() => false, { answer: prompt });
  state.documents.unshift({ id: 'active' });
  const closing = closeTab(1);
  state.documents.splice(1, 0, { id: 'keep', modified: true });
  answer("Don't Save");
  assert.equal(await closing, true);
  assert.deepEqual(state.documents.map(d => d.id), ['active', 'keep']);
});

test('Reload from disk may force-close during Save without closing the replacement tab', async () => {
  const { doc, calls } = open(async target => {
    assert.equal(await closeTab(state.documents.indexOf(target), true), true);
    state.documents.push({ id: 'replacement', filePath: PATH });
    state.activeDocumentIndex = 0;
    return false; // Reload did not save.
  });
  assert.equal(await closeTab(0), false);
  assert.notEqual(state.documents[0], doc);
  assert.deepEqual(state.documents.map(d => d.id), ['replacement']);
  assert.deepEqual(calls, [['asked to save'], ['save', null, {}, true], ['unlock', PATH]]);
});

test('closing a background tab leaves the current selection and note editor intact', async () => {
  const { doc } = cleanDrawing();
  const note = doc.annotations[0];
  Object.assign(note, { type: 'comment', text: 'Note' });
  doc.selectedAnnotation = note;
  doc.selectedAnnotations = [note];
  openStickyPopup(note);
  state.documents.push({ id: 'other', filePath: '/sets/E-102.pdf' });
  try {
    assert.equal(await closeTab(1), true);
    assert.equal(doc.selectedAnnotation, note);
    assert.equal(note.popupOpen, true);
    assert.equal(state.documents[state.activeDocumentIndex], doc);
  } finally { closeAllPopups(); }
});
