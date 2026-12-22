// A large PDF read by byte range instead of whole at open.
//
// FileRangeSource holds one native handle on the file (file_range_open), so
// every range belongs to the version that was opened. PDF.js reads through
// it (rangeTransport), and the readers that need the whole file read it in
// chunks (readAll), never in one call that holds the page.
//
// The file written in place on disk fails the next read with
// file-changed-on-disk instead of mixing two versions. The editor's own save
// replaces the file: it hands the source the bytes it saved from (adopt),
// which then serves the opened version from memory and lets the handle go.
//
// Timings (perf.js): file.rangeRead per read, file.rangeReadMB with the
// megabytes of each read as its value (count x mean = total), and
// file.readAll per whole-file read.

import { invoke } from '../core/platform.js';
import { perfRecord } from '../core/perf.js';

export const CHANGED_ON_DISK = 'file-changed-on-disk';
// PDF.js asks in these units; one IPC call per run of missing chunks.
export const RANGE_CHUNK_BYTES = 512 * 1024;
// One whole-file read goes in calls of this size.
export const READ_ALL_CHUNK_BYTES = 8 * 1024 * 1024;
// The longest single read call (the native side refuses more than 64 MB).
const MAX_CALL_BYTES = 32 * 1024 * 1024;

const failureListeners = new Set();

/** `fn(source, error)` when a source first fails because the file changed. */
export function onRangeSourceFailed(fn) {
  failureListeners.add(fn);
  return () => failureListeners.delete(fn);
}

export class FileRangeSource {
  /** Open `path` for range reads (inside the filesystem scope). */
  static async open(path) {
    const { id, length } = await invoke('file_range_open', { path });
    return new FileRangeSource(path, id, length);
  }

  constructor(path, id, length) {
    this.path = path;
    this.id = id;
    this.length = length;
    this.memory = null;  // the opened version, after adopt()
    this.failed = null;  // the error once the file changed on disk
  }

  /** Bytes [begin, end) of the opened version: a Uint8Array the caller owns. */
  async read(begin, end) {
    if (this.memory) return this.memory.slice(begin, end);
    // PDF.js joins neighbouring missing chunks into one request: a long one
    // (a large image) goes in calls the native side accepts.
    if (end - begin > MAX_CALL_BYTES) {
      const out = new Uint8Array(end - begin);
      for (let at = begin; at < end; at += MAX_CALL_BYTES) {
        const stop = Math.min(end, at + MAX_CALL_BYTES);
        out.set(await this.read(at, stop), at - begin);
      }
      return out;
    }
    if (this.failed) throw this.failed;
    if (this.id == null) throw new Error('The file range source is closed');
    const t0 = performance.now();
    let data;
    try {
      data = await invoke('file_range_read', { id: this.id, begin, end });
    } catch (e) {
      // adopt() during the read: memory has the same version.
      if (this.memory) return this.memory.slice(begin, end);
      const message = String(e?.message ?? e);
      if (message.includes(CHANGED_ON_DISK)) this.fail();
      throw this.failed || new Error(message);
    }
    perfRecord('file.rangeRead', performance.now() - t0);
    perfRecord('file.rangeReadMB', (end - begin) / (1024 * 1024));
    return data instanceof Uint8Array ? data : new Uint8Array(data);
  }

  /** The whole opened version, read in chunks so no single call holds the page. */
  async readAll() {
    if (this.memory) return this.memory.slice();
    const t0 = performance.now();
    const out = new Uint8Array(this.length);
    for (const [begin, end] of chunkRanges(this.length, READ_ALL_CHUNK_BYTES)) {
      out.set(await this.read(begin, end), begin);
    }
    perfRecord('file.readAll', performance.now() - t0);
    return out;
  }

  /**
   * `bytes` is this version (the saver read it through readAll): serve it
   * from memory and release the handle, so the file can be replaced.
   */
  async adopt(bytes) {
    if (!bytes || bytes.length !== this.length) return false;
    this.memory = bytes;
    await this.close();
    return true;
  }

  fail() {
    if (this.failed) return;
    this.failed = new Error(`${CHANGED_ON_DISK}: ${this.path}`);
    this.failed.code = CHANGED_ON_DISK;
    for (const fn of failureListeners) {
      try { fn(this, this.failed); } catch { /* a listener's own error */ }
    }
  }

  /** Release the native handle. A source with adopted bytes still reads. */
  async close() {
    const id = this.id;
    this.id = null;
    if (id == null) return;
    try { await invoke('file_range_close', { id }); } catch { /* already gone */ }
  }
}

/** [begin, end) pairs covering `length` bytes in steps of `size`. */
export function chunkRanges(length, size) {
  const out = [];
  for (let begin = 0; begin < length; begin += size) out.push([begin, Math.min(length, begin + size)]);
  return out;
}

/**
 * Bytes [begin, end) of `source`. A source that answers at most
 * `largestRead` bytes per read (a tablet's staged copy: 64 MB) is read in
 * calls of at most MAX_CALL_BYTES (and `largestRead`) into one buffer; any
 * other source in one call, as it always was (FileRangeSource splits a
 * long read itself).
 */
export async function readInCalls(source, begin, end) {
  const largest = Number(source.largestRead) || Infinity;
  if (end - begin <= largest) return source.read(begin, end);
  const step = Math.min(MAX_CALL_BYTES, largest);
  const out = new Uint8Array(end - begin);
  for (let at = begin; at < end; at += step) {
    const stop = Math.min(end, at + step);
    const part = await source.read(at, stop);
    if (part.length !== stop - at) throw new Error(`read ${at}-${stop}: ${part.length} bytes`);
    out.set(part, at - begin);
  }
  return out;
}

/** The error of a PDF.js range request refused for its length. */
export class RangeRequestTooLong extends Error {
  constructor(bytes, most) {
    super(`a single read of ${bytes} bytes is more than the ${most} this device reads at once`);
    this.bytes = bytes;
    this.most = most;
  }
}

// An answer PDF.js cannot take. PDF.js hands the answer's buffer to the
// request's reader, which copies it; this one is a stand-in whose copy
// throws REFUSED_MARK. The request then fails, and the operation that asked
// for the range (a sheet's text, a render) rejects with that mark instead of
// waiting for ever (a range transport has no way to fail a request).
// range-big-object.test.mjs holds this to the PDF.js in use.
export const REFUSED_MARK = 'range-refused-on-this-device';
function failedAnswer(error, mark = REFUSED_MARK) {
  const standIn = Object.create(ArrayBuffer.prototype);
  Object.defineProperty(standIn, 'byteLength', { value: 0 });
  Object.defineProperty(standIn, 'length', { get() { throw new Error(`${mark}: ${error.message ?? error}`); } });
  const view = new Uint8Array(0);
  Object.defineProperty(view, 'buffer', { value: standIn });
  return view;
}

/**
 * A PDFDataRangeTransport (of `pdfjsLib`) that reads from `source`. PDF.js
 * asks for a whole stream at once (an image a sheet draws); a long request
 * is read in calls of at most MAX_CALL_BYTES. A source with
 * `largestRequest` refuses a longer one: PDF.js's request then fails (it is
 * not left waiting) and `onTooLong(error)` is told.
 */
export function createRangeTransport(pdfjsLib, source, initialData = null, { onTooLong = null } = {}) {
  class SourceTransport extends pdfjsLib.PDFDataRangeTransport {
    requestDataRange(begin, end) {
      const most = Number(source.largestRequest) || Infinity;
      if (end - begin > most) {
        const error = new RangeRequestTooLong(end - begin, most);
        // Kept on the source: PDF.js never asks for this range again, and
        // every read that needs it fails at once (refused-ranges.js).
        (source.refusedRanges ||= []).push([begin, end]);
        console.error(`[file-range] read ${begin}-${end} refused: ${error.message}`);
        try { onTooLong?.(error); } catch { /* the message is best effort */ }
        // After this call: PDF.js registers the request's reader before it asks.
        queueMicrotask(() => {
          if (this.aborted) return;
          try { this.onDataRange(begin, failedAnswer(error)); } catch { /* the reader was cancelled meanwhile */ }
        });
        return;
      }
      readInCalls(source, begin, end).then((chunk) => {
        if (this.aborted) return;
        try { this.onDataRange(begin, chunk); } catch { /* the reader was cancelled meanwhile */ }
      }, (e) => {
        if (this.aborted) return;
        console.error(`[file-range] read ${begin}-${end} failed:`, e?.message ?? e);
        // A failed read must settle the request too. During open the
        // loader can reject the whole task and dispose of its worker.
        // Later, fail just this read without reporting a size refusal.
        if (this.onOpenError) this.onOpenError(e);
        else {
          try { this.onDataRange(begin, failedAnswer(e, 'range-read-failed')); } catch { /* cancelled meanwhile */ }
        }
      });
    }
    abort() { this.aborted = true; }
  }
  return new SourceTransport(source.length, initialData);
}
