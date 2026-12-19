// Synthetic drawing sheets for the tests of the callers of a page's packed
// snap geometry (G-move, Dynamic Fill): rooms with door openings and columns,
// thin hatching, an unpainted clip path, a block of rooms turned by a cm
// transform, and as many loose lines as asked for, on a page turned by
// /Rotate with a nonzero origin. Read through PDF.js as the app reads it.

import { PDFDocument, rgb, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix,
  rectangle, clip, endPath, moveTo, lineTo, stroke, setLineWidth } from 'pdf-lib';

/**
 * PDF bytes. `loose`: random lines over the sheet (three snap points each,
 * about); `rooms`: [columns, rows] of 80 by 60 rooms; `rotate`: /Rotate.
 */
export async function roomSheet({ loose = 300, rooms = [7, 5], rotate = 90, seed = 7 } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([900, 640]);
  page.setMediaBox(-30, 20, 900, 640);
  page.setRotation(degrees(rotate));
  let s = seed;
  const r = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  const wall = (x1, y1, x2, y2, thickness = 1) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness, color: rgb(0, 0, 0) });
  const [cols, rows] = rooms;
  const ox = 20, oy = 60, w = 80, h = 60;
  for (let i = 0; i <= cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = ox + i * w, y = oy + j * h;
      // A door of 10 in every third inner wall.
      if (i > 0 && i < cols && (i + j) % 3 === 0) { wall(x, y, x, y + 20); wall(x, y + 30, x, y + h); } else wall(x, y, x, y + h);
    }
  }
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = ox + i * w, y = oy + j * h;
      if (j > 0 && j < rows && (i * 2 + j) % 4 === 0) { wall(x, y, x + 30, y); wall(x + 40, y, x + w, y); } else wall(x, y, x + w, y);
    }
  }
  // Columns (filled), and thin hatching in some rooms (Edge Sensitivity).
  for (let i = 1; i < cols; i++) for (let j = 1; j < rows; j++) page.drawRectangle({ x: ox + i * w - 3, y: oy + j * h - 3, width: 6, height: 6, color: rgb(0.3, 0.3, 0.3) });
  for (let k = 0; k < 6; k++) wall(ox + 85 + k * 9, oy + 65, ox + 85 + k * 9 + 20, oy + 115, 0.2);
  // An unpainted clip path across rooms: it never bounds a fill.
  page.pushOperators(pushGraphicsState(), rectangle(ox + 100, oy + 20, 150, 90), clip(), endPath(), popGraphicsState());
  // A block of rooms through a turned and scaled cm.
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(0.8, 0.6, -0.6, 0.8, 720, 80), setLineWidth(1));
  for (let k = 0; k <= 3; k++) {
    page.pushOperators(moveTo(k * 40, 0), lineTo(k * 40, 120), stroke(), moveTo(0, k * 40), lineTo(120, k * 40), stroke());
  }
  page.pushOperators(popGraphicsState());
  for (let i = 0; i < loose; i++) {
    const x = r() * 860 - 20, y = r() * 600 + 30;
    page.drawLine({ start: { x, y }, end: { x: x + (r() - 0.5) * 30, y: y + (r() - 0.5) * 30 }, thickness: r() * 2, color: rgb(0, 0, 0) });
  }
  return (await pdf.save()).slice();
}

/**
 * Opens `bytes` as the active document (app rotation `appRotation`), the
 * snap cache cleared. Returns { doc, pdfDoc, size: [width, height] of the
 * page in annotation space, close }.
 */
export async function openSheet({ bytes, appRotation = 90, state, extractor, pdfjs }) {
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, verbosity: 0 });
  const pdfDoc = await task.promise;
  state.documents = [{ id: `sheet-${Math.random()}`, filePath: null, pdfDoc, currentPage: 1, annotations: [],
    pageRotations: { 1: appRotation }, textEdits: [], selectedAnnotations: [] }];
  state.activeDocumentIndex = 0;
  extractor.clearPdfVectorCache();
  const page = await pdfDoc.getPage(1);
  const vp = page.getViewport({ scale: 1, rotation: (page.rotate + appRotation) % 360 });
  return { doc: state.documents[0], pdfDoc, size: [vp.width, vp.height], close: () => task.destroy() };
}

/** Whether two lists of numbers are the same doubles (0 and -0 apart). */
export function sameDoubles(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
