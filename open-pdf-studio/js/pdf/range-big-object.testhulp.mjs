// Test helpers for a set holding one stream too long to read in one piece
// on a tablet (range-document.js SAVE_READ_MAX_BYTES). The set is made at
// test time in the size asked for: nothing large is committed. Generated
// PDFs only.

/** A source over `bytes` that answers at most `largest` bytes per read, as a tablet's staged copy does. */
export function cappedSource(bytes, { largest = 64 * 1024 * 1024, token = 'read-1' } = {}) {
  return {
    length: bytes.length,
    token,
    reads: [],
    async read(begin, end) {
      end = Math.min(end, bytes.length);
      this.reads.push([begin, end]);
      // The staged read's answer to a longer range: its first `largest` bytes.
      const got = Math.min(end - begin, largest);
      if (got !== end - begin) throw new Error(`staged read ${begin}-${end}: ${got} bytes`);
      return bytes.slice(begin, end);
    },
    get largestReadDone() { return this.reads.reduce((m, [b, e]) => Math.max(m, e - b), 0); },
  };
}

/** The stored bytes of the long stream: a pattern, the same for the same length. */
export function bigData(n) {
  const out = new Uint8Array(n);
  let x = 0x9e3779b9;
  for (let i = 0; i < n; i += 4) {
    x = (x * 1664525 + 1013904223) >>> 0;
    out[i] = x & 0xff;
    if (i + 1 < n) out[i + 1] = (x >>> 8) & 0xff;
    if (i + 2 < n) out[i + 2] = (x >>> 16) & 0xff;
    if (i + 3 < n) out[i + 3] = x >>> 24;
  }
  return out;
}

const enc = (s) => new TextEncoder().encode(s);

/**
 * A drawing set of `pages` sheets with one stream of `bigBytes` stored
 * bytes, which takes the HIGHEST object number of the file. `where` it is:
 * - 'attachment': an attached file listed in the catalog's /EmbeddedFiles
 * - 'stamp': a picture in the appearance of a stamp markup on sheet 1
 * - 'pieceinfo': private data of sheet 1 (/PieceInfo)
 * - 'page': a picture sheet 1 draws (its /Resources: a save never reads it);
 *   `drawnBy` other sheets (1-based) that draw it as well
 * - 'fileattachment': the file of a File Attachment markup on sheet 1
 * Classic cross-reference table. Resolves to { bytes, big: { n, offset, end } }:
 * the long object's number and its bytes in the file ([offset, end), from
 * "n 0 obj" to "endobj").
 */
export function bigObjectSet({ pages = 3, bigBytes = 1024 * 1024, where = 'attachment', width = 4096, drawnBy = [1] } = {}) {
  if (bigBytes % width) throw new Error('bigBytes must be a whole number of rows');
  const objects = new Map(); // n -> Uint8Array (body between "obj" and "endobj")
  const pageNum = (p) => 5 + p * 2;
  const contentNum = (p) => 6 + p * 2;
  let next = 5 + pages * 2;
  const extra = []; // [n, body]
  const big = next + 4; // past every other object
  const imageDict = `/Type /XObject /Subtype /Image /Width ${width} /Height ${bigBytes / width} /ColorSpace /DeviceGray /BitsPerComponent 8`;
  let catalogExtra = '';
  let page1Extra = '';
  let page1Resources = '';
  let page1Draw = '';
  if (where === 'attachment') {
    const spec = next++;
    extra.push([spec, `<< /Type /Filespec /F (scan-E-201.tif) /UF (scan-E-201.tif) /EF << /F ${big} 0 R >> >>`]);
    catalogExtra = ` /Names << /EmbeddedFiles << /Names [(scan-E-201.tif) ${spec} 0 R] >> >>`;
  } else if (where === 'stamp') {
    const form = next++;
    const annot = next++;
    const ops = 'q 300 0 0 200 0 0 cm /Im0 Do Q';
    extra.push([form, `<< /Type /XObject /Subtype /Form /BBox [0 0 300 200] /Resources << /XObject << /Im0 ${big} 0 R >> >> /Length ${ops.length} >>\nstream\n${ops}\nendstream`]);
    extra.push([annot, `<< /Type /Annot /Subtype /Stamp /Rect [500 300 800 500] /NM (scan-stamp-1) /Name /Draft /AP << /N ${form} 0 R >> >>`]);
    page1Extra = ` /Annots [${annot} 0 R]`;
  } else if (where === 'pieceinfo') {
    page1Extra = ` /PieceInfo << /OcuTest << /LastModified (D:20261210120000Z) /Private ${big} 0 R >> >>`;
  } else if (where === 'page') {
    page1Resources = ` /XObject << /Im1 ${big} 0 R >>`;
    page1Draw = ' q 400 0 0 300 600 200 cm /Im1 Do Q';
  } else if (where === 'fileattachment') {
    const spec = next++;
    const annot = next++;
    extra.push([spec, `<< /Type /Filespec /F (scan-E-201.tif) /UF (scan-E-201.tif) /EF << /F ${big} 0 R >> >>`]);
    extra.push([annot, `<< /Type /Annot /Subtype /FileAttachment /Rect [500 300 520 320] /NM (attached-scan-1) /Name /Paperclip /FS ${spec} 0 R /Contents (Scan of E-201) >>`]);
    page1Extra = ` /Annots [${annot} 0 R]`;
  } else {
    throw new Error(`where: ${where}`);
  }
  objects.set(1, enc(`<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>`));
  objects.set(2, enc(`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, p) => `${pageNum(p)} 0 R`).join(' ')}] >>`));
  objects.set(3, enc('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
  objects.set(4, enc('<< /Title (Synthetic scanned set) /Producer (test) >>'));
  for (let p = 0; p < pages; p++) {
    const draws = where === 'page' ? drawnBy.includes(p + 1) : p === 0;
    const draw = `BT /F1 24 Tf 60 740 Td (Sheet E-${201 + p} RISER DIAGRAM) Tj ET q 1 w 20 20 1150 800 re S Q${draws ? page1Draw : ''}`;
    objects.set(pageNum(p), enc(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1191 842] /Contents ${contentNum(p)} 0 R `
      + `/Resources << /Font << /F1 3 0 R >>${draws ? page1Resources : ''} >>${p === 0 ? page1Extra : ''} >>`));
    objects.set(contentNum(p), enc(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
  }
  for (const [n, body] of extra) objects.set(n, enc(body));
  const bigDict = where === 'attachment' || where === 'fileattachment'
    ? `/Type /EmbeddedFile /Subtype /image#2Ftiff /Params << /Size ${bigBytes} >>` : imageDict;
  const bigHead = enc(`<< ${bigDict} /Length ${bigBytes} >>\nstream\n`);
  const bigTail = enc('\nendstream');
  // The file.
  const parts = [enc('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  let pos = parts[0].length;
  const offsets = new Map();
  const put = (b) => { parts.push(b); pos += b.length; };
  for (const n of [...objects.keys()].sort((a, b) => a - b)) {
    offsets.set(n, pos);
    put(enc(`${n} 0 obj\n`)); put(objects.get(n)); put(enc('\nendobj\n'));
  }
  const bigOffset = pos;
  offsets.set(big, pos);
  put(enc(`${big} 0 obj\n`)); put(bigHead); put(bigData(bigBytes)); put(bigTail); put(enc('\nendobj\n'));
  const bigEnd = pos - 1; // "endobj" ends before the line feed
  const xref = pos;
  const lines = ['xref', `0 ${big + 1}`, '0000000000 65535 f\r'];
  for (let n = 1; n <= big; n++) {
    lines.push(offsets.has(n) ? `${String(offsets.get(n)).padStart(10, '0')} 00000 n\r` : '0000000000 65535 f\r');
  }
  lines.push('trailer', `<< /Size ${big + 1} /Root 1 0 R /Info 4 0 R /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>] >>`,
    'startxref', String(xref), '%%EOF', '');
  put(enc(lines.join('\n')));
  const bytes = new Uint8Array(pos);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  return { bytes, big: { n: big, offset: bigOffset, end: bigEnd } };
}
