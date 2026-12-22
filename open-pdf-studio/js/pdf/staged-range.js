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

// The most one read of the staged copy answers (mobile_document.rs
// read_range): a longer range is read in parts (file-range.js readInCalls).
export const STAGED_READ_MAX_BYTES = 64 * 1024 * 1024;
// The longest range PDF.js may have at once on a tablet. PDF.js asks for a
// stream whole when it reads it (a sheet's text, a picture the sheet draws)
// and keeps it; a longer one is refused in words instead (createRangeTransport).
export const PDFJS_REQUEST_MAX_BYTES = 256 * 1024 * 1024;

/** The mark, in an error's message, of a staged copy that is gone for good. */
export const STAGED_COPY_GONE = 'staged-copy-gone';

/** Whether an error (or a refusal's text) says the staged copy is gone. */
export function stagedCopyGone(error) {
  return String(error?.message ?? error ?? '').includes(STAGED_COPY_GONE);
}

// After a failed try at staging the document again, the next read waits this
// long before it tries once more (every page read would start a new copy).
const RESTAGE_PAUSE_MS = 10000;

// PDF.js reads the page dictionaries in aligned blocks. The markup
// reader needs the same dictionaries immediately afterwards. Hold at
// most 12 MiB of those blocks just while the file is opening.
const OPEN_CHUNK_BYTES = 128 * 1024;
const OPEN_CHUNKS = 96;

export class StagedRangeSource {
  /**
   * @param {object} o
   * @param {string} o.path   the document's content:// URI
   * @param {string} o.file   the staged file's name (readBegin)
   * @param {number} o.size   its length
   * @param {() => Promise<void>} o.end  ends the staged read (readEnd: deletes the copy)
   * @param {string} [o.token]  the staged read's token (a save by range appends to it)
   * @param {() => Promise<{size:number}>} [o.again]  stages the document again under
   *   the same name when the copy is gone (DocumentPlugin.restage)
   * @param {(error: Error) => void} [o.onLost]  told once when the copy is gone and
   *   could not be made again
   * @param {typeof fetch} [o.fetchImpl]
   * @param {() => number} [o.now]
   */
  constructor({ path, file, size, end, token = undefined, again = null, onLost = null, fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
    this.path = path;
    this.token = token;
    this.url = stagedUrl(file);
    this.length = size;
    /** What one read answers at most; the longest range PDF.js may ask for. */
    this.largestRead = STAGED_READ_MAX_BYTES;
    this.largestRequest = PDFJS_REQUEST_MAX_BYTES;
    this.memory = null;
    this.failed = null;
    /** How often the copy was made again (the acceptance runs read it). */
    this.restaged = 0;
    this._end = end;
    this._again = again;
    this._onLost = onLost;
    this._fetch = fetchImpl;
    this._now = now;
    this._open = true;
    this._restaging = null;
    this._lost = null;
    this._lostAt = 0;
    this._told = false;
  }

  beginOpenReads() {
    this.openChunkSize = OPEN_CHUNK_BYTES;
    this._opening = new Map();
  }

  endOpenReads() {
    this._opening?.clear();
    this._opening = null;
    this.openChunkSize = null;
  }

  /**
   * Bytes [begin, end) as a Uint8Array the caller owns. When the staged copy
   * is gone (the system cleared it from under the open document), the
   * document is staged again and the read tried once more; when that cannot
   * be done the read fails with STAGED_COPY_GONE in its message.
   */
  async read(begin, end) {
    if (this.memory) return this.memory.slice(begin, end);
    if (!this._open) throw new Error('The staged document is closed');
    const opening = this._opening;
    const base = begin - (begin % OPEN_CHUNK_BYTES);
    const block = opening?.get(base);
    if (block && end <= base + block.length) return block.slice(begin - base, end - base);
    try {
      const bytes = await this._readOnce(begin, end);
      if (opening && this._opening === opening && opening.size < OPEN_CHUNKS && begin === base
          && end === Math.min(this.length, begin + OPEN_CHUNK_BYTES)) {
        // PDF.js transfers (detaches) the answer. Keep a private copy.
        opening.set(base, bytes.slice());
      }
      return bytes;
    } catch (e) {
      if (!e?.gone || !this._again) throw e;
      await this.stageAgain();
      if (!this._open) throw new Error('The staged document is closed');
      return this._readOnce(begin, end);
    }
  }

  /**
   * Stages the document again under the same name (one copy at a time,
   * whoever asks). Rejects with STAGED_COPY_GONE when it cannot be done, or
   * when the document is no longer the version that was opened.
   */
  stageAgain() {
    // A 404 after readEnd belongs to the closed tab. Do not copy the
    // file again or tell the user their open drawing needs recovery.
    if (!this._open) return Promise.reject(new Error('The staged document is closed'));
    this.endOpenReads();
    if (this._restaging) return this._restaging;
    if (this._lost && this._now() - this._lostAt < RESTAGE_PAUSE_MS) return Promise.reject(this._lost);
    this._restaging = (async () => {
      try {
        if (!this._again) throw new Error('no way to stage it again');
        const res = await this._again();
        if (!this._open) throw new Error('The staged document is closed');
        if (Number(res?.size) !== this.length) {
          throw new Error(`the document is now ${res?.size} bytes, not the ${this.length} that were opened`);
        }
        this._lost = null;
        if (res?.restaged !== false) {
          this.restaged += 1;
          console.warn(`[staged] the staged copy of the open document was gone; staged again (${this.length} bytes)`);
        }
      } catch (e) {
        if (!this._open) throw new Error('The staged document is closed');
        const lost = new Error(`${STAGED_COPY_GONE}: the working copy of the open document is gone and could not be made again (${e?.message ?? e})`);
        this._lost = lost;
        this._lostAt = this._now();
        if (!this._told) {
          this._told = true;
          try { this._onLost?.(lost); } catch { /* the message is best effort */ }
        }
        throw lost;
      } finally {
        this._restaging = null;
      }
    })();
    return this._restaging;
  }

  async _readOnce(begin, end) {
    const t0 = performance.now();
    // The range in the query, not a Range header: a header makes the WebView
    // preflight this cross-origin request, and the preflight fails.
    const res = await this._fetch(`${this.url}?range=${begin}-${end - 1}`, { cache: 'no-store' });
    if (res.status !== 206 && res.status !== 200) {
      const error = new Error(`staged read ${begin}-${end}: HTTP ${res.status}`);
      // 404: no such staged file. 416: a range the file does not have (an
      // older shell answers a missing file that way).
      error.gone = res.status === 404 || res.status === 416;
      throw error;
    }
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
    this.endOpenReads();
    this.memory = bytes;
    return true;
  }

  fail() {}

  /** Ends the staged read: the cached copy goes. */
  async close() {
    if (!this._open) return;
    this.endOpenReads();
    this._open = false;
    try { await this._end?.(); } catch { /* already gone */ }
  }
}
