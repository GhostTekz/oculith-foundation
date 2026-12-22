import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDialogData, createExtractForm } from './extract-pages.js';

const drawing = () => ({ currentPage: 3, pdfDoc: { numPages: 5 } });

test('the command captures the current page and the thumbnail captures the selected sheets', () => {
  const doc = drawing();
  const data = extractDialogData(doc);
  const selected = [5, 2, 1];
  const group = extractDialogData(doc, 2, selected);
  const single = extractDialogData(doc, 4, selected);
  selected.length = 0;
  doc.currentPage = 1;
  assert.equal(data.pageRange, '3');
  assert.equal(group.pageRange, '1-2, 5');
  assert.equal(group.currentPage, 3);
  assert.equal(single.pageRange, '4');
  assert.equal(single.source, doc);
  assert.equal(single.pdfDoc, doc.pdfDoc);
});

test('invalid or partly out-of-bounds ranges cannot silently export a different subset', async () => {
  const doc = drawing();
  const calls = [];
  const form = createExtractForm(extractDialogData(doc), () => doc, (...args) => calls.push(args));
  for (const range of ['', '0', '0-2', '5-6', '2, 6', '3-1', '2,', '2.5']) {
    form.changeRange(range);
    assert.equal(await form.save(), false, range);
    assert.ok(form.error(), range);
  }
  assert.equal(calls.length, 0);
});

test('source deletion is opt-in, scoped to a single range, and unavailable for all pages', async () => {
  const doc = drawing();
  const calls = [];
  const form = createExtractForm(extractDialogData(doc), () => doc, (...args) => {
    calls.push(args);
    return true;
  });
  assert.equal(await form.save(), true);
  form.changeRange('5, 1-2, 2');
  form.setDeleteAfter(true);
  await form.save();
  form.changeRange('2');
  assert.equal(form.deleteAfter(), false);
  await form.save();
  form.changeRange('1-5');
  assert.equal(form.selection().canDelete, false);
  form.setDeleteAfter(true);
  await form.save();
  assert.deepEqual(calls, [
    [[3], false, doc], [[1, 2, 5], true, doc], [[2], false, doc], [[1, 2, 3, 4, 5], false, doc],
  ]);
  doc.pdfaCompliance = 'PDF/A-2';
  form.changeRange('1');
  assert.equal(form.selection().canDelete, false);
});

test('tab changes and document replacement invalidate the original selection before any write', async () => {
  const doc = drawing();
  let active = doc;
  let writes = 0;
  const form = createExtractForm(extractDialogData(doc), () => active, () => { writes++; return true; });
  assert.deepEqual(form.selection().pages, [3]);
  active = drawing();
  assert.equal(await form.save(), false);
  assert.equal(form.error().code, 'changed');
  active = doc;
  doc.filePath = 'Another.pdf';
  assert.equal(await form.save(), false);
  assert.equal(form.error().code, 'changed');
  doc.filePath = undefined;
  doc.pdfDoc = { numPages: 5 };
  assert.equal(await form.save(), false);
  assert.equal(form.error().code, 'changed');
  assert.equal(writes, 0);
});

test('only one picker at a time, cancellation and failure retain the range for retry', async () => {
  const doc = drawing();
  let attempts = 0;
  let finish;
  const form = createExtractForm(extractDialogData(doc), () => doc, async () => {
    attempts++;
    if (attempts === 1) return new Promise(resolve => { finish = resolve; });
    if (attempts === 2) throw new Error('Destination unavailable');
    return true;
  });
  form.changeRange('4-5');
  const pending = form.save();
  assert.equal(form.busy(), true);
  assert.equal(await form.save(), false);
  assert.equal(attempts, 1);
  finish(false);
  assert.equal(await pending, false);
  assert.equal(form.busy(), false);
  assert.equal(form.error(), null);
  form.setDeleteAfter(true);
  assert.equal(await form.save(), false);
  assert.equal(form.deleteAfter(), false);
  assert.equal(form.error().message, 'Destination unavailable');
  assert.equal(form.pageRange(), '4-5');
  assert.equal(form.busy(), false);
  assert.equal(await form.save(), true);
  assert.equal(form.error(), null);
});

test('a project record failure keeps the working file mode until the operator explicitly chooses a copy', async () => {
  const doc = drawing();
  const calls = [];
  const form = createExtractForm(extractDialogData(doc), () => doc, (...args) => {
    calls.push(args);
    if (!args[3]) throw new Error("Cannot extract pages: the drawing's project history cannot be read.");
    return true;
  });
  assert.equal(form.pagesAndMarkupsOnly(), false);
  assert.equal(await form.save(), false);
  assert.equal(form.error().suggestCopy, true);
  assert.equal(form.pagesAndMarkupsOnly(), false);
  assert.deepEqual(calls, [[[3], false, doc]]);
  form.setDeleteAfter(true);
  form.changeCopyMode(true);
  assert.equal(form.error(), null);
  assert.equal(form.deleteAfter(), false);
  assert.equal(form.selection().canDelete, false);
  form.setDeleteAfter(true); // A stale checkbox event cannot authorize deletion.
  assert.equal(await form.save(), true);
  assert.deepEqual(calls[1], [[3], false, doc, { pagesAndMarkupsOnly: true }]);
  form.changeCopyMode(false);
  assert.equal(form.selection().canDelete, true);
  assert.equal(form.deleteAfter(), false);
  assert.equal(await form.save(), false);
  assert.deepEqual(calls[2], [[3], false, doc]);
});

test('the copy suggestion is specific to unreadable project records in a normal extract', async () => {
  const doc = drawing();
  let message = 'Cannot extract pages with add-on PDF data until its catalog can be remapped.';
  const form = createExtractForm(extractDialogData(doc), () => doc, () => { throw new Error(message); });
  assert.equal(await form.save(), false);
  assert.equal(form.error().suggestCopy, true);
  form.changeCopyMode(true);
  assert.equal(await form.save(), false);
  assert.equal(form.error().suggestCopy, false);
  form.changeCopyMode(false);
  for (message of ['Destination unavailable', 'Cannot extract pages: target count does not match source selection']) {
    assert.equal(await form.save(), false);
    assert.equal(form.error().suggestCopy, false);
  }
});

test('copy mode works on one page, still validates ranges and refuses a stale document', async () => {
  const doc = { currentPage: 1, pdfDoc: { numPages: 1 } };
  const calls = [];
  const form = createExtractForm(extractDialogData(doc), () => doc, (...args) => {
    calls.push(args);
    return true;
  });
  form.changeCopyMode(true);
  form.changeRange('1-2');
  assert.equal(await form.save(), false);
  form.changeRange('1');
  assert.equal(await form.save(), true);
  doc.pdfDoc = { numPages: 1 };
  assert.equal(await form.save(), false);
  assert.deepEqual(calls, [[[1], false, doc, { pagesAndMarkupsOnly: true }]]);
});
