// A synthetic 500-sheet drawing set for the tablet sheet index: eight
// disciplines, sheet numbers as PDF page labels, a title block with the
// number and a title on every sheet. Nothing but generated boxes and text.
//
//   node scripts/sheet-index-fixture.mjs <out.pdf> [--unnamed]
//
// Sheets, in page order (number = letter, "-", 100 + its place in the group):
//   G-101..G-110   pages   1-10      S-101..S-160   pages 161-220
//   C-101..C-130   pages  11-40      M-101..M-190   pages 221-310
//   A-101..A-220   pages  41-160     P-101..P-140   pages 311-350
//   E-101..E-220   pages 351-470     T-101..T-130   pages 471-500
// so E-201 is page 451 and page 37 is C-127. --unnamed leaves the page
// labels out (every sheet is then "Page N").
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writePageLabels } from '../js/pdf/page-labels.js';

export const DISCIPLINES = [['G', 10, 'GENERAL NOTES'], ['C', 30, 'SITE PLAN'], ['A', 120, 'FLOOR PLAN'], ['S', 60, 'FRAMING PLAN'],
  ['M', 90, 'HVAC PLAN'], ['P', 40, 'PLUMBING PLAN'], ['E', 120, 'LIGHTING PLAN'], ['T', 30, 'TELECOM PLAN']];

/** The sheets in set order: [{ number, title }] (500 of them). */
export function sheetList() {
  const out = [];
  for (const [letter, count, title] of DISCIPLINES) {
    for (let i = 1; i <= count; i++) {
      out.push({ number: `${letter}-${100 + i}`, title: `${title} - LEVEL ${((i - 1) % 6) + 1} AREA ${String.fromCharCode(65 + ((i - 1) % 4))}` });
    }
  }
  return out;
}

/** The set as PDF bytes; `labelled` writes the sheet numbers as page labels. */
export async function sheetSetPdf(sheets = sheetList(), labelled = true) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const black = rgb(0, 0, 0);
  for (const s of sheets) {
    const p = doc.addPage([1224, 792]);
    p.drawRectangle({ x: 36, y: 36, width: 1152, height: 720, borderWidth: 1.5, borderColor: black });
    p.drawRectangle({ x: 972, y: 36, width: 216, height: 120, borderWidth: 1, borderColor: black });
    p.drawText(s.title, { x: 980, y: 120, size: 8, font });
    p.drawText(s.number, { x: 980, y: 52, size: 26, font });
  }
  if (labelled) writePageLabels(doc, sheets.map((s) => s.number));
  return doc.save();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2];
  if (!out) throw new Error('Usage: node scripts/sheet-index-fixture.mjs <out.pdf> [--unnamed]');
  const bytes = await sheetSetPdf(sheetList(), !process.argv.includes('--unnamed'));
  await writeFile(out, bytes);
  console.log(`${out}: ${sheetList().length} sheets, ${bytes.length} bytes`);
}
