// A document on Android read by range from its staged copy.
//
// DocumentPlugin.readBegin copies the content:// document into the app cache
// once (a content provider gives no random access); the page then reads
// byte ranges of that copy over the ocudoc scheme (mobile_document.rs,
// `Range: bytes=a-b`). PDF.js asks for what a page needs (rangeTransport)
// and the PDFium worker reads blocks itself (url), so a 100 MB drawing set
// is not held in memory three or four times. Same interface as
// FileRangeSource (file-range.js): read, readAll, adopt, close.

import { perfRecord } from '../core/perf.js';
import { chunkRanges, READ_ALL_CHUNK_BYTES } from './file-range.js';

export const STAGED_ORIGIN = 'http://ocudoc.localhost/';

/** The ocudoc URL of a staged file name. */
export function stagedUrl(file) {
  return `${STAGED_ORIGIN}${encodeURIComponent(file)}`;
}

export class StagedRangeSource {
  /**
   * @param {object} o
   * @param {string} o.path   the document's content:// URI
   * @param {string} o.file   the staged file's name (readBegin)
   * @param {number} o.size   its length
   * @param {() => Promise<void>} o.end  ends the staged read (readEnd: deletes the copy)
   * @param {string} [o.token]  the staged read's token (a save by range appends to it)
   * @param {typeof fetch} [o.fetchImpl]
   */
  constructor({ path, file, size, end, token = undefined, fetchImpl = (...a) => fetch(...a) }) {
    this.path = path;
    this.token = token;
    this.url = stagedUrl(file);
    this.length = size;
    this.memory = null;
    this.failed = null;
    this._end = end;
    this._fetch = fetchImpl;
    this._open = true;
  }

  /** Bytes [begin, end) as a Uint8Array the caller owns. */
  async read(begin, end) {
    if (this.memory) return this.memory.slice(begin, end);
    if (!this._open) throw new Error('The staged document is closed');
    const t0 = performance.now();
    // The range in the query, not a Range header: a header makes the WebView
    // preflight this cross-origin request, and the preflight fails.
    const res = await this._fetch(`${this.url}?range=${begin}-${end - 1}`, { cache: 'no-store' });
    if (res.status !== 206 && res.status !== 200) throw new Error(`staged read ${begin}-${end}: HTTP ${res.status}`);
    let bytes = new Uint8Array(await res.arrayBuffer());
    // A server without ranges sends it all: take the asked part.
    if (res.status === 200 && bytes.length === this.length) bytes = bytes.slice(begin, end);
    if (bytes.length !== end - begin) throw new Error(`staged read ${begin}-${end}: ${bytes.length} bytes`);
    perfRecord('file.rangeRead', performance.now() - t0);
    return bytes;
  }

  /** The whole document (a save or an export needs it), in chunks. */
  async readAll() {
    if (this.memory) return this.memory.slice();
    const out = new Uint8Array(this.length);
    for (const [b, e] of chunkRanges(this.length, READ_ALL_CHUNK_BYTES)) out.set(await this.read(b, e), b);
    return out;
  }

  /** The saver read this version whole: serve it from memory from now on. */
  async adopt(bytes) {
    if (!bytes || bytes.length !== this.length) return false;
    this.memory = bytes;
    return true;
  }

  fail() {}

  /** Ends the staged read: the cached copy goes. */
  async close() {
    if (!this._open) return;
    this._open = false;
    try { await this._end?.(); } catch { /* already gone */ }
  }
}
