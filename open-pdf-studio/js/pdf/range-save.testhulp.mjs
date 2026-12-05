// Test helpers for the save by range (saver/range-save.js): synthetic drawing
// sets in the cross-reference forms a set comes in, a range source over
// bytes, and a canonical view of what a save writes (every page's markups
// and the catalog, references resolved) to compare two saves with.
// Generated PDFs only.

import { deflateSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  PDFDocument, PDFName, PDFString, PDFArray, PDFDict, PDFRef, PDFRawStream, PDFStream, PDFNumber,
  PDFHexString, PDFBool, PDFNull, StandardFonts,
} from 'pdf-lib';

/** Deterministic noise, standing in for the line work and scans of a sheet. */
export function noise(n, seed) {
  const out = new Uint8Array(n);
  let x = seed >>> 0;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}

/**
 * A drawing set: `pages` sheets with a content stream of `contentBytes` and an
 * image of `imageBytes`, a font, a link and a form field on sheet 1.
 * Returns pdf-lib's own save (cross-reference stream and object streams).
 */
export async function drawingSet({ pages = 3, contentBytes = 40_000, imageBytes = 30_000, size = [1191, 842] } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const ctx = pdf.context;
  for (let p = 1; p <= pages; p++) {
    const page = pdf.addPage(size);
    page.drawText(`Sheet E-${100 + p}`, { x: 40, y: size[1] - 40, size: 18, font });
    page.drawRectangle({ x: 20, y: 20, width: size[0] - 40, height: size[1] - 40, borderWidth: 1 });
    const side = Math.max(1, Math.floor(Math.sqrt(imageBytes)));
    const image = ctx.register(ctx.stream(noise(side * side, p), {
      Type: 'XObject', Subtype: 'Image', Width: side, Height: side, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    page.node.Resources().set(PDFName.of('XObject'), ctx.obj({ Im1: image }));
    // Line work: a real operator stream padded with a comment of noise.
    const ops = `q 0.5 w 0 0 1 RG 40 40 m ${size[0] - 40} ${size[1] - 80} l S Q q 100 0 0 100 60 60 cm /Im1 Do Q\n%`;
    const pad = noise(contentBytes, 1000 + p).map((b) => (b === 0x0a || b === 0x0d ? 0x20 : b));
    const content = new Uint8Array(ops.length + pad.length + 1);
    content.set(new TextEncoder().encode(ops), 0);
    content.set(pad, ops.length);
    content[content.length - 1] = 0x0a;
    const existing = page.node.get(PDFName.of('Contents'));
    const own = ctx.register(ctx.stream(content));
    page.node.set(PDFName.of('Contents'), ctx.obj(existing instanceof PDFArray ? [...existing.asArray(), own] : [existing, own]));
    if (p !== 1) continue;
    const form = pdf.getForm();
    const field = form.createTextField('checked.by');
    field.setText('Field engineer');
    field.addToPage(page, { x: size[0] - 200, y: 40, width: 150, height: 20 });
    const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, size[1] - 60, 240, size[1] - 30],
      Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/e-101') } }));
    page.node.lookup(PDFName.of('Annots'), PDFArray).push(link);
  }
  pdf.setTitle('Synthetic electrical set');
  return new Uint8Array(await pdf.save({ useObjectStreams: true }));
}

/** The same document with a classic cross-reference table (no object streams). */
export async function asTable(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const enc = (s) => new TextEncoder().encode(s);
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const lastStartxref = (bytes) => {
  const text = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString('latin1');
  return Number(/startxref\s+(\d+)/.exec(text.slice(text.lastIndexOf('startxref')))[1]);
};
const trailerOf = async (bytes) => (await PDFDocument.load(bytes, { updateMetadata: false })).context.trailerInfo;
const largestNumber = async (bytes) => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context.largestObjectNumber;
};

/**
 * Another program's incremental update on a classic file: the info
 * dictionary's title changed, in a section whose /Prev points back. Twice
 * gives a /Prev chain of three sections.
 */
export async function withUpdate(bytes, title) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const info = doc.context.trailerInfo.Info;
  const dict = doc.context.lookup(info);
  dict.set(PDFName.of('Title'), PDFString.of(title));
  const body = enc(`\n${info.objectNumber} ${info.generationNumber} obj\n${dict.toString()}\nendobj\n`);
  const at = bytes.length + 1;
  const xrefAt = bytes.length + body.length;
  const size = (await largestNumber(bytes)) + 1;
  const t = doc.context.trailerInfo;
  const tail = enc(`xref\n${info.objectNumber} 1\n${String(at).padStart(10, '0')} 00000 n\r\n`
    + `trailer\n<< /Size ${size} /Root ${t.Root} /Info ${info} /Prev ${lastStartxref(bytes)} >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return concat(bytes, body, tail);
}

/**
 * A hybrid update (PDF 32000-1, 7.5.8.4) on a classic file: the markups of
 * page 1 move into a compressed object stream, which only a reader of
 * cross-reference streams finds through /XRefStm.
 */
export async function asHybrid(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const annots = doc.getPages()[0].node.lookup(PDFName.of('Annots'), PDFArray)?.asArray() || [];
  const moved = annots.filter((r) => r instanceof PDFRef && !(ctx.lookup(r) instanceof PDFStream)).slice(0, 6);
  if (!moved.length) throw new Error('no markups to move');
  const size = (await largestNumber(bytes)) + 1;
  const stmNum = size;
  const xsNum = size + 1;
  let header = '';
  let objs = '';
  for (const r of moved) {
    header += `${r.objectNumber} ${objs.length} `;
    objs += `${ctx.lookup(r).toString()}\n`;
  }
  const raw = enc(header + objs);
  const packed = deflateSync(raw);
  const stmAt = bytes.length + 1;
  const stmHead = enc(`\n${stmNum} 0 obj\n<< /Type /ObjStm /N ${moved.length} /First ${header.length} /Length ${packed.length} /Filter /FlateDecode >>\nstream\n`);
  const stmTail = enc('\nendstream\nendobj\n');
  const xsAt = bytes.length + stmHead.length + packed.length + stmTail.length;
  // Cross-reference stream: the moved objects (type 2) and the object stream (type 1).
  const rows = [...moved.map((r, i) => [r.objectNumber, 2, stmNum, i]), [stmNum, 1, stmAt, 0], [xsNum, 1, xsAt, 0]]
    .sort((a, b) => a[0] - b[0]);
  const data = new Uint8Array(rows.length * 7);
  rows.forEach(([, type, f2, f3], i) => {
    const p = i * 7;
    data[p] = type;
    data[p + 1] = (f2 >>> 24) & 255; data[p + 2] = (f2 >>> 16) & 255; data[p + 3] = (f2 >>> 8) & 255; data[p + 4] = f2 & 255;
    data[p + 5] = (f3 >> 8) & 255; data[p + 6] = f3 & 255;
  });
  const index = [];
  for (const [n] of rows) {
    const last = index.length ? index[index.length - 2] + index[index.length - 1] : -1;
    if (last === n) index[index.length - 1] += 1; else index.push(n, 1);
  }
  const xsDeflated = deflateSync(data);
  const t = ctx.trailerInfo;
  const xs = concat(enc(`${xsNum} 0 obj\n<< /Type /XRef /Size ${xsNum + 1} /W [1 4 2] /Index [${index.join(' ')}] /Root ${t.Root} /Length ${xsDeflated.length} /Filter /FlateDecode >>\nstream\n`),
    xsDeflated, enc('\nendstream\nendobj\n'));
  const tableAt = xsAt + xs.length;
  // The table: the object stream only; a reader of tables only finds the
  // moved objects where they were before (through /Prev).
  const entries = [[stmNum, `${String(stmAt).padStart(10, '0')} 00000 n`]];
  let table = 'xref\n';
  for (const [n, line] of entries) table += `${n} 1\n${line}\r\n`;
  table += `trailer\n<< /Size ${xsNum + 1} /Root ${t.Root} /Info ${t.Info} /Prev ${lastStartxref(bytes)} /XRefStm ${xsAt} >>\nstartxref\n${tableAt}\n%%EOF\n`;
  return concat(bytes, stmHead, packed, stmTail, xs, enc(table));
}

/** A trailer that names an encryption dictionary (the editor cannot append to such a file). */
export function withEncryptEntry(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const at = text.lastIndexOf('trailer');
  const open = text.indexOf('<<', at);
  return concat(bytes.subarray(0, open + 2), enc(' /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /O <00> /U <00> /P -4 >>'),
    bytes.subarray(open + 2));
}

export const tool = (name) => spawnSync(name, ['--version'], { encoding: 'utf8' }).status === 0
  || spawnSync(name, ['-v'], { encoding: 'utf8' }).status === 0;

/** Runs a command on `bytes` in a temporary folder: { status, stdout, stderr, out }. */
export function withFile(bytes, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'range-save-'));
  try {
    const file = path.join(dir, 'in.pdf');
    writeFileSync(file, bytes);
    return fn(file, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function qpdf(bytes, args) {
  return withFile(bytes, (file, dir) => {
    const out = path.join(dir, 'out.pdf');
    const r = spawnSync('qpdf', [...args, file, out], { encoding: 'utf8' });
    if (r.status !== 0 && r.status !== 3) throw new Error(`qpdf ${args.join(' ')}: ${r.stderr}`);
    return new Uint8Array(readFileSync(out));
  });
}

export function qpdfCheck(bytes) {
  return withFile(bytes, (file) => spawnSync('qpdf', ['--check', file], { encoding: 'utf8' }));
}

/** pdftoppm pixels of every page at `dpi` (PPM bytes, page by page). */
export function render(bytes, dpi = 24) {
  return withFile(bytes, (file, dir) => {
    const r = spawnSync('pdftoppm', ['-r', String(dpi), file, path.join(dir, 'p')], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`pdftoppm: ${r.stderr}`);
    const pages = [];
    for (let i = 1; ; i++) {
      const names = [`p-${i}.ppm`, `p-${String(i).padStart(2, '0')}.ppm`, `p-${String(i).padStart(3, '0')}.ppm`];
      const hit = names.map((n) => path.join(dir, n)).find((f) => { try { readFileSync(f); return true; } catch { return false; } });
      if (!hit) break;
      pages.push(new Uint8Array(readFileSync(hit)));
    }
    return pages;
  });
}

export function pdfinfo(bytes) {
  return withFile(bytes, (file) => spawnSync('pdfinfo', [file], { encoding: 'utf8' }));
}

/** A range source over bytes (the shape of staged-range.js), counting what it reads. */
export class BytesSource {
  constructor(bytes, token = 'read-1') {
    this.bytes = bytes;
    this.length = bytes.length;
    this.token = token;
    this.bytesRead = 0;
    this.reads = 0;
  }

  async read(begin, end) {
    end = Math.min(end, this.bytes.length);
    this.bytesRead += end - begin;
    this.reads += 1;
    return this.bytes.slice(begin, end);
  }
}
export const bytesSource = (bytes, token) => new BytesSource(bytes, token);

// Keys whose value is the moment of the save, not its content.
const MOMENT = new Set(['M', 'ModDate', 'CreationDate']);

/**
 * Every page's markups (in /Annots order) and every page and catalog entry a
 * save writes, with references resolved: the same for two saves that wrote
 * the same thing, whatever object numbers they used. A stream is its
 * dictionary and its stored bytes.
 */
export async function savedContent(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const pages = doc.getPages();
  const pageIndex = new Map(pages.map((p, i) => [p.ref.tag, i]));
  const b64 = (u8) => Buffer.from(u8).toString('base64');
  const canon = (value, trail = new Set()) => {
    if (value instanceof PDFRef) {
      if (pageIndex.has(value.tag)) return `page:${pageIndex.get(value.tag)}`;
      if (trail.has(value.tag)) return 'back-reference';
      const target = ctx.lookup(value);
      if (target === undefined) return 'missing';
      const next = new Set(trail).add(value.tag);
      return canon(target, next);
    }
    if (value instanceof PDFDict) {
      const out = {};
      for (const [k, v] of value.entries()) {
        const key = k.decodeText();
        if (MOMENT.has(key) || key === 'Parent' && value.get(PDFName.of('Type')) === PDFName.of('Pages')) continue;
        if (key === 'Pages' || key === 'Metadata' && value === doc.catalog) { out[key] = 'pages-or-metadata'; continue; }
        out[key] = canon(v, trail);
      }
      return out;
    }
    if (value instanceof PDFArray) return value.asArray().map((v) => canon(v, trail));
    if (value instanceof PDFRawStream) return { stream: canon(value.dict, trail), bytes: b64(value.contents) };
    if (value instanceof PDFStream) return { stream: canon(value.dict, trail), bytes: b64(value.getContents()) };
    if (value instanceof PDFString || value instanceof PDFHexString) return `s:${b64(value.asBytes())}`;
    if (value instanceof PDFNumber) return value.asNumber();
    if (value instanceof PDFName) return `/${value.decodeText()}`;
    if (value instanceof PDFBool) return value.asBoolean();
    if (value === PDFNull) return null;
    return String(value);
  };
  const out = { catalog: canon(doc.catalog), pages: [] };
  for (const page of pages) {
    const own = {};
    for (const [k, v] of page.node.entries()) {
      const key = k.decodeText();
      if (['Contents', 'Resources', 'Parent', 'Annots'].includes(key)) continue;
      own[key] = canon(v);
    }
    const annots = page.node.lookup(PDFName.of('Annots'));
    own.Annots = annots instanceof PDFArray ? annots.asArray().map((r) => canon(r)) : [];
    out.pages.push(own);
  }
  return out;
}

export const concatBytes = concat;

/** A real 2×2 PNG. */
export async function pngBytes() {
  const { tinyPng } = await import('../annotations/capture.testhulp.mjs');
  return tinyPng();
}

/**
 * Writes a large drawing set to `file` without holding it in memory: `pages`
 * sheets of `contentBytes` line work each (noise behind a comment), a shared
 * font, an image per sheet. `formsPerPage` small form XObjects in each
 * sheet's resources (symbols, blocks: the object count of a CAD set);
 * `annotsPerPage` markups of another program on each sheet from `annotsFrom`
 * on (sheet links and boxes with an appearance). `xrefStream`: the
 * dictionaries packed in object streams behind a cross-reference stream,
 * else a classic table. Resolves to { length, pages, objects }.
 */
export async function writeLargeSet(file, { pages = 320, contentBytes = 1_000_000, imageBytes = 0, xrefStream = false,
  formsPerPage = 0, annotsPerPage = 0, annotsFrom = 1 } = {}) {
  const { openSync, writeSync, closeSync } = await import('node:fs');
  const fd = openSync(file, 'w');
  let pos = 0;
  const put = (bytes) => { writeSync(fd, bytes); pos += bytes.length; };
  const offsets = new Map(); // n -> offset (type 1)
  const packed = new Map();  // n -> [stream, index] (type 2)
  put(enc('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'));
  // Numbers: 1 catalog, 2 pages, 3 font, 4 info; per page p: page, content, image.
  const pageNum = (p) => 5 + p * 3;
  const contentNum = (p) => 6 + p * 3;
  const imageNum = (p) => 7 + p * 3;
  let next = 5 + pages * 3;
  const small = new Map(); // n -> text (dictionaries, packed when xrefStream)
  small.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  small.set(2, `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, p) => `${pageNum(p)} 0 R`).join(' ')}] >>`);
  small.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const side = imageBytes ? Math.max(1, Math.floor(Math.sqrt(imageBytes))) : 0;
  const forms = [];  // [n, text] small form streams, written after the content
  for (let p = 0; p < pages; p++) {
    let xo = side ? ` /Im1 ${imageNum(p)} 0 R` : '';
    for (let k = 0; k < formsPerPage; k++) {
      const n = next++;
      forms.push(n);
      xo += ` /S${k} ${n} 0 R`;
    }
    let annots = '';
    if (annotsPerPage && p + 1 >= annotsFrom) {
      const refs = [];
      for (let k = 0; k < annotsPerPage; k++) {
        const n = next++;
        const x = 100 + (k % 40) * 70;
        const y = 100 + Math.floor(k / 40) * 70;
        if (k % 2) {
          small.set(n, `<< /Type /Annot /Subtype /Link /Rect [${x} ${y} ${x + 60} ${y + 20}] /Border [0 0 0] /Dest [${pageNum((p + k) % pages)} 0 R /Fit] >>`);
        } else {
          const ap = next++;
          forms.push(ap);
          small.set(n, `<< /Type /Annot /Subtype /Square /Rect [${x} ${y} ${x + 60} ${y + 60}] /C [1 0 0] /NM (other-${p}-${k}) /AP << /N ${ap} 0 R >> >>`);
        }
        refs.push(`${n} 0 R`);
      }
      annots = ` /Annots [${refs.join(' ')}]`;
    }
    small.set(pageNum(p), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 3024 2160] /Contents ${contentNum(p)} 0 R `
      + `/Resources << /Font << /F1 3 0 R >> /XObject <<${xo} >> >>${annots} >>`);
  }
  const object = (n, body) => { offsets.set(n, pos); put(enc(`${n} 0 obj\n`)); put(body); put(enc('\nendobj\n')); };
  const stream = (n, dict, data) => {
    offsets.set(n, pos);
    put(enc(`${n} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`));
    put(data);
    put(enc('\nendstream\nendobj\n'));
  };
  // Big streams first, written as they are made.
  const chunk = noise(contentBytes, 7).map((b) => (b === 0x0a || b === 0x0d ? 0x20 : b));
  for (let p = 0; p < pages; p++) {
    const ops = enc(`q 2 w 0 0 1 RG 100 100 m 2900 2000 l S Q BT /F1 36 Tf 120 2060 Td (Sheet E-${100 + p}) Tj ET\n%`);
    const data = new Uint8Array(ops.length + chunk.length + 1);
    data.set(ops, 0); data.set(chunk, ops.length); data[data.length - 1] = 0x0a;
    data[ops.length] = 0x30 + (p % 10); // each sheet its own bytes
    stream(contentNum(p), '', data);
    if (side) stream(imageNum(p), `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8`, noise(side * side, p));
  }
  for (const n of forms) stream(n, '/Type /XObject /Subtype /Form /BBox [0 0 60 60]', enc('1 0 0 RG 2 w 1 1 58 58 re S'));
  object(4, enc('<< /Title (Synthetic large set) /Producer (test) >>'));
  if (!xrefStream) {
    for (const [n, text] of small) object(n, enc(text));
    const max = next - 1;
    const xrefAt = pos;
    let table = `xref\n0 ${max + 1}\n0000000000 65535 f\r\n`;
    for (let n = 1; n <= max; n++) {
      const at = offsets.get(n);
      table += at == null ? '0000000000 00001 f\r\n' : `${String(at).padStart(10, '0')} 00000 n\r\n`;
    }
    put(enc(`${table}trailer\n<< /Size ${max + 1} /Root 1 0 R /Info 4 0 R /ID [<0123456789abcdef0123456789abcdef> <0123456789abcdef0123456789abcdef>] >>\nstartxref\n${xrefAt}\n%%EOF\n`));
  } else {
    // The dictionaries in object streams of up to 200 objects each.
    const numbers = [...small.keys()];
    for (let i = 0; i < numbers.length; i += 200) {
      const group = numbers.slice(i, i + 200);
      const stm = next++;
      let header = '';
      let body = '';
      group.forEach((n, k) => { header += `${n} ${body.length} `; body += `${small.get(n)}\n`; packed.set(n, [stm, k]); });
      const data = deflateSync(enc(header + body));
      stream(stm, `/Type /ObjStm /N ${group.length} /First ${header.length} /Filter /FlateDecode`, data);
    }
    const own = next++;
    const xrefAt = pos;
    const rows = [];
    for (let n = 0; n < own + 1; n++) {
      if (n === own) rows.push([1, xrefAt, 0]);
      else if (offsets.has(n)) rows.push([1, offsets.get(n), 0]);
      else if (packed.has(n)) rows.push([2, ...packed.get(n)]);
      else rows.push([0, 0, n === 0 ? 65535 : 1]);
    }
    const data = new Uint8Array(rows.length * 7);
    rows.forEach(([t, f2, f3], i) => {
      const p = i * 7;
      data[p] = t;
      data[p + 1] = Math.floor(f2 / 2 ** 24) & 255; data[p + 2] = (f2 >>> 16) & 255; data[p + 3] = (f2 >>> 8) & 255; data[p + 4] = f2 & 255;
      data[p + 5] = (f3 >> 8) & 255; data[p + 6] = f3 & 255;
    });
    const z = deflateSync(data);
    offsets.set(own, pos);
    put(enc(`${own} 0 obj\n<< /Type /XRef /Size ${own + 1} /W [1 4 2] /Root 1 0 R /Info 4 0 R /ID [<0123456789abcdef0123456789abcdef> <0123456789abcdef0123456789abcdef>] /Filter /FlateDecode /Length ${z.length} >>\nstream\n`));
    put(z);
    put(enc(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`));
  }
  closeSync(fd);
  return { length: pos, pages, objects: next };
}

/** A range source over a file on disk, read by range with its own handle. */
export class FileSource {
  constructor(handle, length, token) {
    this.handle = handle;
    this.length = length;
    this.token = token;
    this.bytesRead = 0;
    this.reads = 0;
  }

  static async open(file, token = 'read-1') {
    const { open } = await import('node:fs/promises');
    const handle = await open(file, 'r');
    const { size } = await handle.stat();
    return new FileSource(handle, size, token);
  }

  async read(begin, end) {
    end = Math.min(end, this.length);
    const out = new Uint8Array(end - begin);
    let at = 0;
    while (at < out.length) {
      const { bytesRead } = await this.handle.read(out, at, out.length - at, begin + at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    this.bytesRead += out.length;
    this.reads += 1;
    return out;
  }

  async close() { await this.handle.close(); }
}
