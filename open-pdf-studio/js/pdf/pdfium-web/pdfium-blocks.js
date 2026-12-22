// The PDFium worker's reader of a document by range (pdfium-web-worker.js
// openUrl): PDFium asks for many small pieces; they come from whole blocks.

// Blocks of a document read by range: BLOCK bytes each, the last MAX_BLOCKS
// kept (16 MB), so PDFium's many small reads cost few requests.
const BLOCK = 256 * 1024;
const MAX_BLOCKS = 64;
// One image stream can be a single multi-megabyte PDFium read. Batch the
// missing blocks it actually needs into bounded requests to the WebView.
const MAX_BATCH = 8;

/** Read a range of a staged PDF, optionally straight into PDFium's buffer. */
export function blockReader(url, length, fetchRange) {
  const blocks = new Map(); // index -> Uint8Array, oldest first
  const block = (i, stop) => {
    const cached = blocks.get(i);
    if (cached) { blocks.delete(i); blocks.set(i, cached); return cached; }
    const begin = i * BLOCK;
    let count = 1;
    while (count < MAX_BATCH && begin + (count + 1) * BLOCK <= stop && !blocks.has(i + count)) count++;
    const end = Math.min(length, begin + count * BLOCK);
    const bytes = fetchRange(url, begin, end);
    if (bytes.length !== end - begin) throw new Error(`block ${i} short`);
    // Independent buffers: keeping one hot block must not pin its batch.
    for (let j = 0; j < count; j++) {
      blocks.set(i + j, count === 1 ? bytes : bytes.slice(j * BLOCK, (j + 1) * BLOCK));
      if (blocks.size > MAX_BLOCKS) blocks.delete(blocks.keys().next().value);
    }
    return blocks.get(i);
  };
  return (position, size, out = new Uint8Array(size)) => {
    const stop = position + size;
    if (!Number.isSafeInteger(position) || position < 0 || stop > length || out.length !== size) throw new Error('invalid range');
    let at = position;
    while (at < stop) {
      const i = Math.floor(at / BLOCK);
      const b = block(i, stop);
      const off = at - i * BLOCK;
      const n = Math.min(b.length - off, stop - at);
      out.set(b.subarray(off, off + n), at - position);
      at += n;
    }
    return out;
  };
}
