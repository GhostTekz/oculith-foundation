// One PDF.js getTextContent() answer per page, shared by the readers of a
// page that is just opened: the text layer and the drawing-scale detection.
//
// On a dense drawing the call parses the whole content stream in the PDF.js
// worker, a second or more, and that worker answers nothing else meanwhile
// (the next sheet's getPage, the markups' getAnnotations). Two readers of the
// same page used to ask twice.
//
// The answer depends only on the opened file, so it is kept per PDF.js
// document (a reopened or reloaded file is a new document) and per page, for
// the last few pages only. Callers must not change what they get.

const MAX_PAGES = 3;

// PDF.js document transport → Map(page index → read of the page), in the
// order of last use.
const perDocument = new WeakMap();

// A page may leave the three-entry cache before its text stream ends.
// Closing a range reader in the middle of that stream can strand PDF.js
// waiting for bytes from the reader it just cancelled.
const inProgress = new WeakMap();
export function pendingPageTextReads(pdfDoc) {
  return [...(inProgress.get(pdfDoc?._transport) || [])];
}

function cacheOf(page) {
  const key = page?._transport;
  if (!key) return null;
  let cache = perDocument.get(key);
  if (!cache) { cache = new Map(); perDocument.set(key, cache); }
  return cache;
}

// PDF.js's own getTextContent(), read from the same stream, with a cancel:
// the same items, styles and language in the same order.
function cancellableRead(page) {
  if (typeof page.streamTextContent !== 'function' || page._transport?._htmlForXfa) {
    return { promise: page.getTextContent(), cancel: () => {} };
  }
  const reader = page.streamTextContent().getReader();
  let cancelled = false;
  const promise = (async () => {
    const textContent = { items: [], styles: Object.create(null), lang: null };
    for (;;) {
      const { value, done } = await reader.read();
      if (cancelled) throw new DOMException('Text read dropped', 'AbortError');
      if (done) return textContent;
      textContent.lang ??= value.lang;
      Object.assign(textContent.styles, value.styles);
      textContent.items.push(...value.items);
    }
  })();
  return {
    promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      reader.cancel(new DOMException('Text read dropped', 'AbortError')).catch(() => {});
    },
  };
}

/**
 * `page.getTextContent()` (default options), asked of PDF.js once per page.
 * With a `signal`, the reader may let go: once every reader that came with a
 * signal has aborted and no reader came without one, the PDF.js read is
 * cancelled (the worker stops at its next chunk of text) and forgotten.
 * @param {object} page  PDFPageProxy
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<object>}
 */
export function pageTextContent(page, { signal } = {}) {
  if (signal?.aborted) return Promise.reject(new DOMException('Text read dropped', 'AbortError'));
  const cache = cacheOf(page);
  if (!cache) return page.getTextContent();
  const index = page._pageIndex ?? (page.pageNumber - 1);
  let entry = cache.get(index);
  if (entry) {
    cache.delete(index);
    cache.set(index, entry);
  } else {
    const read = signal ? cancellableRead(page) : { promise: page.getTextContent(), cancel: () => {} };
    entry = { promise: read.promise, cancel: read.cancel, firm: false, holders: 0, settled: false };
    cache.set(index, entry);
    const pending = entry.promise;
    const transport = page._transport;
    let active = inProgress.get(transport);
    if (!active) inProgress.set(transport, active = new Set());
    active.add(pending);
    const done = () => { active.delete(pending); entry.settled = true; };
    pending.then(done, () => {
      done();
      // A failed read is asked again next time.
      if (cache.get(index) === entry) cache.delete(index);
    });
    while (cache.size > MAX_PAGES) cache.delete(cache.keys().next().value);
  }
  if (!signal) {
    entry.firm = true;
    return entry.promise;
  }
  entry.holders += 1;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      entry.holders -= 1;
      reject(new DOMException('Text read dropped', 'AbortError'));
      if (entry.holders === 0 && !entry.firm && !entry.settled) {
        entry.cancel();
        if (cache.get(index) === entry) cache.delete(index);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then((value) => {
      signal.removeEventListener('abort', onAbort);
      if (!signal.aborted) { entry.holders -= 1; resolve(value); }
    }, (error) => {
      signal.removeEventListener('abort', onAbort);
      if (!signal.aborted) { entry.holders -= 1; reject(error); }
    });
  });
}

/** Forget the page's read, so the next reader asks PDF.js again. */
export function forgetPageTextContent(page) {
  const cache = cacheOf(page);
  cache?.delete(page._pageIndex ?? (page.pageNumber - 1));
}
