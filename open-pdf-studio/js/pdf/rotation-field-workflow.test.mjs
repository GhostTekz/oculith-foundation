// Rotate View and Rotate Page on the same marked drawing, the way a field user
// does it: a calibrated length measurement snapped to linework on a cropped
// sheet is saved as the baseline; one copy gets Rotate View +90, the other the
// real Rotate Page command +90. Each copy gets an unrelated markup, is saved,
// reopened, edited away from the landmark and saved again.
//
// The checks read the saved bytes with pdf-lib, independently of the app's
// loader: /Rotate, the line's end points in PDF user space (the linework never
// moves there, whatever /Rotate says), the markup's /NM, the annotation count
// and the stored measurement value.

import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { PDFDocument, PDFName, degrees, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { renderPagePng } from '../../scripts/pdfium-page-png.mjs';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();

const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { zetWeergaveRotatie } = await import('./weergave-draaien.js');
const { rotatePage } = await import('./renderer.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const PATH = 'C:/field/sheet.pdf';
// CropBox with a nonzero origin: x 100..460, y 150..410 in PDF user space.
const CROP = { x: 100, y: 150, width: 360, height: 260 };
// The landmark: a 144 pt horizontal line, printed in the content stream.
const P1 = { x: 150, y: 200 };
const P2 = { x: 294, y: 200 };
// 1:48 → 1 pt = 48/72 in = 2/3 in = 1/18 ft, so 144 pt = 8 ft.
const FT_PER_PT = 1 / 18;
const EXPECTED_FT = 8;
// Tolerances: coordinates are written with at most a few decimals; 0.01 pt is
// far below any visible or measurable shift. Lengths: 0.0001 ft absolute.
const TOL_PT = 0.01;
const TOL_FT = 0.0001;
// The scale 1/18 is stored as a PDF real; 1e-9 ft/pt covers its written
// decimals and still fails any other calibration.

async function sheet(nativeRotation) {
  const lib = await PDFDocument.create();
  const page = lib.addPage([600, 800]);
  page.setCropBox(CROP.x, CROP.y, CROP.width, CROP.height);
  page.drawLine({ start: P1, end: P2, thickness: 1, color: rgb(0, 0, 0) });
  page.drawLine({ start: { x: P1.x, y: P1.y + 40 }, end: { x: P1.x, y: P1.y + 100 }, thickness: 0.5, color: rgb(0, 0, 0) });
  if (nativeRotation) page.setRotation(degrees(nativeRotation));
  return new Uint8Array(await lib.save());
}

/** PDF user space → the annotation model: the page's own viewport (CropBox, /Rotate, y down). */
async function toModel(reader, p) {
  const viewport = (await reader.getPage(1)).getViewport({ scale: 1 });
  const [x, y] = viewport.convertToViewportPoint(p.x, p.y);
  return { x, y };
}

/** Raw facts from the bytes, read with pdf-lib only. */
async function raw(bytes) {
  const lib = await PDFDocument.load(bytes.slice());
  const page = lib.getPage(0);
  const annots = page.node.Annots();
  const list = [];
  for (let i = 0; i < (annots?.size() ?? 0); i++) {
    const dict = lib.context.lookup(annots.get(i));
    const subtype = dict.get(PDFName.of('Subtype'))?.toString();
    if (subtype === '/Popup') continue;
    const nm = dict.get(PDFName.of('NM'));
    const L = dict.get(PDFName.of('L'));
    const measure = dict.get(PDFName.of('Measure'));
    const fmt = measure ? lib.context.lookup(lib.context.lookup(measure).get(PDFName.of('X'))).get(0) : null;
    const fmtDict = fmt ? lib.context.lookup(fmt) : null;
    list.push({
      subtype,
      nm: nm ? (nm.decodeText?.() ?? nm.toString()) : null,
      line: L ? L.asArray().map((n) => n.asNumber()) : null,
      scale: fmtDict ? fmtDict.get(PDFName.of('C')).asNumber() : null,
      unit: fmtDict ? fmtDict.get(PDFName.of('U')).decodeText() : null,
      contents: dict.get(PDFName.of('Contents'))?.decodeText?.() ?? null,
    });
  }
  return { rotate: page.getRotation().angle, annots: list };
}

/** Reopen the bytes into the app model, the way the loader converts each annotation. */
async function reopenModel(bytes) {
  const lib = await PDFDocument.load(bytes.slice());
  const colors = await extractAnnotationColors(1, lib);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const reader = await task.promise;
  const page = await reader.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const out = [];
  for (const a of await page.getAnnotations()) {
    if (a.subtype === 'Popup') continue;
    const model = await convertPdfAnnotation(a, 1, viewport, new Map(), colors);
    if (model) out.push(model);
  }
  return { annotations: out, reader, task };
}

/** An open document on PATH backed by `bytes`, with the saver writing into `files`. */
async function openDoc(bytes) {
  const files = new Map([[PATH, bytes]]);
  const cache = new Map([[PATH, bytes]]);
  const { annotations, reader, task } = await reopenModel(bytes);
  const doc = { id: `field-${Math.random()}`, filePath: PATH, pdfDoc: reader, currentPage: 1,
    annotations, pageRotations: {}, viewRotation: 0, _annotationPagesReady: new Set([1]), textEdits: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: (p) => cache.get(p),
    setCachedPdfBytes: (p, data) => { cache.set(p, data); },
    writeBinaryFileAtomic: (p, data) => { files.set(p, data.slice()); return true; },
    saveFileDialog: async () => null,
    bevestigOpslaanMetHandtekeningen: async () => true,
    opslaanAlsStandaardPad: (target) => target.filePath,
    reloadFromBytes: async (data, anns, rotations, pg, _update, target) => {
      cache.set(target.filePath, data.slice());
      target.annotations = anns;
      target.pageRotations = rotations;
      target.currentPage = pg;
    },
  } };
  // The store hands back its own wrapper; the saver checks that one.
  return { doc: state.documents[0], files, reader, close: () => task.destroy() };
}

// Appearance, read by a second reader (PDFium): render the page with and
// without annotations at 2 px/pt and ask how much of the printed landmark has
// the markup's red ink on it or within 2 px. Its geometry comes from pdf.js's
// viewport of the same bytes (CropBox and /Rotate applied), not from the app.
const DPI = 144;
async function rgba(bytes, annotations) {
  const png = await renderPagePng(bytes, { dpi: DPI, annotations });
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}
async function landmarkInkCoverage(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  let a; let b;
  try {
    const viewport = (await (await task.promise).getPage(1)).getViewport({ scale: DPI / 72 });
    a = viewport.convertToViewportPoint(P1.x, P1.y);
    b = viewport.convertToViewportPoint(P2.x, P2.y);
  } finally {
    await task.destroy();
  }
  const plain = await rgba(bytes, false);
  const marked = await rgba(bytes, true);
  assert.equal(plain.width, marked.width);
  const { width, height, channels } = plain;
  const px = (img, x, y) => { const i = (y * width + x) * channels; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
  // Antialiased edges count: anything clearly darker than paper; ink that is clearly red.
  const dark = (x, y) => { const [r, g, bl] = px(plain, x, y); return Math.max(r, g, bl) < 200; };
  const red = (x, y) => { const [r, g, bl] = px(marked, x, y); return r - g > 60 && r - bl > 60; };
  const dx = b[0] - a[0]; const dy = b[1] - a[1]; const len2 = dx * dx + dy * dy;
  const nearSegment = (x, y) => {
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2));
    return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)) <= 2;
  };
  let landmark = 0; let covered = 0;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - 3)); const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0]) + 3));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - 3)); const y1 = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1]) + 3));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!dark(x, y) || !nearSegment(x, y)) continue;
      landmark++;
      let hit = false;
      for (let v = -2; v <= 2 && !hit; v++) {
        for (let u = -2; u <= 2 && !hit; u++) {
          const xx = x + u; const yy = y + v;
          if (xx >= 0 && yy >= 0 && xx < width && yy < height && red(xx, yy)) hit = true;
        }
      }
      if (hit) covered++;
    }
  }
  assert.ok(landmark >= 200, `the printed landmark is visible (${landmark} px)`);
  return covered / landmark;
}
async function assertInkOnLandmark(bytes, label) {
  const coverage = await landmarkInkCoverage(bytes);
  assert.ok(coverage >= 0.9, `${label}: ${(coverage * 100).toFixed(1)} % of the printed line has the markup's ink on it (want ≥ 90 %)`);
}

async function save(doc, files) {
  doc.modified = true;
  assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }, doc), true, 'the save succeeds');
  return files.get(PATH);
}

function assertLandmark(facts, label) {
  const lines = facts.annots.filter((a) => a.line);
  assert.equal(lines.length, 1, `${label}: one length measurement`);
  const [x1, y1, x2, y2] = lines[0].line;
  for (const [got, want, k] of [[x1, P1.x, 'x1'], [y1, P1.y, 'y1'], [x2, P2.x, 'x2'], [y2, P2.y, 'y2']]) {
    assert.ok(Math.abs(got - want) <= TOL_PT, `${label}: /L ${k} = ${got}, the linework is at ${want} (±${TOL_PT} pt)`);
  }
  // The length from the stored points and the stored scale, not from the label.
  const m = lines[0];
  assert.equal(m.unit, 'ft', `${label}: unit`);
  assert.ok(Math.abs(m.scale - FT_PER_PT) <= 1e-9, `${label}: scale ${m.scale} ft/pt, set ${FT_PER_PT}`);
  const ft = Math.hypot(x2 - x1, y2 - y1) * m.scale;
  assert.ok(Math.abs(ft - EXPECTED_FT) <= TOL_FT, `${label}: ${ft} ft, expected ${EXPECTED_FT} ft (±${TOL_FT})`);
  assert.equal(m.contents, `${EXPECTED_FT.toFixed(4)} ft`, `${label}: the label`);
  return m;
}

async function markedBaseline(nativeRotation) {
  const { doc, files, reader, close } = await openDoc(await sheet(nativeRotation));
  try {
    // Snap the ends to the printed line: its PDF points through the page's
    // own viewport. The checks below look in PDF user space only.
    const a = await toModel(reader, P1);
    const b = await toModel(reader, P2);
    const measure = createAnnotation({ type: 'measureDistance', page: 1,
      startX: a.x, startY: a.y, endX: b.x, endY: b.y,
      strokeColor: '#ff0000', color: '#ff0000', lineWidth: 1,
      measureScale: FT_PER_PT, measureUnit: 'ft', measurePrecision: 4,
      measureValue: EXPECTED_FT, measureText: `${EXPECTED_FT.toFixed(4)} ft` });
    doc.annotations = [measure];
    return await save(doc, files);
  } finally {
    await close();
  }
}

for (const native of [0, 90, 270]) {
  test(`/Rotate ${native} baseline: the measurement sits on the linework with an /NM and 8 ft`, async () => {
    const facts = await raw(await markedBaseline(native));
    assert.equal(facts.rotate, native);
    const m = assertLandmark(facts, 'baseline');
    assert.ok(m.nm, 'the measurement has an /NM');
    assert.equal(facts.annots.length, 1);
  });

  test(`/Rotate ${native}: Rotate View +90 leaves the file's page and the markup alone through two saves`, async () => {
    const baseline = await markedBaseline(native);
    const before = await raw(baseline);
    const nm = assertLandmark(before, 'baseline').nm;

    const { doc, files, close } = await openDoc(baseline);
    try {
      const turned = await zetWeergaveRotatie(90, {
        document: () => doc, viewportToontDocument: () => false,
        draaiViewport: () => {}, tekenEnkelePagina: async () => {}, tekenDoorlopend: async () => {}, naWijziging: () => {},
      });
      assert.equal(turned, true);
      assert.equal(doc.viewRotation, 90);
      doc.annotations.push(createAnnotation({ type: 'box', page: 1, x: 250, y: 20, width: 40, height: 20,
        color: '#275ca1', strokeColor: '#275ca1', lineWidth: 1 }));
      const first = await raw(await save(doc, files));
      assert.equal(first.rotate, native, 'view rotation is not written as /Rotate');
      assert.equal(assertLandmark(first, 'first save').nm, nm, 'same /NM');
      assert.equal(first.annots.length, 2, 'baseline + the one added box');
    } finally {
      await close();
    }

    const { doc: again, files: files2, close: close2 } = await openDoc(files.get(PATH));
    try {
      const box = again.annotations.find((a) => a.type === 'box');
      assert.ok(box, 'the box came back');
      box.strokeColor = '#a12727';
      box.color = '#a12727';
      const second = await raw(await save(again, files2));
      assert.equal(second.rotate, native);
      const m = assertLandmark(second, 'second save');
      assert.equal(m.nm, nm, 'same /NM after the second save');
      assert.equal(second.annots.length, 2, 'no duplicate');
      await assertInkOnLandmark(files2.get(PATH), 'second save, drawn by PDFium');
    } finally {
      await close2();
    }
  });

  test(`/Rotate ${native}: Rotate Page +90 turns the sheet once and keeps the markup on the linework through two saves`, async () => {
    const baseline = await markedBaseline(native);
    const nm = assertLandmark(await raw(baseline), 'baseline').nm;

    const { doc, files, close } = await openDoc(baseline);
    try {
      await rotatePage(90, 1, { tekenen: false });
      assert.equal(doc.pageRotations[1], 90, 'the page edit is held by the app until the save');
      doc.annotations.push(createAnnotation({ type: 'box', page: 1, x: 20, y: 20, width: 40, height: 20,
        color: '#275ca1', strokeColor: '#275ca1', lineWidth: 1 }));
      const first = await raw(await save(doc, files));
      assert.equal(first.rotate, (native + 90) % 360, '/Rotate advanced once');
      assert.equal(assertLandmark(first, 'first save').nm, nm, 'same /NM');
      assert.equal(first.annots.length, 2, 'baseline + the one added box');
    } finally {
      await close();
    }

    const { doc: again, files: files2, close: close2 } = await openDoc(files.get(PATH));
    try {
      const box = again.annotations.find((a) => a.type === 'box');
      assert.ok(box, 'the box came back');
      box.strokeColor = '#a12727';
      box.color = '#a12727';
      const second = await raw(await save(again, files2));
      assert.equal(second.rotate, (native + 90) % 360, 'the second save does not rotate again');
      const m = assertLandmark(second, 'second save');
      assert.equal(m.nm, nm, 'same /NM after the second save');
      assert.equal(second.annots.length, 2, 'no duplicate');
      await assertInkOnLandmark(files2.get(PATH), 'second save, drawn by PDFium');
    } finally {
      await close2();
    }
  });
}

// Control: the checks above must catch a markup that left its linework. Here
// the page is turned without turning its markups (the rotation alone is
// recorded, as a broken command would). The saved line is then off the
// printed line, and assertLandmark must say so.
test('control: a page turned without its markups is caught as a displaced measurement', async () => {
  const baseline = await markedBaseline(0);
  const { doc, files, close } = await openDoc(baseline);
  try {
    doc.pageRotations = { 1: 90 };
    const saved = await raw(await save(doc, files));
    assert.equal(saved.rotate, 90);
    assert.throws(() => assertLandmark(saved, 'broken rotation'), /the linework is at/);
    const coverage = await landmarkInkCoverage(files.get(PATH));
    assert.ok(coverage < 0.2, `the broken file's ink is off the line (${(coverage * 100).toFixed(1)} %)`);
  } finally {
    await close();
  }
});
