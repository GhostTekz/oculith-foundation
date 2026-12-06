// Test helpers for reading title blocks (title-block-read.js): synthetic
// drawing sets with a title block, made with pdf-lib, and their pages read
// with PDF.js as the app reads them. Generated PDFs only.

import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { modelViewport } from '../pdf/region-text.js';
import { orientedRuns } from './title-block-read.js';

export const SHEET = [1224, 792]; // a landscape sheet, in points

/**
 * Layout A: the title block along the bottom right, number under "SHEET NO.".
 * Boxes in model space (origin top left of the shown sheet).
 */
export const LAYOUT_A = Object.freeze({
  number: { x: 990, y: 718, width: 150, height: 34 },
  title: { x: 990, y: 650, width: 225, height: 26 },
});
/** Layout B (a consultant's sheets): the number top right, other fixed words. */
export const LAYOUT_B = Object.freeze({
  number: { x: 1040, y: 30, width: 150, height: 34 },
  title: { x: 840, y: 30, width: 190, height: 34 },
});

// Text at (x, y) of the landscape sheet as it is shown (origin bottom left).
// On a page whose media is upright and turned by /Rotate 90 (as some plot
// drivers write a landscape sheet), the same place in the page's own space.
function writer(page, turned) {
  if (!turned) return (text, x, y, size, font) => page.drawText(text, { x, y, size, font });
  return (text, x, y, size, font) => page.drawText(text, { x: SHEET[1] - y, y: x, size, font, rotate: degrees(90) });
}

function drawLayoutA(t, fonts, sheet) {
  const { regular, bold } = fonts;
  t('NORTHWIND ENGINEERS', 1000, 220, 9, bold);
  t('PROJECT', 1000, 190, 7, regular);
  t('DATA HALL B', 1000, 176, 10, regular);
  t('SHEET TITLE', 1000, 150, 7, regular);
  if (sheet.title) t(sheet.title, 1000, 125, 12, regular);
  t('DRAWN BY', 1000, 104, 7, regular);
  t('CHECKED BY', 1100, 104, 7, regular);
  t('SHEET NO.', 1000, 80, 7, regular);
  if (sheet.split) {
    // The number in two runs that touch: another font for the digits.
    const head = sheet.split[0];
    t(head, 1000, 50, 18, bold);
    t(sheet.split[1], 1000 + bold.widthOfTextAtSize(head, 18) + (sheet.gap || 0), 50, 18, regular);
  } else if (sheet.number) {
    t(sheet.number, sheet.numberX ?? 1000, 50, 18, bold);
  }
}

function drawLayoutB(t, fonts, sheet) {
  const { regular, bold } = fonts;
  t('CONSULTANT', 850, 770, 7, regular);
  t('DRAWING', 1050, 770, 7, regular);
  t('HARBOR FIRE PROTECTION', 850, 720, 9, bold);
  if (sheet.title) t(sheet.title, 850, 740, 12, regular);
  if (sheet.number) t(sheet.number, 1050, 738, 18, bold);
}

/**
 * A set: one page per entry of `sheets`:
 *   { number, title, layout: 'A' | 'B' | 'none', split?: [head, tail], gap?,
 *     numberX?, noText?: true, body?: string,
 *     turned?: true   the media is upright and /Rotate 90 shows it landscape,
 *     rotate?: 90     /Rotate on a landscape media: the sheet is shown on its side }
 */
export async function titleBlockSet(sheets) {
  const pdf = await PDFDocument.create();
  const fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  for (const sheet of sheets) {
    const page = pdf.addPage(sheet.turned ? [SHEET[1], SHEET[0]] : SHEET);
    if (sheet.turned) page.setRotation(degrees(90));
    else if (sheet.rotate) page.setRotation(degrees(sheet.rotate));
    page.drawRectangle({ x: 20, y: 20, width: page.getWidth() - 40, height: page.getHeight() - 40, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    if (sheet.noText) continue;
    const t = writer(page, !!sheet.turned);
    if (sheet.body !== '') t(sheet.body || 'GENERAL NOTES', 60, 700, 10, fonts.regular);
    if (sheet.layout === 'B') drawLayoutB(t, fonts, sheet);
    else if (sheet.layout !== 'none') drawLayoutA(t, fonts, sheet);
  }
  return new Uint8Array(await pdf.save());
}

/** The width of `text` in Helvetica Bold at `size` (to set a number against a box edge). */
export async function boldWidth(text, size) {
  const pdf = await PDFDocument.create();
  return (await pdf.embedFont(StandardFonts.HelveticaBold)).widthOfTextAtSize(text, size);
}

/** A page with text set on its side (reading upwards), two lines of two runs each. */
export async function sidewaysSet() {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage(SHEET);
  const up = (text, x, y, size, font) => page.drawText(text, { x, y, size, font, rotate: degrees(90) });
  // First line (left), reading upwards: "E-" then "301". Second line to its right.
  up('E-', 1100, 100, 18, bold);
  up('301', 1100, 100 + bold.widthOfTextAtSize('E-', 18), 18, regular);
  up('RISER', 1130, 100, 12, regular);
  up('DIAGRAM', 1130, 100 + regular.widthOfTextAtSize('RISER ', 12), 12, regular);
  page.drawText('GENERAL NOTES', { x: 60, y: 700, size: 10, font: regular });
  return new Uint8Array(await pdf.save());
}

/**
 * The pages of `bytes` as the app reads them: `{ page, width, height, runs,
 * hasText }` in model space (scale 1, /Rotate applied).
 */
export async function readPages(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = modelViewport(page, 0);
      const { items } = await page.getTextContent();
      pages.push({ page: p, width: viewport.width, height: viewport.height, runs: orientedRuns(items, viewport),
        hasText: items.some((item) => item.str && item.str.trim()) });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
