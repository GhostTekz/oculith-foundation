import { AnnotationMode, version } from 'pdfjs-dist';

// PDF.js 6.3.289, PDFPageProxy.getOperatorList and _pumpOperatorList.
// The public API retains the entire list. For a drawing-only edge pass we
// can consume the same worker batches once, without touching the display
// cache. Keep the private request protocol here. A library upgrade takes
// the public path until its worker contract has been checked again.
function edgeReader(page, { keepObjects = false, annotationMode = AnnotationMode.DISABLE } = {}) {
  const t = page._transport;
  if (version !== '6.3.289' || typeof t?.messageHandler?.sendWithStream !== 'function' ||
      typeof t.getRenderingIntent !== 'function' || typeof t.pagesMapper?.getPageId !== 'function' ||
      !Number.isInteger(page._pageIndex) || !(page._intentStates instanceof Map)) return null;
  const { renderingIntent, cacheKey, annotationStorageSerializable, modifiedIds } =
    t.getRenderingIntent('display', annotationMode, null, false, true);
  // Reuse an existing public request. The displayed page number may have
  // changed after reordering, so resolve its original ID just as PDF.js does.
  if (page._intentStates.has(cacheKey)) return null;
  const pageId = t.pagesMapper.getPageId(page._pageIndex + 1);
  if (!Number.isInteger(pageId) || pageId < 1) return null;
  // PDF.js keeps the images and patterns the worker sends for a page only
  // while the page has a request of its own (its "obj" handler). A read that
  // keeps them registers an empty one under a key of its own: no list is
  // collected in it, and PDF.js does not clean the page up until the read
  // has ended (lastChunk). page.cleanup() then lets the objects go.
  let key = cacheKey, own = null;
  if (keepObjects) {
    key = `${cacheKey}|batches-${++objectReads}`;
    own = { renderTasks: new Set(), operatorList: { fnArray: [], argsArray: [], lastChunk: false, separateAnnots: null }, streamReader: null };
    page._intentStates.set(key, own);
  }
  let stream;
  try {
    stream = t.messageHandler.sendWithStream('GetOperatorList', {
      pageId: pageId - 1, pageIndex: page._pageIndex, intent: renderingIntent, cacheKey: key,
      annotationStorage: annotationStorageSerializable.map, modifiedIds,
    }, undefined, annotationStorageSerializable.transfer).getReader();
  } catch (error) {
    if (own) page._intentStates.delete(key);
    throw error;
  }
  return {
    stream,
    ended: () => { if (own) own.operatorList.lastChunk = true; },
    kept: () => !own || page._intentStates.get(key) === own,
  };
}

let objectReads = 0;

export async function* geometryBatches(page, options, checkActive) {
  const wholeDrawing = options.edgesOnly && options.withoutAnnotations && !options.region;
  // A second consumer can use these exact batches and their page objects.
  // No tee or queue: finish both consumers before asking for more operators.
  const observer = wholeDrawing && !options.reader && options.observeDrawing?.(page);
  if (observer) {
    const drawing = drawingOperators(page, { signal: options.signal });
    for await (const batch of drawing.batches) {
      checkActive();
      observer.add(batch);
      yield batch;
    }
    checkActive();
    observer.complete(drawing.kept);
    return;
  }
  const read = wholeDrawing && edgeReader(page);
  if (!read) {
    const list = await page.getOperatorList(options.withoutAnnotations ? { annotationMode: AnnotationMode.DISABLE } : undefined);
    if (options.reader) page.cleanup();
    checkActive();
    yield list;
    return;
  }
  try {
    yield* streamedBatches(page, read.stream, options, checkActive);
  } finally {
    if (options.reader) page.cleanup();
  }
}

async function* streamedBatches(page, stream, options, checkActive) {
  let ended = false;
  // A destroyed worker can leave a pending read with no sender. Check for
  // teardown while blocked, with no time limit on a live document.
  const cancel = () => { stream.cancel(new Error('Geometry read stopped')).catch(() => {}); };
  const watch = setInterval(() => {
    if (page.destroyed || page._transport.destroyed) cancel();
  }, 250);
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    let last = false;
    for (;;) {
      checkActive();
      const { done, value } = await stream.read();
      checkActive();
      if (page.destroyed || page._transport.destroyed) throw new DOMException('Page closed', 'AbortError');
      if (done) {
        ended = true;
        if (!last) throw new Error('Drawing ended before its final operator batch');
        return;
      }
      // Discard a failed read as a whole. Retrying halfway through would
      // append repeated geometry to an already populated builder.
      if (last || !value || !Array.isArray(value.fnArray) || !Array.isArray(value.argsArray) ||
          value.length !== value.fnArray.length || value.length !== value.argsArray.length ||
          typeof value.lastChunk !== 'boolean') throw new Error('Invalid drawing operator batch');
      last = value.lastChunk;
      yield value;
    }
  } finally {
    clearInterval(watch);
    options.signal?.removeEventListener('abort', cancel);
    if (!ended) cancel();
    stream.releaseLock();
  }
}

/**
 * A page's drawing (markup appearances optional) as the worker's
 * operator batches, each `{ fnArray, argsArray, length, lastChunk }`, read
 * once and not collected: getOperatorList keeps the whole list with the
 * page, which for a sheet of a million line pieces is hundreds of MB. The
 * images and patterns it paints are kept with the page (page.objs) as after
 * getOperatorList, until page.cleanup(). `batches` yields them; `kept()`
 * says whether those objects are still with the page (false once it was
 * cleaned up). Where the private worker protocol is not known, or the list
 * was asked for already, the public list is the one batch.
 */
export function drawingOperators(page, { signal, includeAnnotations = false } = {}) {
  const annotationMode = includeAnnotations ? AnnotationMode.ENABLE : AnnotationMode.DISABLE;
  // Start only when consumed. A caller may abandon the read before the
  // first batch, in which case no request should block page cleanup.
  let kept = () => true;
  async function* batches() {
    signal?.throwIfAborted();
    const read = edgeReader(page, { keepObjects: true, annotationMode });
    if (!read) {
      const list = await page.getOperatorList({ annotationMode });
      signal?.throwIfAborted();
      // Keep only a weak identity check. The consumer may keep this
      // callback after PDF.js has evicted the full public list.
      const ref = new WeakRef(list);
      kept = () => {
        const current = ref.deref();
        if (!current || !(page._intentStates instanceof Map)) return false;
        for (const state of page._intentStates.values()) if (state.operatorList === current) return true;
        return false;
      };
      yield list;
      return;
    }
    kept = read.kept;
    try {
      yield* streamedBatches(page, read.stream, { signal }, () => signal?.throwIfAborted());
    } finally {
      read.ended();
    }
  }
  return { batches: batches(), kept: () => kept() };
}
