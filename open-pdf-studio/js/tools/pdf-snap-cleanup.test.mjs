// After a page's whole snap geometry is kept, PDF.js must not hold the
// page's operator list for it: on a dense sheet that list is hundreds of
// megabytes. A tap while the whole read is on its way starts a region read;
// when that read asked for the list after the whole read let it go, PDF.js
// fetched a new one and kept it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const X = await import('./pdf-snap-extractor.js');
const { state } = await import('../core/state.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const { PDFDocument, rgb } = await import('pdf-lib');

async function openSheet(lines) {
  const pdf = await PDFDocument.create();
  const p = pdf.addPage([800, 600]);
  for (let i = 0; i < lines; i++) p.drawLine({ start: { x: (i * 7) % 790, y: (i * 13) % 590 }, end: { x: ((i * 7) % 790) + 5, y: ((i * 13) % 590) + 3 }, thickness: 1, color: rgb(0, 0, 0) });
  const task = pdfjs.getDocument({ data: (await pdf.save()).slice(), isEvalSupported: false, verbosity: 0 });
  const pdfDoc = await task.promise;
  state.documents = [{ id: `cleanup-${lines}`, filePath: null, pdfDoc, currentPage: 1, annotations: [], pageRotations: {}, textEdits: [] }];
  state.activeDocumentIndex = 0;
  X.clearPdfVectorCache();
  return { task, pdfDoc, page: await pdfDoc.getPage(1) };
}

const settle = async (page) => {
  for (let i = 0; i < 200 && !X.hasSnapGeometryAt(1, 0, 0, 1); i++) await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 50 && page._intentStates.size; i++) await new Promise((r) => setTimeout(r, 10));
};

test('taps until the whole read is kept: then PDF.js holds no operator list for the page', async () => {
  // Enough lines that the index is built in several slices, with pauses
  // between them: a tap lands while it is built, after the list was let go
  // in the code before (the reads it started fetched the list again).
  const { task, page } = await openSheet(30000);
  X.prefetchPdfVectorGeometry(1);
  const taps = [];
  for (let k = 0; k < 400 && !X.hasSnapGeometryAt(1, 0, 0, 1); k++) {
    taps.push(X.ensureSnapGeometryNear(1, 20 + (k * 37) % 760, 20 + (k * 53) % 560, 10, { budgetMs: 0 }));
    await new Promise((r) => setTimeout(r, 2));
  }
  await Promise.all(taps);
  await settle(page);
  assert.ok(X.hasSnapGeometryAt(1, 400, 300, 1), 'the whole geometry is kept');
  assert.equal(page._intentStates.size, 0, 'no operator list kept for the page');
  await task.destroy();
});

test('a tap after the whole read let the list go: no list is kept either', async () => {
  const { task, page } = await openSheet(6000);
  X.prefetchPdfVectorGeometry(1);
  await settle(page);
  assert.equal(await X.ensureSnapGeometryNear(1, 100, 100, 20, { budgetMs: 0 }), 'page');
  assert.equal(page._intentStates.size, 0);
  await task.destroy();
});

test('reading a sheet by range gets the same edges without asking for a full native parse', async () => {
  const { task } = await openSheet(24);
  const previous = window.__TAURI__;
  const commands = [];
  window.__TAURI__ = { core: { invoke: async (cmd) => { commands.push(cmd); return 'vector'; } } };
  try {
    const doc = state.documents[0];
    doc.filePath = '/ordinary.pdf';
    const { edges } = await X.extractPageGeometry(1, { edgesOnly: true });
    assert.equal(edges.length, 24);
    assert.deepEqual(commands, ['analyze_page_type']);
    doc.filePath = '/by-range.pdf';
    doc._rangeSource = {};
    const ranged = await X.extractPageGeometry(1, { edgesOnly: true });
    assert.deepEqual(ranged.edges, edges);
    assert.deepEqual(commands, ['analyze_page_type']);
  } finally {
    window.__TAURI__ = previous;
    await task.destroy();
  }
});

test('snap cleanup leaves the page intact until its other reader finishes', async () => {
  const { holdPage } = await import('../pdf/page-holds.js');
  const { task, pdfDoc, page } = await openSheet(5);
  const release = holdPage(pdfDoc, 1);
  try {
    await page.getOperatorList();
    assert.ok(page._intentStates.size);
    await X.extractPageGeometry(1);
    assert.ok(page._intentStates.size);
    assert.ok(release());
    await X.extractPageGeometry(1);
    assert.equal(page._intentStates.size, 0);
  } finally {
    release();
    await task.destroy();
  }
});
