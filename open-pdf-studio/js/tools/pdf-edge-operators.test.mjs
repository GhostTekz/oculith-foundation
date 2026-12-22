import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, rgb } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const { extractPageGeometry } = await import('./pdf-snap-extractor.js');

test('a full drawing-only edge read keeps the exact rotated pens and points without collecting the operator list', async () => {
  const source = await PDFDocument.create();
  source.addPage([500, 500]);
  const drawn = source.addPage([580, 510]);
  for (let i = 0; i < 1500; i++) {
    drawn.drawLine({ start: { x: i % 300, y: 50 }, end: { x: 300, y: i % 400 },
      thickness: 1 + i % 5, color: rgb((i % 3) / 2, 0, 0), dashArray: [2, 1 + i % 7] });
  }
  const task = pdfjs.getDocument({ data: await source.save(), verbosity: 0 });
  try {
    const pdfDoc = await task.promise;
    const page = await pdfDoc.getPage(2);
    let lists = 0;
    const buffered = { getViewport: opts => page.getViewport(opts), rotate: page.rotate,
      getOperatorList: opts => page.getOperatorList(opts), cleanup: () => page.cleanup() };
    const options = { document: { pdfDoc, pageRotations: { 2: 90 } }, isCurrent: () => true, edgesOnly: true, withoutAnnotations: true };
    const control = await extractPageGeometry(2, { ...options, reader: { getPage: () => buffered } });
    const original = page.getOperatorList.bind(page);
    page.getOperatorList = opts => { lists++; return original(opts); };
    const streamed = await extractPageGeometry(2, options);
    assert.equal(streamed.edges.length, 1500);
    assert.deepEqual(streamed, control);
    assert.equal(lists, 0);
    const repeated = await extractPageGeometry(2, { ...options, withoutAnnotations: false });
    assert.deepEqual(repeated, control);
    assert.equal(lists, 1);
  } finally {
    await task.destroy();
  }
});

const { geometryBatches } = await import('./pdf-edge-operators.js');
const ownEdges = { edgesOnly: true, withoutAnnotations: true };
const first = { fnArray: [1], argsArray: [null], length: 1, lastChunk: false };

function workerPage(chunks, { close = true } = {}) {
  const events = [];
  const page = {
    _pageIndex: 2,
    _intentStates: new Map(),
    _transport: {
      pagesMapper: { getPageId: num => num === 3 ? 7 : 1 },
      getRenderingIntent(...args) {
        assert.deepEqual(args, ['display', pdfjs.AnnotationMode.DISABLE, null, false, true]);
        return { renderingIntent: 7, cacheKey: 'edges', annotationStorageSerializable: {} };
      },
      messageHandler: { sendWithStream(action, params) {
        assert.equal(action, 'GetOperatorList');
        assert.equal(params.pageIndex, 2);
        assert.equal(params.pageId, 6);
        return new ReadableStream({
          start(controller) {
            events.push('read');
            for (const chunk of chunks) controller.enqueue(chunk);
            if (close) controller.close();
          },
          cancel() { events.push('cancel'); },
        });
      } },
    },
    async getOperatorList() { events.push('buffered'); return first; },
    cleanup() { events.push('cleanup'); },
  };
  return { page, events };
}

test('a missing last batch or mismatched argument list rejects the whole read, with no replay', async () => {
  for (const chunks of [[first], [{ ...first, argsArray: [] }], [{ ...first, lastChunk: true }, first]]) {
    const { page, events } = workerPage(chunks);
    await assert.rejects(async () => {
      for await (const batch of geometryBatches(page, ownEdges, () => {})) assert.equal(batch.length, 1);
    }, /before its final|Invalid drawing/);
    assert.deepEqual(events, ['read']);
  }
});

test('an active buffered request or a regional read keeps its normal cache', async () => {
  const { page, events } = workerPage([]);
  for await (const b of geometryBatches(page, { ...ownEdges, region: {} }, () => {})) assert.equal(b, first);
  page._intentStates.set('edges', {});
  for await (const b of geometryBatches(page, ownEdges, () => {})) assert.equal(b, first);
  assert.deepEqual(events, ['buffered', 'buffered']);
});

test('Stop cancels a pending worker read and frees a private reader exactly once', async () => {
  const { page, events } = workerPage([first], { close: false });
  const stop = new AbortController();
  const batches = geometryBatches(page, { ...ownEdges, reader: {}, signal: stop.signal }, () => stop.signal.throwIfAborted());
  assert.equal((await batches.next()).value, first);
  const pending = batches.next();
  stop.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(events, ['read', 'cancel', 'cleanup']);
});

test('closing the document while its worker is silent ends the read', async () => {
  const { page, events } = workerPage([], { close: false });
  const pending = geometryBatches(page, ownEdges, () => {}).next();
  page._transport.destroyed = true;
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(events, ['read', 'cancel']);
});

const { drawingOperators } = await import('./pdf-edge-operators.js');

// A page with a small picture (an 8 x 8 PNG) under many lines.
async function picturePage() {
  const { deflateSync, crc32 } = await import('node:zlib');
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(8, 0); head.writeUInt32BE(8, 4); head[8] = 8; head[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.alloc(8 * 25, 200))), chunk('IEND', Buffer.alloc(0))]);
  const source = await PDFDocument.create();
  const picture = await source.embedPng(png);
  const page = source.addPage([400, 300]);
  page.drawImage(picture, { x: 20, y: 20, width: 200, height: 150 });
  for (let i = 0; i < 800; i++) page.drawLine({ start: { x: 0, y: i % 300 }, end: { x: 400, y: (i * 7) % 300 }, thickness: 0.2, color: rgb(0, 0, 0) });
  return source.save();
}

test('the drawing operators are read in batches without a kept list, its pictures kept with the page until it is cleaned up', async () => {
  const task = pdfjs.getDocument({ data: await picturePage(), verbosity: 0 });
  try {
    const pdfDoc = await task.promise;
    const page = await pdfDoc.getPage(1);
    const read = drawingOperators(page);
    const fns = [], images = [];
    for await (const batch of read.batches) {
      for (let i = 0; i < batch.length; i++) {
        fns.push(batch.fnArray[i]);
        if (batch.fnArray[i] === pdfjs.OPS.paintImageXObject) images.push(batch.argsArray[i][0]);
      }
    }
    // No operator list is collected with the page, and its picture is kept.
    for (const state of page._intentStates.values()) assert.equal(state.operatorList.fnArray.length, 0);
    assert.equal(images.length, 1);
    await new Promise((resolve) => page.objs.get(images[0], resolve));
    assert.ok(page.objs.has(images[0]));
    assert.equal(read.kept(), true);
    // The same operators as the list PDF.js keeps (a second document, so this one stays unread).
    const other = pdfjs.getDocument({ data: await picturePage(), verbosity: 0 });
    try {
      const control = await (await (await other.promise).getPage(1)).getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
      assert.deepEqual(fns, control.fnArray);
    } finally {
      await other.destroy();
    }
    // Cleaned up, the page lets its picture go.
    assert.equal(page.cleanup(), true);
    assert.equal(page.objs.has(images[0]), false);
    assert.equal(read.kept(), false);
  } finally {
    await task.destroy();
  }
});

test('a page whose list was asked for already is read from that list', async () => {
  const task = pdfjs.getDocument({ data: await picturePage(), verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const list = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
    const read = drawingOperators(page);
    const batches = [];
    for await (const batch of read.batches) batches.push(batch);
    assert.deepEqual(batches, [list]);
    assert.equal(read.kept(), true);
    page.cleanup();
    assert.equal(read.kept(), false);
  } finally {
    await task.destroy();
  }
});

test('an unopened, aborted or failed picture stream cannot pin a page', async () => {
  const { page, events } = workerPage([]);
  const stop = new AbortController();
  const read = drawingOperators(page, { signal: stop.signal });
  assert.equal(page._intentStates.size, 0);
  stop.abort();
  await assert.rejects(read.batches.next(), { name: 'AbortError' });
  assert.deepEqual(events, []);
  page._transport.messageHandler.sendWithStream = () => { throw new Error('worker gone'); };
  await assert.rejects(drawingOperators(page).batches.next(), /worker gone/);
  assert.equal(page._intentStates.size, 0);
});

test('a public-only reader preserves the requested annotation mode without assuming private storage', async () => {
  const modes = [];
  const page = { getOperatorList: async ({ annotationMode }) => { modes.push(annotationMode); return first; } };
  for (const includeAnnotations of [false, true]) {
    const read = drawingOperators(page, { includeAnnotations });
    for await (const batch of read.batches) assert.equal(batch, first);
    assert.equal(read.kept(), false, 'a reader without observable cleanup must be queried again');
  }
  assert.deepEqual(modes, [pdfjs.AnnotationMode.DISABLE, pdfjs.AnnotationMode.ENABLE]);
});

test('an observer reads the same drawing batches in lockstep and publishes only while objects are live', async () => {
  const last = { ...first, lastChunk: true };
  const { page, events } = workerPage([first, last]);
  let kept, seen;
  const observeDrawing = source => {
    assert.equal(source, page);
    return {
      add(batch) { events.push('add'); seen = batch; },
      complete(check) { events.push('complete'); kept = check; },
    };
  };
  for await (const batch of geometryBatches(page, { ...ownEdges, observeDrawing }, () => {})) {
    assert.equal(seen, batch);
    events.push('edges');
  }
  assert.deepEqual(events, ['read', 'add', 'edges', 'add', 'edges', 'complete']);
  assert.ok(kept());
  assert.equal(page._intentStates.size, 1);
  const { operatorList } = [...page._intentStates.values()][0];
  assert.equal(operatorList.lastChunk, true);
  assert.deepEqual(operatorList.fnArray, []);
  page._intentStates.clear();
  assert.ok(!kept());
});

test('an incomplete, cancelled or abandoned drawing cannot publish a partial observation', async () => {
  for (const stop of ['broken', 'abort', 'break']) {
    const { page } = workerPage([first]);
    const signal = new AbortController();
    let published = false;
    const observeDrawing = () => ({ add() {}, complete() { published = true; } });
    const read = geometryBatches(page, { ...ownEdges, observeDrawing, signal: signal.signal }, () => {});
    assert.equal((await read.next()).value, first);
    if (stop === 'break') await read.return();
    else if (stop === 'broken') await assert.rejects(read.next(), /before its final/);
    else {
      signal.abort();
      await assert.rejects(read.next(), { name: 'AbortError' });
    }
    assert.equal(published, false);
    assert.equal([...page._intentStates.values()][0].operatorList.lastChunk, true);
  }
});

test('partial reads, private readers and markup reads never observe the main drawing', async () => {
  for (const change of [{ region: {} }, { reader: {} }, { withoutAnnotations: false }, { edgesOnly: false }]) {
    const { page } = workerPage([{ ...first, lastChunk: true }]);
    const options = { ...ownEdges, ...change, observeDrawing: () => assert.fail('wrong source') };
    for await (const batch of geometryBatches(page, options, () => {})) assert.equal(batch.length, 1);
  }
});
