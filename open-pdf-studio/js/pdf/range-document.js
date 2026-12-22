// A small PDF holding the objects the open-time pdf-lib reads look at, read
// from a file opened by range (file-range.js) instead of the whole file.
//
// The pdf-lib worker (pdf-lib-worker.js) reads the catalog fields, each
// page's markups and their appearances, and the document's own catalog
// entries. None of these look at what the pages draw: their content streams,
// their resources (fonts and images) and their thumbnails. On a drawing set
// those are nearly the whole file. readRangeDocument follows every reference
// from the trailer except a page's /Contents, /Resources and /Thumb (and a
// page tree node's inherited /Resources), reads only those objects by range,
// and writes them with their own object numbers into a new file of classic
// cross-reference form. pdf-lib reads that file as it would the whole one:
// the same objects under the same numbers, page tree complete, pages without
// their content.
//
// It answers null, and the caller reads the whole file as before, for a file
// it does not follow: encrypted, a stream with a filter other than
// FlateDecode where it must be unpacked (object and cross-reference
// streams), a length that does not hold, or a result over half the file.
//
// A file with optional content (PDF layers): one open-time reader walks page
// resources, to tell another program's markup layer from a drawing layer
// (saver/annotatie-lagen.js). The small document cannot answer that, so by
// default such a file is read whole too. A desktop open can opt in for
// layers the editor lists and identifies itself (allowOwnLayers).
// With `optionalContent` the reduced document is made
// all the same, for a set too large to parse whole; its reader must then be
// told that the pages' resources are not in it (zonderPaginaInhoud), and
// takes what it cannot tell for "not known".
//
// A save leaves out one more kind of object: a stream too long to read in
// one piece on a tablet (SAVE_READ_MAX_BYTES; an attached file, a scan in a
// markup's appearance, a page's private data). It is never read: the save
// does not need its bytes (the appended update writes only what changed,
// and the native side copies the rest of the file as it is), so it is
// treated as a page's content is: not in the small file, its references not
// followed, a lookup of it recorded by the save's guard.
//
// The open-time document of a set too large to parse whole on a tablet
// leaves such a stream out as well (`leaveOutOver`): without it the small
// document cannot be made, and then no markup of the set can be read at
// all. A markup the open-time reads would model without that stream (an
// attached file, an appearance that draws it) must not enter the model
// lacking it, so the result names the pages whose markups reach a left-out
// stream (leftOutPages, by object number); their markups stay in the file.

import { timeSlicer } from '../core/yield-to-main.js';

const WINDOW = 4096;          // first read of an object
const GAP = 16 * 1024;        // reads closer than this are joined
const MAX_DEPTH = 64;
const MAX_OBJECTS = 2_000_000;
const OBJECT_BATCH = 512;     // objects parsed at once
const OPEN_BATCHES = 8;       // on large tablet sets, join neighbouring reads across these batches
const OPEN_READ = 2 * 1024 * 1024; // longest joined read of their object headers
const MAX_SPAN_DEPTH = 8;     // forms within forms a page's spans follow
const SKIP_ON_PAGE = new Set(['Contents', 'Resources', 'Thumb']);
// From a markup: not back to its page (/P) or up to its parent (a popup's
// markup, a form field holding widgets of other pages).
const SKIP_FROM_MARKUP = new Set(['P', 'Parent']);
// The longest read a tablet's staged copy answers in one piece
// (mobile_document.rs read_range). A save leaves out a stream whose read
// would be longer: exactly the streams whose read failed before.
export const SAVE_READ_MAX_BYTES = 64 * 1024 * 1024;

const latin1 = (bytes, a = 0, b = bytes.length) => {
  let s = '';
  for (let i = a; i < b; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(b, i + 8192)));
  return s;
};

const isSpace = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
const isDelim = (c) => c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d
  || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

class Truncated extends Error {}

function skipSpace(b, i) {
  while (i < b.length) {
    if (isSpace(b[i])) i++;
    else if (b[i] === 0x25) { while (i < b.length && b[i] !== 0x0a && b[i] !== 0x0d) i++; }
    else break;
  }
  if (i >= b.length) throw new Truncated();
  return i;
}

function readToken(b, i) {
  let j = i;
  while (j < b.length && !isSpace(b[j]) && !isDelim(b[j])) j++;
  if (j >= b.length) throw new Truncated();
  // Most keys, numbers and names are short. Avoid a temporary byte
  // view and argument array for every token of every markup.
  if (j - i <= 16) {
    let word = '';
    for (let at = i; at < j; at++) word += String.fromCharCode(b[at]);
    return [word, j];
  }
  return [latin1(b, i, j), j];
}

const isUint = (s) => /^\d+$/.test(s);

/**
 * One PDF value at `i` of `b`: { node, end }. Nodes: { t: 'dict', map },
 * { t: 'array', items }, { t: 'ref', n, g }, { t: 'name', v }, { t: 'num', v },
 * { t: 'other' }. Throws Truncated when `b` ends inside the value.
 */
export function parseValue(b, i, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error('nested too deep');
  i = skipSpace(b, i);
  const c = b[i];
  if (c === 0x3c && b[i + 1] === 0x3c) {
    const map = new Map();
    i += 2;
    for (;;) {
      i = skipSpace(b, i);
      if (b[i] === 0x3e && b[i + 1] === 0x3e) return { node: { t: 'dict', map }, end: i + 2 };
      if (b[i] !== 0x2f) throw new Error('dictionary key expected');
      const [key, next] = readToken(b, i + 1);
      const value = parseValue(b, next, depth + 1);
      map.set(key, value.node);
      i = value.end;
    }
  }
  if (c === 0x5b) {
    const items = [];
    i += 1;
    for (;;) {
      i = skipSpace(b, i);
      if (b[i] === 0x5d) return { node: { t: 'array', items }, end: i + 1 };
      const value = parseValue(b, i, depth + 1);
      items.push(value.node);
      i = value.end;
    }
  }
  if (c === 0x28) {
    const c0 = i;
    let open = 1;
    i += 1;
    while (open > 0) {
      if (i >= b.length) throw new Truncated();
      if (b[i] === 0x5c) i += 1;
      else if (b[i] === 0x28) open += 1;
      else if (b[i] === 0x29) open -= 1;
      i += 1;
    }
    return { node: { t: 'other', str: [c0, i] }, end: i };
  }
  if (c === 0x3c) {
    const close = b.indexOf(0x3e, i);
    if (close < 0) throw new Truncated();
    return { node: { t: 'other', str: [i, close + 1] }, end: close + 1 };
  }
  if (c === 0x2f) {
    const [v, end] = readToken(b, i + 1);
    return { node: { t: 'name', v }, end };
  }
  const [word, end] = readToken(b, i);
  if (!word) throw new Error(`unexpected byte ${c}`);
  if (isUint(word)) {
    // "N G R" is a reference.
    let j = skipSpace(b, end);
    const [gen, afterGen] = isDigit(b[j]) ? readToken(b, j) : ['', j];
    if (isUint(gen)) {
      j = skipSpace(b, afterGen);
      if (b[j] === 0x52 && (j + 1 >= b.length || isSpace(b[j + 1]) || isDelim(b[j + 1]))) {
        return { node: { t: 'ref', n: Number(word), g: Number(gen) }, end: j + 1 };
      }
    }
    return { node: { t: 'num', v: Number(word) }, end };
  }
  const n = Number(word);
  return { node: Number.isFinite(n) ? { t: 'num', v: n } : { t: 'other' }, end };
}

const isDigit = (c) => c >= 0x30 && c <= 0x39;

/** `N G obj` at `i`: { n, g, end } or null. */
function objectHeader(b, i) {
  i = skipSpace(b, i);
  const [n, a] = readToken(b, i);
  const [g, c] = readToken(b, skipSpace(b, a));
  const [kw, end] = readToken(b, skipSpace(b, c));
  if (!isUint(n) || !isUint(g) || kw !== 'obj') return null;
  return { n: Number(n), g: Number(g), end };
}

/** After a stream dictionary: the offset of the data, or -1 when no stream follows. */
function streamStart(b, i) {
  const j = skipSpace(b, i);
  if (latin1(b, j, Math.min(b.length, j + 6)) !== 'stream') return -1;
  let k = j + 6;
  if (k + 1 >= b.length) throw new Truncated();
  if (b[k] === 0x0d && b[k + 1] === 0x0a) k += 2;
  else if (b[k] === 0x0a || b[k] === 0x0d) k += 1;
  return k;
}

function refsOf(node, out, skip = null) {
  if (!node) return;
  if (node.t === 'ref') out.push(node);
  else if (node.t === 'array') for (const item of node.items) refsOf(item, out);
  else if (node.t === 'dict') for (const [key, value] of node.map) if (!skip?.has(key)) refsOf(value, out);
}

const typeOf = (dict) => (dict?.t === 'dict' && dict.map.get('Type')?.t === 'name' ? dict.map.get('Type').v : null);

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// PNG predictors (ISO 32000-2 §7.4.4.4) for a cross-reference stream.
function unpredict(data, parms) {
  const predictor = parms?.map.get('Predictor')?.v || 1;
  if (predictor < 10) {
    if (predictor !== 1) throw new Error('predictor');
    return data;
  }
  const columns = parms.map.get('Columns')?.v || 1;
  const row = columns + 1;
  const out = new Uint8Array(Math.floor(data.length / row) * columns);
  const prev = new Uint8Array(columns);
  for (let r = 0; r * row + row <= data.length; r++) {
    const type = data[r * row];
    const line = data.subarray(r * row + 1, r * row + row);
    const cur = out.subarray(r * columns, r * columns + columns);
    for (let x = 0; x < columns; x++) {
      const left = x > 0 ? cur[x - 1] : 0;
      const up = prev[x];
      const ul = x > 0 ? prev[x - 1] : 0;
      let v = line[x];
      if (type === 1) v += left;
      else if (type === 2) v += up;
      else if (type === 3) v += (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - ul;
        const pa = Math.abs(p - left); const pb = Math.abs(p - up); const pc = Math.abs(p - ul);
        v += pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
      } else if (type !== 0) throw new Error('predictor');
      cur[x] = v & 0xff;
    }
    prev.set(cur);
  }
  return out;
}

function onlyFlate(dict) {
  const filter = dict.map.get('Filter');
  if (!filter) return false;
  if (filter.t === 'name') return filter.v === 'FlateDecode';
  return filter.t === 'array' && filter.items.length === 1 && filter.items[0].v === 'FlateDecode';
}

const parmsOf = (dict) => {
  const p = dict.map.get('DecodeParms');
  return p?.t === 'array' ? p.items[0] : p;
};

class FileReader {
  constructor(source) {
    this.source = source;
    this.length = source.length;
    this.bytesRead = 0;
    this.reads = 0;
  }

  async read(begin, end) {
    end = Math.min(this.length, end);
    this.bytesRead += end - begin;
    this.reads += 1;
    return this.source.read(begin, end);
  }

  // Several [begin, end) ranges, joined where close: Map begin -> bytes from begin.
  async readMany(ranges, largest = Infinity) {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    const runs = [];
    for (const [a, b] of sorted) {
      const last = runs[runs.length - 1];
      if (last && a <= last.end + GAP && b - last.begin <= largest) last.end = Math.max(last.end, b);
      else runs.push({ begin: a, end: b, members: [] });
      runs[runs.length - 1].members.push([a, b]);
    }
    const out = new Map();
    await Promise.all(runs.map(async (run) => {
      const bytes = await this.read(run.begin, run.end);
      for (const [a, b] of run.members) out.set(a, bytes.subarray(a - run.begin, Math.min(bytes.length, b - run.begin)));
    }));
    return out;
  }
}

/**
 * The cross-reference entries (newest first wins; a free entry hides the
 * object from older sections) and the newest trailer, with what an appended
 * update needs: the last startxref, the newest section's kind ('table' for a
 * classic or hybrid section, 'stream') and its trailer bytes, the number of
 * sections on the /Prev chain, the largest /Size and the file's last byte.
 * A hybrid section's /XRefStm entries count as part of that section.
 */
async function crossReference(file) {
  const tail = await file.read(Math.max(0, file.length - 2048), file.length);
  const text = latin1(tail);
  const at = text.lastIndexOf('startxref');
  if (at < 0) return null;
  const m = /^startxref\s+(\d+)/.exec(text.slice(at));
  if (!m) return null;
  let entries = null; // Map n -> { offset, g } | { stream, index } | { free: true }
  let trailer = null;
  let newest = null;
  let revisions = 0;
  let size = 0;
  const seen = new Set();
  let offset = Number(m[1]);
  while (offset != null) {
    if (seen.has(offset) || offset >= file.length || seen.size > 4096) return null;
    seen.add(offset);
    const section = await xrefSection(file, offset);
    if (!section) return null;
    const own = section.entries;
    const stm = section.trailer.map.get('XRefStm');
    if (stm?.t === 'num' && section.kind === 'table') {
      if (seen.has(stm.v) || stm.v >= file.length) return null;
      seen.add(stm.v);
      const hybrid = await xrefSection(file, stm.v);
      if (!hybrid || hybrid.kind !== 'stream') return null;
      for (const [n, e] of hybrid.entries) if (!own.has(n) || own.get(n).free) own.set(n, e);
    }
    if (!entries) entries = own;
    else for (const [n, e] of own) if (!entries.has(n)) entries.set(n, e);
    if (!trailer) { trailer = section.trailer; newest = section; }
    revisions += 1;
    const s = section.trailer.map.get('Size');
    if (s?.t === 'num') size = Math.max(size, s.v);
    const prev = section.trailer.map.get('Prev');
    offset = prev?.t === 'num' ? prev.v : null;
    if (prev && prev.t !== 'num') return null;
  }
  if (!trailer) return null;
  return {
    entries: entries || new Map(), trailer, startxref: Number(m[1]), kind: newest.kind, trailerBytes: newest.trailerBytes,
    revisions, size, lastByte: tail[tail.length - 1],
  };
}

async function xrefSection(file, offset) {
  let size = 64 * 1024;
  for (;;) {
    const bytes = await file.read(offset, offset + size);
    try {
      return await parseXrefSection(file, bytes, offset);
    } catch (e) {
      if (!(e instanceof Truncated) || offset + size >= file.length) return null;
      size *= 4;
    }
  }
}

const FREE = Object.freeze({ free: true });

/** An unsigned integer at `i` of `b` (no sign, no fraction): [value, end] or null. */
function readUint(b, i) {
  let j = i;
  let v = 0;
  while (j < b.length && isDigit(b[j])) { v = v * 10 + (b[j] - 0x30); j++; }
  if (j >= b.length) throw new Truncated();
  if (j === i || j - i > 15 || (!isSpace(b[j]) && !isDelim(b[j]))) return null;
  return [v, j];
}

async function parseXrefSection(file, b, offset) {
  let i = skipSpace(b, 0);
  const entries = new Map(); // n -> entry, as crossReference keeps them
  if (latin1(b, i, i + 4) === 'xref') {
    i += 4;
    for (;;) {
      i = skipSpace(b, i);
      if (latin1(b, i, i + 7) === 'trailer') {
        const value = parseValue(b, i + 7);
        if (value.node.t !== 'dict') return null;
        return { entries, trailer: value.node, kind: 'table', trailerBytes: b.slice(i + 7, value.end) };
      }
      const start = readUint(b, i);
      const count = start && readUint(b, skipSpace(b, start[1]));
      if (!count) return null;
      i = count[1];
      for (let k = 0; k < count[0]; k++) {
        const off = readUint(b, skipSpace(b, i));
        const gen = off && readUint(b, skipSpace(b, off[1]));
        if (!gen) return null;
        const kindAt = skipSpace(b, gen[1]);
        const kind = b[kindAt];
        i = kindAt + 1;
        if (kind === 0x6e) entries.set(start[0] + k, { offset: off[0], g: gen[0] });
        else if (kind === 0x66) entries.set(start[0] + k, FREE);
        else return null;
      }
    }
  }
  // A cross-reference stream.
  const head = objectHeader(b, i);
  if (!head) return null;
  const { node: dict, end } = parseValue(b, head.end);
  if (dict.t !== 'dict' || typeOf(dict) !== 'XRef') return null;
  const data0 = streamStart(b, end);
  const length = dict.map.get('Length');
  if (data0 < 0 || length?.t !== 'num') return null;
  if (data0 + length.v > b.length) throw new Truncated();
  let data = b.subarray(data0, data0 + length.v);
  if (dict.map.get('Filter')) {
    if (!onlyFlate(dict)) return null;
    data = unpredict(await inflate(data), parmsOf(dict));
  }
  const w = dict.map.get('W')?.items?.map((x) => x.v);
  const sizeN = dict.map.get('Size')?.v;
  if (!w || w.length !== 3 || !Number.isInteger(sizeN)) return null;
  const index = dict.map.get('Index')?.items?.map((x) => x.v) || [0, sizeN];
  const rowLen = w[0] + w[1] + w[2];
  const field = (p, n, dflt) => {
    if (n === 0) return dflt;
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 256 + data[p + k];
    return v;
  };
  let p = 0;
  for (let s = 0; s + 1 < index.length; s += 2) {
    for (let k = 0; k < index[s + 1]; k++) {
      if (p + rowLen > data.length) return null;
      const type = field(p, w[0], 1);
      const f2 = field(p + w[0], w[1], 0);
      const f3 = field(p + w[0] + w[1], w[2], 0);
      p += rowLen;
      const n = index[s] + k;
      if (type === 1) entries.set(n, { offset: f2, g: f3 });
      else if (type === 2) entries.set(n, { stream: f2, index: f3 });
      else if (type === 0) entries.set(n, FREE);
    }
  }
  return { entries, trailer: dict, kind: 'stream', trailerBytes: b.slice(head.end, end) };
}

/**
 * Objects of `file` by number, read by range: getNode(n) the whole object
 * ({ node, raw, g }, a stream with its data), getDict(n) its value only (a
 * stream's dictionary without reading its data).
 */
function objectReader(file, entries, { leaveOutOver = Infinity, streamBudget = Infinity } = {}) {
  const objStms = new Map(); // n -> Promise<{ data, offsets }>
  // Object streams hold no streams; an object from one is copied as its text.
  const objectStream = (n) => {
    if (!objStms.has(n)) {
      objStms.set(n, (async () => {
        const e = entries.get(n);
        if (!e || e.offset == null) throw new Error('object stream not found');
        const obj = await readObject(e.offset, n);
        // Objects inside are needed: an object stream is never left out.
        if (obj.leftOut) throw new Error(`object stream ${n} of ${obj.span} bytes is too long to read in one piece`);
        if (!obj.stream) throw new Error('object stream filter');
        // Flate-compressed (with or without a predictor) or stored as is.
        let unpacked;
        if (!obj.dict.map.get('Filter')) unpacked = obj.data;
        else if (onlyFlate(obj.dict)) unpacked = unpredict(await inflate(obj.data), parmsOf(obj.dict));
        else throw new Error('object stream filter');
        // A word after the last object, so a number there is not read as cut off.
        const data = new Uint8Array(unpacked.length + 8);
        data.set(unpacked);
        data.set(new TextEncoder().encode(' endobj '), unpacked.length);
        const count = obj.dict.map.get('N')?.v;
        const first = obj.dict.map.get('First')?.v;
        const offsets = new Map();
        let i = 0;
        for (let k = 0; k < count; k++) {
          const a = parseValue(data, i); const b = parseValue(data, a.end);
          offsets.set(a.node.v, first + b.node.v);
          i = b.end;
        }
        return { data, offsets };
      })());
    }
    return objStms.get(n);
  };

  // A whole object at `offset`: { dict|node, stream, data, raw }. With
  // `dictOnly` a stream's data is not read.
  async function readObject(offset, n, first = null, dictOnly = false) {
    let bytes = first || await file.read(offset, offset + WINDOW);
    let size = bytes.length;
    for (;;) {
      try {
        const head = objectHeader(bytes, 0);
        if (!head || head.n !== n) throw new Error(`object ${n} not at its offset`);
        const value = parseValue(bytes, head.end);
        const data0 = value.node.t === 'dict' ? streamStart(bytes, value.end) : -1;
        if (data0 < 0) {
          return { node: value.node, raw: [bytes.subarray(0, value.end), '\nendobj\n'] };
        }
        if (dictOnly) return { node: value.node, dict: value.node, stream: true, data0 };
        let length = value.node.map.get('Length');
        if (length?.t === 'ref') length = (await getNode(length.n))?.node;
        if (length?.t !== 'num' || !(length.v >= 0)) throw new Error('stream length');
        const dataEnd = data0 + length.v;
        if (offset + dataEnd + 9 > file.length) throw new Error('stream past the end');
        if (dataEnd + 32 > bytes.length) {
          // Too long to read in one piece: left out, its data not read.
          const span = Math.min(file.length, offset + dataEnd + 32) - offset;
          if (span > leaveOutOver) return { node: value.node, dict: value.node, stream: true, leftOut: true, span };
          // An extract may reach many image streams in the same batch. Keep
          // the pending reads within its budget before allocating the bytes.
          streamBudget -= span;
          if (streamBudget < 0) throw new Refusal('too-large');
          bytes = await file.read(offset, offset + dataEnd + 32);
          size = bytes.length;
        }
        const after = latin1(bytes, dataEnd, Math.min(bytes.length, dataEnd + 32));
        if (!/^\s*endstream/.test(after)) throw new Error('stream length does not hold');
        const data = bytes.subarray(data0, dataEnd);
        return { node: value.node, dict: value.node, stream: true, data,
          raw: [bytes.subarray(0, dataEnd), '\nendstream\nendobj\n'] };
      } catch (e) {
        if (!(e instanceof Truncated) || offset + size >= file.length) throw e;
        size *= 4;
        bytes = await file.read(offset, offset + size);
      }
    }
  }

  const nodes = new Map(); // n -> Promise<{ node, raw, g }>
  function getNode(n, first = null) {
    if (!nodes.has(n)) {
      nodes.set(n, (async () => {
        const e = entries.get(n);
        if (!e || e.free) return null;
        if (e.offset != null) {
          const obj = await readObject(e.offset, n, first);
          return { ...obj, g: e.g };
        }
        const stm = await objectStream(e.stream);
        const at = stm.offsets.get(n);
        if (at == null) return null;
        const value = parseValue(stm.data, at);
        return { node: value.node, g: 0, raw: [`${n} 0 obj\n`, stm.data.subarray(at, value.end), '\nendobj\n'] };
      })());
    }
    return nodes.get(n);
  }


  const dicts = new Map(); // n -> Promise<node>
  function getDict(n, first = null) {
    if (nodes.has(n)) return nodes.get(n).then((o) => o?.node ?? null);
    if (!dicts.has(n)) {
      dicts.set(n, (async () => {
        const e = entries.get(n);
        if (!e || e.free) return null;
        if (e.offset != null) return (await readObject(e.offset, n, first, true)).node;
        return (await getNode(n))?.node ?? null;
      })());
    }
    return dicts.get(n);
  }

  /**
   * The bytes of object `n` on file, [begin, end): its header and
   * dictionary and, for a stream, its data as /Length gives it; its data is
   * not read. Null for an object in an object stream.
   */
  async function getSpan(n) {
    const e = entries.get(n);
    if (!e || e.free || e.offset == null) return null;
    const obj = await readObject(e.offset, n, null, true);
    if (!obj.stream) return [e.offset, e.offset + obj.raw[0].length];
    let length = obj.dict.map.get('Length');
    if (length?.t === 'ref') length = await getDict(length.n);
    return [e.offset, e.offset + obj.data0 + (length?.t === 'num' ? length.v : 0)];
  }

  /** Drops what is kept of object `n` (a walk that visits each object once). */
  function forget(n) {
    nodes.delete(n);
    dicts.delete(n);
  }

  return { getNode, getDict, getSpan, forget };
}

/**
 * The bytes of a small PDF of every object of `source` (a FileRangeSource,
 * or anything with `length` and `read(begin, end)`) that the open-time
 * pdf-lib reads need, or null (see the top of this file). `maxShare`: the
 * largest result, as a share of the file. `allowOwnLayers`: allow a
 * complete, unambiguous catalog of editor markup layers on desktop.
 * `optionalContent`: also for a
 * file with PDF layers. `leaveOutOver`: a stream whose read would be
 * longer is left out unread (see the top of this file; none by default).
 * Resolves to { bytes, objects, bytesRead, reads, leftOut, leftOutPages }:
 * leftOut the left-out streams (object number -> bytes on file),
 * leftOutPages the object numbers of the pages whose markups reach one.
 */
export async function readRangeDocument(source, options = {}) {
  try {
    return await build(source, options);
  } catch {
    // An object that does not parse, a length that does not hold.
    return null;
  }
}

/**
 * For a save by range (saver/range-save.js): the same small file, with what
 * an appended update needs to know of the whole one. Optional content does
 * not stop it (a save does not walk page resources); `maxBytes` caps the
 * small file. Resolves to { bytes, objects, bytesRead, reads, xref, loaded }
 * (xref: crossReference's answer; loaded: the object numbers in the small
 * file) or { reason } when the file cannot take a save by range.
 * For a page extract, pass { numbers, total } as `extract`. The reduced
 * document also holds the selected pages' content and resources and the
 * result lists their object numbers in `selected` for verification.
 */
export async function readRangeSaveDocument(source, { maxBytes = 128 * 1024 * 1024, leaveOutOver = SAVE_READ_MAX_BYTES,
  extract = null } = {}) {
  try {
    return await build(source, { forSave: true, maxBytes, leaveOutOver, extract });
  } catch (e) {
    return { reason: e instanceof Refusal ? e.message : `unreadable: ${e?.message || e}` };
  }
}

class Refusal extends Error {}

// PDF 32000-1 §8.11 permits one group to control page content and markups.
// Only foreign groups require a resource walk in vreemdeMarkeringOcgs.
// Prove the two catalog lists are the same set of indirect references,
// then verify each dictionary during the normal walk. A private key on
// one imported group alone cannot establish that the others are safe.
function listedGroups(catalog) {
  const groups = catalog.map.get('OCProperties')?.map?.get('OCGs')?.items;
  const layers = catalog.map.get('OPS_AnnotLayers')?.map?.get('Layers')?.items;
  if (!groups?.length || layers?.length !== groups.length) return null;
  const required = new Map();
  for (const ref of groups) {
    if (ref.t !== 'ref' || required.has(ref.n)) return null;
    required.set(ref.n, ref.g);
  }
  const seen = new Set();
  for (const ref of layers) {
    if (ref.t !== 'ref' || required.get(ref.n) !== ref.g || seen.has(ref.n)) return null;
    seen.add(ref.n);
  }
  return required;
}

function listedGroupId(obj) {
  if (obj.stream || typeOf(obj.node) !== 'OCG') return null;
  // String offsets of a compressed object refer to its entire object
  // stream. Rebase them to the one dictionary kept in raw[1].
  const packed = typeof obj.raw[0] === 'string';
  const bytes = obj.raw[packed ? 1 : 0];
  const dict = packed ? parseValue(bytes, 0).node : obj.node;
  const span = dict.map.get('OPS_LayerId')?.str;
  if (!span || !dict.map.get('Name')?.str) return null;
  // Accept only plain literal ids, such as those written by
  // schrijfAnnotatieLagen. Escapes and alternate encodings are left for
  // the full parser so a nonempty id here always decodes to the same id.
  const token = latin1(bytes, span[0], span[1]);
  return /^\([A-Za-z0-9_.:-]+\)$/.test(token) ? token : null;
}

async function build(source, { maxShare = 0.5, forSave = false, maxBytes = Infinity, optionalContent = false,
  allowOwnLayers = false, leaveOutOver = Infinity, extract = null } = {}) {
  // Open-time reads: any file this does not follow goes to the whole read.
  const refuse = (reason) => { if (forSave) throw new Refusal(reason); return null; };
  const file = new FileReader(source);
  const xref = await crossReference(file);
  if (!xref) return refuse('cross-reference');
  const { entries, trailer } = xref;
  if (trailer.map.has('Encrypt')) return refuse('encrypted');
  const root = trailer.map.get('Root');
  if (root?.t !== 'ref') return refuse('no-root');

  const enc = new TextEncoder();
  const endObject = enc.encode('\nendobj\n');
  const endStream = enc.encode('\nendstream\nendobj\n');
  const out = new Map(); // n -> { g, parts }
  let total = 0;
  const limit = forSave ? maxBytes : file.length * maxShare;

  // Streams left out for their length: n -> bytes on file.
  const leftOut = new Map();
  const reader = objectReader(file, entries, { leaveOutOver, streamBudget: extract ? maxBytes : Infinity });
  const { getNode, forget } = reader;
  // Keep the original page numbering for the saver and the catalog readers.
  // Only the selected sheets need their drawing streams and resources. A
  // sheet may inherit its resources from the nearest /Pages ancestor.
  const withContent = new Set();
  const selected = [];
  if (extract) {
    const pages = await pageListOf({ file, entries, trailer, ...reader });
    if (!pages || pages.length !== extract.total) return refuse('page-tree');
    for (const number of extract.numbers) {
      const page = pages[number - 1];
      if (!page) return refuse('page-tree');
      selected.push(page.n);
      withContent.add(page.n);
      for (const n of [page.n, ...page.chain.slice().reverse()]) {
        const resources = (await reader.getDict(n))?.map?.get('Resources');
        if (resources?.t === 'dict' || resources?.t === 'ref') {
          withContent.add(n);
          break;
        }
      }
    }
  }

  // The catalog first: optional content makes the layer reader walk page
  // resources, which this document leaves out. Made for such a file only
  // where the caller asks (and tells its reader).
  const catalog = await getNode(root.n);
  if (!catalog || catalog.node.t !== 'dict' || catalog.leftOut) return refuse('no-catalog');
  let groups;
  const layerIds = new Set();
  if (!forSave && !optionalContent && catalog.node.map.has('OCProperties')) {
    if (!allowOwnLayers) return null;
    groups = listedGroups(catalog.node);
    if (!groups) return null;
  }

  const visited = new Set();
  const level = [];
  const add = (refs) => { for (const r of refs) if (!visited.has(r.n) && entries.has(r.n) && !entries.get(r.n).free) { visited.add(r.n); level.push(r.n); } };
  const start = [];
  refsOf(trailer, start, new Set(['Prev', 'XRefStm', 'Encrypt', 'Size', 'Index', 'W', 'Length', 'Filter', 'DecodeParms']));
  add(start);
  // A level can contain every markup in the set. Keep the tablet's
  // long-stream check within the same batch bound as other reads. Only
  // the links from markups are needed later, not every parsed dictionary.
  const links = !forSave && leaveOutOver !== Infinity ? new Map() : null;
  const slice = links && timeSlicer();
  let firsts;
  let pending = 0;
  while (level.length) {
    if (visited.size > MAX_OBJECTS) return refuse('too-many-objects');
    if (slice) await slice();
    if (!pending) {
      // Do not turn each CPU break into a round trip to the tablet.
      // Queue several batches of headers together, in bounded reads.
      pending = Math.min(level.length, (links ? OPEN_BATCHES : 1) * OBJECT_BATCH);
      const windows = level.slice(0, pending).map((n) => entries.get(n))
        .filter((e) => e.offset != null).map((e) => [e.offset, e.offset + WINDOW]);
      firsts = await file.readMany(windows, links ? OPEN_READ : Infinity);
    }
    const now = level.splice(0, Math.min(pending, OBJECT_BATCH));
    pending -= now.length;
    const objects = await Promise.all(now.map((n) => {
      const e = entries.get(n);
      return getNode(n, e.offset != null ? firsts.get(e.offset) : null);
    }));
    if (!pending) firsts = null;
    for (let k = 0; k < now.length; k++) {
      const obj = objects[k];
      if (!obj) continue;
      if (groups?.has(now[k])) {
        const id = listedGroupId(obj);
        if (!id || layerIds.has(id) || groups.get(now[k]) !== obj.g) return null;
        layerIds.add(id);
      }
      if (obj.leftOut) {
        leftOut.set(now[k], obj.span);
        forget(now[k]);
        continue;
      }
      // An object's subarray can pin an entire joined read. As on save,
      // keep just its own bytes. On open avoid copying a large stream
      // read separately when it already owns most of the buffer.
      const parts = obj.raw.map((p) => {
        if (p === '\nendobj\n') return endObject;
        if (p === '\nendstream\nendobj\n') return endStream;
        if (typeof p === 'string') return enc.encode(p);
        return forSave || p.byteLength < p.buffer.byteLength / 2 ? p.slice() : p;
      });
      const size = parts.reduce((s, p) => s + p.length, 0);
      total += size;
      if (total > limit) return refuse('too-large');
      out.set(now[k], { g: obj.g, parts });
      const type = typeOf(obj.node);
      const skip = withContent.has(now[k]) ? null
        : type === 'Page' ? SKIP_ON_PAGE : type === 'Pages' ? new Set(['Resources']) : null;
      const refs = [];
      refsOf(obj.node, refs, skip);
      add(refs);
      if (links && refs.length && type !== 'Pages') {
        const page = type === 'Page';
        const targets = [];
        if (page) refsOf(obj.node.map.get('Annots'), targets);
        else refsOf(obj.node, targets, SKIP_FROM_MARKUP);
        if (targets.length) links.set(now[k], { page, targets: targets.map((r) => r.n) });
      }
      forget(now[k]);
    }
  }

  if (groups && layerIds.size !== groups.size) return null;

  // The file: header, objects, a classic cross-reference table, trailer.
  const chunks = [enc.encode('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  let pos = chunks[0].length;
  const offsets = new Map();
  const numbers = [...out.keys()].sort((a, b) => a - b);
  for (const n of numbers) {
    const { parts } = out.get(n);
    offsets.set(n, pos);
    for (const p of parts) { chunks.push(p); pos += p.length; }
  }
  const max = numbers.length ? numbers[numbers.length - 1] : 0;
  const lines = ['xref', `0 ${forSave ? 1 : max + 1}`, '0000000000 65535 f\r'];
  // pdf-lib reads the objects in order and not the table: for a save, whose
  // file can have a million object numbers, the table stays one line.
  for (let n = 1; n <= max && !forSave; n++) {
    const at = offsets.get(n);
    lines.push(at == null ? '0000000000 65535 f\r' : `${String(at).padStart(10, '0')} ${String(out.get(n).g).padStart(5, '0')} n\r`);
  }
  const keep = ['Root', 'Info'].filter((k) => trailer.map.get(k)?.t === 'ref' && out.has(trailer.map.get(k).n))
    .map((k) => `/${k} ${trailer.map.get(k).n} ${trailer.map.get(k).g} R`);
  lines.push('trailer', `<< /Size ${max + 1} ${keep.join(' ')} >>`, 'startxref', String(pos), '%%EOF', '');
  chunks.push(enc.encode(lines.join('\n')));
  const bytes = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  const result = { bytes, objects: out.size, bytesRead: file.bytesRead, reads: file.reads, leftOut };
  if (forSave) {
    if (extract) result.selected = selected;
    result.xref = xref;
    result.loaded = new Set(out.keys());
    result.length = file.length;
  } else {
    result.leftOutPages = leftOut.size ? pagesReachingLeftOut(links, leftOut) : new Set();
  }
  return result;
}

/**
 * Follow /Annots and the links from markups to a left-out stream. A
 * link to a page does not lead to that page's markups.
 */
function pagesReachingLeftOut(links, leftOut) {
  const pages = new Set();
  for (const [n, link] of links) {
    if (!link.page) continue;
    const todo = new Set(link.targets);
    for (const target of todo) {
      if (leftOut.has(target)) { pages.add(n); break; }
      const next = links.get(target);
      if (next && !next.page) for (const child of next.targets) todo.add(child);
    }
  }
  return pages;
}

// One reader per source: the cross-reference is read once.
const readers = new WeakMap();

async function readerOf(source) {
  if (!readers.has(source)) {
    readers.set(source, (async () => {
      const file = new FileReader(source);
      const xref = await crossReference(file);
      if (!xref || xref.trailer.map.has('Encrypt')) return null;
      return { file, entries: xref.entries, trailer: xref.trailer, ...objectReader(file, xref.entries) };
    })().catch(() => null));
  }
  return readers.get(source);
}

/**
 * The bytes on file of what page `pageIndex` (0-based, in page tree order)
 * draws, read by range from `source` without reading any stream's data:
 * [begin, end) of its content streams, of the XObjects its resources name
 * (a form's own resources followed, at most MAX_SPAN_DEPTH forms deep) and
 * of its fonts' embedded font files. An object inside an object stream has
 * no span of its own and is left out. Null when this reader does not follow
 * the file. A sheet that drew something PDF.js was refused can be told
 * from it (refused-ranges.js).
 */
export async function pageObjectSpans(source, pageIndex) {
  try {
    const r = await readerOf(source);
    if (!r) return null;
    const { trailer, getDict, getSpan } = r;
    const value = async (node) => (node?.t === 'ref' ? getDict(node.n) : node);
    const root = trailer.map.get('Root');
    if (root?.t !== 'ref') return null;
    const catalog = await getDict(root.n);
    const pagesRef = catalog?.map?.get('Pages');
    if (pagesRef?.t !== 'ref') return null;
    let seen = 0;
    let found = null;
    const walk = async (ref, inherited, depth) => {
      if (found || depth > MAX_DEPTH) return;
      const node = await getDict(ref.n);
      if (node?.t !== 'dict') return;
      const resources = node.map.get('Resources') ?? inherited;
      const type = typeOf(node);
      if (type === 'Page') {
        if (seen === pageIndex) found = { node, resources };
        seen += 1;
        return;
      }
      if (type !== 'Pages' && depth > 0) return;
      const kids = await value(node.map.get('Kids'));
      for (const kid of kids?.t === 'array' ? kids.items : []) {
        if (found) return;
        if (kid.t === 'ref') await walk(kid, resources, depth + 1);
      }
    };
    await walk(pagesRef, undefined, 0);
    if (!found) return null;
    const spans = [];
    const done = new Set();
    // An object's bytes on file (getSpan), kept; its dictionary returned.
    const span = async (ref) => {
      if (ref?.t !== 'ref' || done.has(ref.n)) return null;
      done.add(ref.n);
      const at = await getSpan(ref.n);
      if (at) spans.push(at);
      return getDict(ref.n);
    };
    const contents = found.node.map.get('Contents');
    const list = contents?.t === 'array' ? contents.items : [contents];
    for (const c of list) await span(c);
    const fromResources = async (res, depth) => {
      const resources = await value(res);
      if (resources?.t !== 'dict' || depth > MAX_SPAN_DEPTH) return;
      const xobjects = await value(resources.map.get('XObject'));
      for (const x of xobjects?.t === 'dict' ? xobjects.map.values() : []) {
        const dict = await span(x);
        if (dict?.t === 'dict' && dict.map.get('Subtype')?.v === 'Form') await fromResources(dict.map.get('Resources'), depth + 1);
      }
      const fonts = await value(resources.map.get('Font'));
      for (const f of fonts?.t === 'dict' ? fonts.map.values() : []) {
        const font = await value(f);
        if (font?.t !== 'dict') continue;
        const descendants = await value(font.map.get('DescendantFonts'));
        for (const d of [font, ...(descendants?.t === 'array' ? await Promise.all(descendants.items.map(value)) : [])]) {
          const descriptor = await value(d?.t === 'dict' ? d.map.get('FontDescriptor') : null);
          for (const k of ['FontFile', 'FontFile2', 'FontFile3']) if (descriptor?.t === 'dict') await span(descriptor.map.get(k));
        }
      }
    };
    await fromResources(found.resources, 0);
    return spans;
  } catch {
    return null;
  }
}

// The text of a PDF string at [a, b) of `bytes` (literal or hex; UTF-16BE
// with its mark, else one byte a character), as PDF.js names an attachment.
function stringText(bytes, [a, b]) {
  const out = [];
  if (bytes[a] === 0x3c) {
    const hex = latin1(bytes, a + 1, b - 1).replace(/[^0-9a-f]/giu, '');
    for (let k = 0; k < hex.length; k += 2) out.push(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16));
  } else {
    const esc = { n: 10, r: 13, t: 9, b: 8, f: 12 };
    for (let k = a + 1; k < b - 1; k++) {
      let c = bytes[k];
      if (c === 0x5c) {
        const n = bytes[++k];
        if (n >= 0x30 && n <= 0x37) {
          let v = n - 0x30;
          for (let d = 0; d < 2 && bytes[k + 1] >= 0x30 && bytes[k + 1] <= 0x37; d++) v = v * 8 + (bytes[++k] - 0x30);
          c = v & 0xff;
        } else if (n === 0x0d || n === 0x0a) {
          if (n === 0x0d && bytes[k + 1] === 0x0a) k++;
          continue;
        } else c = esc[String.fromCharCode(n)] ?? n;
      }
      out.push(c);
    }
  }
  if (out[0] === 0xfe && out[1] === 0xff) {
    let s = '';
    for (let k = 2; k + 1 < out.length; k += 2) s += String.fromCharCode((out[k] << 8) | out[k + 1]);
    return s;
  }
  return String.fromCharCode(...out);
}

/**
 * The bytes on file of every attached file the catalog lists
 * (/Names /EmbeddedFiles, its /Kids at most MAX_DEPTH deep): a Map of the
 * name PDF.js gives it to the [begin, end) of its /EF stream, read by range
 * without reading any stream's data. Null when this reader does not follow
 * the file.
 */
export async function attachmentSpans(source) {
  try {
    const r = await readerOf(source);
    if (!r) return null;
    const { entries, trailer, getDict, getNode, getSpan } = r;
    const value = async (node) => (node?.t === 'ref' ? getDict(node.n) : node);
    const root = trailer.map.get('Root');
    if (root?.t !== 'ref') return null;
    const catalog = await getDict(root.n);
    const names = await value(catalog?.map?.get('Names'));
    const out = new Map();
    const spanOf = (ref) => (ref?.t === 'ref' ? getSpan(ref.n) : null);
    // The bytes of the object that holds a tree node (its own, or the one it
    // sits in directly), and where its string positions start in them.
    const holderBytes = async (n) => {
      const obj = await getNode(n);
      const part = obj?.raw?.find((p) => p instanceof Uint8Array && p.length);
      if (!part) return null;
      // An object read at its offset is parsed from the start of `part`; one
      // from an object stream at its place in the stream's data.
      return { bytes: part, base: entries.get(n)?.offset != null ? 0 : part.byteOffset };
    };
    const walk = async (ref, depth, holder) => {
      if (depth > MAX_DEPTH || !ref) return;
      const own = ref.t === 'ref' ? ref.n : holder;
      const node = await value(ref);
      if (node?.t !== 'dict') return;
      const list = node.map.get('Names');
      const held = list?.t === 'array' && own != null ? await holderBytes(own) : null;
      for (let k = 0; held && k + 1 < list.items.length; k += 2) {
        const key = list.items[k];
        if (!key.str) continue;
        const spec = await value(list.items[k + 1]);
        const ef = await value(spec?.t === 'dict' ? spec.map.get('EF') : null);
        const stream = ef?.t === 'dict' ? ef.map.get('F') ?? ef.map.get('UF') : null;
        const span = await spanOf(stream);
        if (span) out.set(stringText(held.bytes, [key.str[0] - held.base, key.str[1] - held.base]), span);
      }
      const kids = await value(node.map.get('Kids'));
      for (const kid of kids?.t === 'array' ? kids.items : []) await walk(kid, depth + 1, own);
    };
    // The tree's root: in the catalog's /Names (direct or its own object).
    const namesRef = catalog?.map?.get('Names');
    const holder = namesRef?.t === 'ref' ? namesRef.n : root.n;
    await walk(names?.t === 'dict' ? names.map.get('EmbeddedFiles') : null, 0, holder);
    return out;
  } catch {
    return null;
  }
}

/**
 * The stored bytes of the images page `pageIndex` (0-based, in page tree
 * order) names in its resources (/XObject entries of /Subtype /Image, the
 * resources inherited from the page tree included), read by range from
 * `source`; null when this reader does not follow the file.
 */
export async function pageImageBytes(source, pageIndex) {
  try {
    const r = await readerOf(source);
    if (!r) return null;
    const { file, entries, trailer, getDict } = r;
    const value = async (node) => (node?.t === 'ref' ? getDict(node.n) : node);
    const root = trailer.map.get('Root');
    if (root?.t !== 'ref') return null;
    const catalog = await getDict(root.n);
    const pagesRef = catalog?.map?.get('Pages');
    if (pagesRef?.t !== 'ref') return null;
    // The page tree as the pdf-lib and lopdf iterators walk it.
    let seen = 0;
    let found = null;
    const walk = async (ref, inherited, depth) => {
      if (found || depth > MAX_DEPTH) return;
      const node = await getDict(ref.n);
      if (node?.t !== 'dict') return;
      const resources = node.map.get('Resources') ?? inherited;
      const type = typeOf(node);
      if (type === 'Page') {
        if (seen === pageIndex) found = { resources };
        seen += 1;
        return;
      }
      if (type !== 'Pages' && depth > 0) return;
      const kids = await value(node.map.get('Kids'));
      for (const kid of kids?.t === 'array' ? kids.items : []) {
        if (found) return;
        if (kid.t === 'ref') await walk(kid, resources, depth + 1);
      }
    };
    await walk(pagesRef, undefined, 0);
    if (!found) return null;
    const resources = await value(found.resources);
    const xobjects = await value(resources?.map?.get('XObject'));
    if (xobjects?.t !== 'dict') return 0;
    const refs = [...xobjects.map.values()].filter((v) => v.t === 'ref' && entries.get(v.n)?.offset != null);
    // One joined read for the dictionaries of all of them.
    const firsts = await file.readMany(refs.map((v) => [entries.get(v.n).offset, entries.get(v.n).offset + 1024]));
    const dicts = await Promise.all(refs.map((v) => getDict(v.n, firsts.get(entries.get(v.n).offset))));
    let total = 0;
    for (const dict of dicts) {
      if (dict?.t !== 'dict' || dict.map.get('Subtype')?.v !== 'Image') continue;
      const length = await value(dict.map.get('Length'));
      if (length?.t === 'num') total += length.v;
    }
    return total;
  } catch {
    return null;
  }
}

// Page geometry: what a page draws and how it is placed. The inheritable
// values are taken from the page tree when the page does not hold them.
const PAGE_GEOMETRY = ['Contents', 'Resources', 'MediaBox', 'CropBox', 'Rotate', 'UserUnit'];
// A drawn object that names one of these does not pull the page tree in.
const STOP_TYPES = new Set(['Page', 'Pages', 'Catalog']);

/** `key -> [start, end)` of each value of the dictionary at `i` of `b`. */
function dictSpans(b, i) {
  i = skipSpace(b, i);
  if (b[i] !== 0x3c || b[i + 1] !== 0x3c) throw new Error('dictionary expected');
  const spans = new Map();
  i += 2;
  for (;;) {
    i = skipSpace(b, i);
    if (b[i] === 0x3e && b[i + 1] === 0x3e) return spans;
    if (b[i] !== 0x2f) throw new Error('dictionary key expected');
    const [key, next] = readToken(b, i + 1);
    const start = skipSpace(b, next);
    const value = parseValue(b, start);
    spans.set(key, [start, value.end]);
    i = value.end;
  }
}

// Per source: every page's object number and its page tree ancestors, in
// page tree order (as PDF.js, pdf-lib and lopdf count pages).
const pageLists = new WeakMap();

async function pageListOf(r) {
  if (!pageLists.has(r)) {
    pageLists.set(r, (async () => {
      const { file, entries, trailer, getDict } = r;
      const root = trailer.map.get('Root');
      const catalog = root?.t === 'ref' ? await getDict(root.n) : null;
      const pagesRef = catalog?.map?.get('Pages');
      if (pagesRef?.t !== 'ref') return null;
      const pages = [];
      const seen = new Set();
      const walk = async (n, chain, depth) => {
        if (depth > MAX_DEPTH || seen.has(n)) return;
        seen.add(n);
        const node = await getDict(n);
        if (node?.t !== 'dict') return;
        const type = typeOf(node);
        if (type === 'Page' || (type !== 'Pages' && depth > 0)) { pages.push({ n, chain }); return; }
        let kids = node.map.get('Kids');
        if (kids?.t === 'ref') kids = await getDict(kids.n);
        const refs = kids?.t === 'array' ? kids.items.filter((k) => k.t === 'ref' && entries.get(k.n)?.offset != null) : [];
        // One joined read for the dictionaries of all the kids.
        const firsts = await file.readMany(refs.map((k) => [entries.get(k.n).offset, entries.get(k.n).offset + WINDOW]));
        await Promise.all(refs.map((k) => getDict(k.n, firsts.get(entries.get(k.n).offset))));
        for (const kid of kids?.t === 'array' ? kids.items : []) {
          if (kid.t === 'ref') await walk(kid.n, [...chain, n], depth + 1);
        }
      };
      await walk(pagesRef.n, [], 0);
      return pages;
    })().catch(() => null));
  }
  return pageLists.get(r);
}

/** The bytes and value spans of object `n`'s dictionary: { b, spans }. */
async function rawDictOf(getNode, n) {
  const obj = await getNode(n);
  if (!obj || obj.node?.t !== 'dict') throw new Error('page dictionary expected');
  const b = obj.raw.length === 3 ? obj.raw[1] : obj.raw[0];
  const start = obj.raw.length === 3 ? 0 : objectHeader(b, 0).end;
  return { b, node: obj.node, spans: dictSpans(b, start) };
}

export class PagesTooLarge extends Error {
  constructor(size) { super('pages-too-large'); this.size = size; }
}

/**
 * A PDF of pages `pageIndices` (0-based, in this order) of `source` (a
 * FileRangeSource, or anything with `length` and `read(begin, end)`), read
 * by range, never the whole file: each page with its geometry only (content
 * streams, resources, page boxes, rotation and user unit; values inherited
 * from the page tree written on the page), no markups, no other page. The
 * objects the pages draw are copied as stored, under their own numbers, so
 * the content and resources read back the same as in the whole file.
 * Resolves to { bytes, objects, bytesRead, reads }, or null for a file this
 * reader does not follow (encrypted, unreadable cross-reference). Rejects
 * with PagesTooLarge past `maxBytes`, with a RangeError for a page index the
 * file does not have.
 */
export async function readRangePages(source, pageIndices, { maxBytes = Infinity } = {}) {
  const r = await readerOf(source);
  if (!r) return null;
  const pages = await pageListOf(r);
  if (!pages) return null;
  const { file, entries, getNode, forget } = r;
  const bytesRead0 = file.bytesRead;
  const reads0 = file.reads;
  const enc = new TextEncoder();
  const out = new Map(); // n -> { g, parts }
  let total = 0;
  const keep = (n, g, parts) => {
    total += parts.reduce((s, p) => s + p.length, 0);
    if (total > maxBytes) throw new PagesTooLarge(total);
    out.set(n, { g, parts });
  };
  const visited = new Set();
  let level = [];
  const add = (node) => {
    const refs = [];
    refsOf(node, refs);
    for (const ref of refs) {
      const e = entries.get(ref.n);
      if (!visited.has(ref.n) && e && !e.free) { visited.add(ref.n); level.push(ref.n); }
    }
  };
  let top = 0;
  for (const n of entries.keys()) if (n > top) top = n;
  // The pages written anew, after every number the file uses.
  const written = [];
  for (const pageIndex of pageIndices) {
    const page = pages[pageIndex];
    if (!Number.isInteger(pageIndex) || !page) throw new RangeError('Page index is out of range');
    const chain = [page.n, ...[...page.chain].reverse()];
    const entriesText = [];
    for (const key of PAGE_GEOMETRY) {
      for (const n of key === 'Contents' ? [page.n] : chain) {
        const { b, node, spans } = await rawDictOf(getNode, n);
        if (!spans.has(key)) continue;
        const [a, z] = spans.get(key);
        entriesText.push(`/${key} `, b.subarray(a, z), '\n');
        add(node.map.get(key));
        break;
      }
    }
    written.push(entriesText);
  }
  // Everything the pages draw, level by level, as stored.
  while (level.length) {
    if (visited.size > MAX_OBJECTS) throw new Error('too-many-objects');
    const now = level;
    level = [];
    const windows = now.map((n) => entries.get(n)).filter((e) => e.offset != null).map((e) => [e.offset, e.offset + WINDOW]);
    const firsts = await file.readMany(windows);
    for (const n of now) {
      const e = entries.get(n);
      const obj = await getNode(n, e.offset != null ? firsts.get(e.offset) : null);
      if (!obj) continue;
      if (STOP_TYPES.has(typeOf(obj.node))) {
        keep(n, obj.g, [enc.encode(`${n} ${obj.g} obj\n<< >>\nendobj\n`)]);
      } else {
        keep(n, obj.g, obj.raw.map((p) => (typeof p === 'string' ? enc.encode(p) : p.slice())));
        add(obj.node);
      }
      // Its bytes are copied: what was read to find it can go.
      forget(n);
    }
  }
  const pagesN = top + 1;
  const catalogN = top + 2;
  written.forEach((parts, k) => {
    const n = top + 3 + k;
    keep(n, 0, [`${n} 0 obj\n<< /Type /Page /Parent ${pagesN} 0 R\n`, ...parts, '>>\nendobj\n']
      .map((p) => (typeof p === 'string' ? enc.encode(p) : p)));
  });
  const kids = written.map((_, k) => `${top + 3 + k} 0 R`).join(' ');
  keep(pagesN, 0, [enc.encode(`${pagesN} 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${written.length} >>\nendobj\n`)]);
  keep(catalogN, 0, [enc.encode(`${catalogN} 0 obj\n<< /Type /Catalog /Pages ${pagesN} 0 R >>\nendobj\n`)]);

  // Header, objects, a cross-reference table of one subsection per run of
  // numbers (the file's numbers can run into the millions), trailer.
  const chunks = [enc.encode('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  let pos = chunks[0].length;
  const numbers = [...out.keys()].sort((a, b) => a - b);
  const offsets = new Map();
  for (const n of numbers) {
    offsets.set(n, pos);
    for (const p of out.get(n).parts) { chunks.push(p); pos += p.length; }
  }
  const lines = ['xref', '0 1', '0000000000 65535 f\r'];
  for (let k = 0; k < numbers.length;) {
    let j = k;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++;
    lines.push(`${numbers[k]} ${j - k + 1}`);
    for (let m = k; m <= j; m++) {
      lines.push(`${String(offsets.get(numbers[m])).padStart(10, '0')} ${String(out.get(numbers[m]).g).padStart(5, '0')} n\r`);
    }
    k = j + 1;
  }
  lines.push('trailer', `<< /Size ${catalogN + written.length + 1} /Root ${catalogN} 0 R >>`, 'startxref', String(pos), '%%EOF', '');
  chunks.push(enc.encode(lines.join('\n')));
  const bytes = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  return { bytes, objects: out.size, bytesRead: file.bytesRead - bytesRead0, reads: file.reads - reads0 };
}
