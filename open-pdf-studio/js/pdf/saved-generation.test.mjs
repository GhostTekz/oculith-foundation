// After a save by range the open document moves to the file the save wrote
// (saved-generation.js): its range source, PDF.js document, PDFium worker
// copy and pdf-lib reads; the version before closes once reads on it are done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { moveToSavedGeneration, RETIRE_MS } from './saved-generation.js';

function setup({ numPages = 12, openFails = false } = {}) {
  const calls = [];
  const previous = { token: 'read-1', url: 'http://ocudoc.localhost/read-1.pdf', length: 100,
    close: async () => { calls.push('close previous'); } };
  const oldPdf = { numPages: 12, destroy: async () => { calls.push('destroy old pdf.js'); } };
  const doc = { filePath: 'content://p/d/set.pdf', pdfDoc: oldPdf, _rangeSource: previous };
  const later = [];
  const generation = { file: 'read-2.pdf', size: 140, token: 'read-2', end: async () => { calls.push('end new'); } };
  const io = {
    openPdfjs: async (source) => {
      calls.push(`open pdf.js ${source.url}`);
      if (openFails) throw new Error('bad file');
      return { numPages, destroy: async () => { calls.push('destroy new pdf.js'); } };
    },
    forgetReads: () => calls.push('forget pdf-lib reads'),
    register: (_d, source) => calls.push(`register ${source.token}`),
    closePdfium: (source) => calls.push(`close pdfium ${source.token}`),
    protect: () => calls.push('protect'),
    later: (fn, ms) => later.push([fn, ms]),
  };
  return { calls, previous, oldPdf, doc, later, generation, io };
}

test('the document reads the saved file everywhere; the old version goes after a grace period', async () => {
  const { calls, previous, oldPdf, doc, later, generation, io } = setup();
  const next = await moveToSavedGeneration(doc, previous, generation, io);
  assert.equal(doc._rangeSource, next);
  assert.equal(next.token, 'read-2');
  assert.equal(next.length, 140);
  assert.equal(next.url, 'http://ocudoc.localhost/read-2.pdf');
  assert.notEqual(doc.pdfDoc, oldPdf);
  assert.deepEqual(calls, ['open pdf.js http://ocudoc.localhost/read-2.pdf', 'forget pdf-lib reads', 'register read-2',
    'protect', 'close pdfium read-1']);
  assert.equal(later.length, 1);
  assert.equal(later[0][1], RETIRE_MS);
  later[0][0]();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.slice(5), ['destroy old pdf.js', 'close previous']);
});

test('a saved file that does not open leaves the document on the version it had', async () => {
  const { calls, previous, oldPdf, doc, later, generation, io } = setup({ openFails: true });
  await assert.rejects(moveToSavedGeneration(doc, previous, generation, io), /bad file/u);
  assert.equal(doc._rangeSource, previous);
  assert.equal(doc.pdfDoc, oldPdf);
  assert.equal(later.length, 0);
  assert.deepEqual(calls, ['open pdf.js http://ocudoc.localhost/read-2.pdf', 'end new']);
});

test('a saved file with another page count is not taken', async () => {
  const { calls, previous, oldPdf, doc, generation, io } = setup({ numPages: 11 });
  await assert.rejects(moveToSavedGeneration(doc, previous, generation, io), /changed/u);
  assert.equal(doc._rangeSource, previous);
  assert.equal(doc.pdfDoc, oldPdf);
  assert.ok(calls.includes('destroy new pdf.js') && calls.includes('end new'));
});
