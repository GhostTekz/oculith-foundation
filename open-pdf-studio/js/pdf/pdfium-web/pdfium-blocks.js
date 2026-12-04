// The PDFium worker's reader of a document by range (pdfium-web-worker.js
// openUrl): PDFium asks for many small pieces; they come from whole blocks.

// Blocks of a document read by range: BLOCK bytes each, the last MAX_BLOCKS
// kept (16 MB), so PDFium's many small reads cost few requests.
const BLOCK = 256 * 1024;
const MAX_BLOCKS = 64;

/** A reader of `url` (length bytes) in blocks: read(position, size) -> Uint8Array. */
export function blockReader(url, length, fetchRange) {
  const blocks = new Map(); // index -> Uint8Array, oldest first
  const block = (i) => {
    let b = blocks.get(i);
    if (b) { blocks.delete(i); blocks.set(i, b); return b; }
    const begin = i * BLOCK;
    const end = Math.min(length, begin + BLOCK);
    b = fetchRange(url, begin, end);
    blocks.set(i, b);
    while (blocks.size > MAX_BLOCKS) blocks.delete(blocks.keys().next().value);
    return b;
  };
  return (position, size) => {
    const out = new Uint8Array(size);
    let at = position;
    while (at < position + size) {
      const i = Math.floor(at / BLOCK);
      const b = block(i);
      const off = at - i * BLOCK;
      const n = Math.min(b.length - off, position + size - at);
      if (n <= 0) throw new Error(`block ${i} short`);
      out.set(b.subarray(off, off + n), at - position);
      at += n;
    }
    return out;
  };
}

