// Sheets already drawn by the PDFium web worker, kept so turning back to one,
// or on to the one drawn ahead, shows it at once instead of drawing it again.
//
// Plain pixel buffers, not canvases or ImageBitmaps: those stay in the
// WebView's own image cache after they are let go (pdfium-web-worker.js).
// Bounded in bytes, least recently used first out.

/** About six sheets fitted to a tablet's screen. */
export const SHEET_PIXELS_MAX_BYTES = 64 * 1024 * 1024;

export function createSheetPixels({ maxBytes = SHEET_PIXELS_MAX_BYTES } = {}) {
  const entries = new Map();
  let total = 0;
  const remove = (key) => {
    const entry = entries.get(key);
    if (!entry) return 0;
    entries.delete(key);
    total -= entry.rgba.byteLength;
    return entry.rgba.byteLength;
  };
  return {
    bytes: () => total,
    get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },
    /** `entry`: { rgba, width, height, source, page, rotation, plain }. */
    set(key, entry) {
      remove(key);
      if (entry.rgba.byteLength > maxBytes) return;
      entries.set(key, entry);
      total += entry.rgba.byteLength;
      while (total > maxBytes) remove(entries.keys().next().value);
    },
    /** The most recent sheet that matches, without marking it as used. */
    find(test) {
      let found = null;
      for (const entry of entries.values()) if (test(entry)) found = entry;
      return found;
    },
    dropSource(source) {
      for (const [key, entry] of [...entries]) if (entry.source === source) remove(key);
    },
    evictOldest() { return entries.size > 1 ? remove(entries.keys().next().value) : 0; },
  };
}
