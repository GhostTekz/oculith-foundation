// A drawing whose pages exercise what a page's geometry is made of: a plain
// sheet, a turned sheet with a CropBox off the origin and a form XObject,
// and a sheet that inherits its box, turn and resources from the page tree.
// Every page has a markup pointing back at it (not geometry). With
// `objectStreams` false the file has a classic cross-reference table.
import { PDFDocument, PDFName, PDFNumber } from 'pdf-lib';

const N = (name) => PDFName.of(name);

function lines(seed, count) {
  let body = '';
  for (let i = 0; i < count; i++) {
    body += `${(i * 7 + seed * 13) % 397} ${(i * 11) % 293} m ${(i * 5 + seed) % 389} ${(i * 3 + seed * 17) % 291} l S\n`;
  }
  return body;
}

export async function geometryDrawing({ objectStreams = true, pages = 3 } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const ctx = pdf.context;
  const root = pdf.catalog.lookup(N('Pages'));
  // Inherited by the pages that do not say otherwise.
  root.set(N('MediaBox'), ctx.obj([0, 0, 700, 520]));
  root.set(N('Rotate'), PDFNumber.of(270));
  root.set(N('Resources'), ctx.obj({ ExtGState: { GI: { LW: 3, AIS: false, SA: true } } }));
  const stream = (text, dict = {}) => ctx.register(ctx.flateStream(new TextEncoder().encode(text), dict));
  for (let p = 0; p < pages; p++) {
    const page = pdf.addPage([400 + p, 300]);
    const kind = p % 3;
    if (kind === 0) {
      page.node.set(N('Contents'), stream(`q 0 0 0 RG ${p + 1} w 10 10 m ${100 + p} ${20 + p} l S Q\n${lines(p, 120)}`));
    } else if (kind === 1) {
      const form = stream(`0 0 1 RG 0 0 m 40 0 l 40 40 l h S\n${lines(p + 5, 30)}`,
        { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50] });
      page.node.set(N('MediaBox'), ctx.obj([0, 0, 600, 500]));
      page.node.set(N('CropBox'), ctx.obj([50, 60, 500, 400]));
      page.node.set(N('Rotate'), PDFNumber.of(90));
      page.node.set(N('Resources'), ctx.obj({ XObject: { F1: form }, ExtGState: { G0: { LW: 2, AIS: false } } }));
      // Two content streams: the second draws the form twice.
      page.node.set(N('Contents'), ctx.obj([
        stream(`/G0 gs 1 0 0 RG 60 70 m 300 380 l S\n${lines(p, 80)}`),
        stream('q 1 0 0 1 100 100 cm /F1 Do Q q 1 0 0 1 200 150 cm /F1 Do Q\n'),
      ]));
    } else {
      for (const key of ['MediaBox', 'Rotate', 'Resources']) page.node.delete(N(key));
      page.node.set(N('Contents'), stream(`/GI gs ${lines(p + 9, 90)}`));
    }
    const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [0, 0, 10, 10], P: page.ref }));
    page.node.set(N('Annots'), ctx.obj([annot]));
  }
  return pdf.save({ useObjectStreams: objectStreams });
}

/** A range source over `bytes`, counting what is read. */
export function memorySource(bytes) {
  const source = {
    length: bytes.length, bytesRead: 0, reads: 0,
    async read(a, b) { source.reads += 1; source.bytesRead += Math.min(bytes.length, b) - a; return bytes.slice(a, Math.min(bytes.length, b)); },
  };
  return source;
}
