// Saved annotations and the snap geometry. A markup saved in the PDF by
// another program has an appearance stream drawn in its own form space (its
// BBox, often at 0,0) and placed on its /Rect by the transform PDF.js hands
// over with beginAnnotation. Read as line work it lies where the markup is
// drawn, on a rotated and on a cropped sheet too, never at the page origin.
// The snap geometry (Snap to Content) reads the page's own content alone:
// every markup the sheet shows is a markup model, snapped to through Snap to
// Markup, and an annotation that is not a model is not drawn at all.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { extractPageGeometry, ensurePdfVectorGeometry, clearPdfVectorCache } = await import('./pdf-snap-extractor.js');
const { state } = await import('../core/state.js');
const { PDFDocument, PDFName, rgb } = await import('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const RECT = [200, 150, 280, 190];

/**
 * A 400 x 300 sheet with a black line in its content and a red square
 * annotation on RECT, its appearance drawn in form space from 0,0.
 * `matrix` gives the appearance a /Matrix (its BBox then sized to fit).
 */
async function sheet({ rotate = 0, crop = null, matrix = null } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  page.drawLine({ start: { x: 20, y: 100 }, end: { x: 380, y: 100 }, thickness: 1, color: rgb(0, 0, 0) });
  if (rotate) page.node.set(PDFName.of('Rotate'), pdf.context.obj(rotate));
  if (crop) page.node.set(PDFName.of('CropBox'), pdf.context.obj(crop));
  const [w, h] = matrix ? [40, 80] : [80, 40];
  const dict = { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h] };
  if (matrix) dict.Matrix = matrix;
  const ap = pdf.context.stream(`1 0 0 RG 1 w 0 0 ${w} ${h} re S`, dict);
  const annot = pdf.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: RECT, C: [1, 0, 0], F: 4, AP: { N: pdf.context.register(ap) } });
  page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(annot)]));
  return pdf.save();
}

async function open(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdfDoc = await task.promise;
  clearPdfVectorCache();
  state.documents = [{ id: 'annot-snap', filePath: null, pdfDoc, currentPage: 1, annotations: [], pageRotations: {}, textEdits: [] }];
  state.activeDocumentIndex = 0;
  const page = await pdfDoc.getPage(1);
  return { doc: state.documents[0], viewport: page.getViewport({ scale: 1 }), close: async () => { state.documents = []; clearPdfVectorCache(); await task.destroy(); } };
}

const near = (p, q, tol = 0.01) => Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol;
const ends = (edges) => edges.flatMap((e) => [[e.x1, e.y1], [e.x2, e.y2]]);
const corners = (viewport) => [[RECT[0], RECT[1]], [RECT[2], RECT[1]], [RECT[2], RECT[3]], [RECT[0], RECT[3]]]
  .map(([x, y]) => viewport.convertToViewportPoint(x, y));

const CASES = [
  ['an upright sheet', {}],
  ['a sheet turned 90 degrees (/Rotate)', { rotate: 90 }],
  ['a sheet with a CropBox away from the origin', { crop: [50, 40, 350, 260] }],
  ['a turned sheet with a CropBox away from the origin', { rotate: 270, crop: [50, 40, 350, 260] }],
  ['an appearance with its own /Matrix', { matrix: [0, 1, -1, 0, 0, 0] }],
];

for (const [name, opts] of CASES) {
  test(`line work: a saved markup's appearance lies on its /Rect, never at the origin (${name})`, async () => {
    const { doc, viewport, close } = await open(await sheet(opts));
    try {
      const { edges } = await extractPageGeometry(1, { document: doc, edgesOnly: true });
      const red = edges.filter((e) => e.c === '#ff0000');
      assert.equal(red.length, 4);
      const want = corners(viewport);
      for (const p of ends(red)) assert.ok(want.some((q) => near(p, q)), `red edge end ${p} is not a corner of the markup ${JSON.stringify(want)}`);
      for (const q of want) assert.ok(ends(red).some((p) => near(p, q)), `markup corner ${q} has no edge`);
      const origin = viewport.convertToViewportPoint(0, 0);
      assert.ok(!ends(red).some((p) => near(p, origin, 1)), 'an edge ends at the page origin');
      // The drawing's own line is read as before.
      assert.equal(edges.filter((e) => e.c === '#000000').length, 1);
    } finally {
      await close();
    }
  });

  test(`snap geometry: a saved markup gives no snap point or edge; the drawing does (${name})`, async () => {
    const { viewport, close } = await open(await sheet(opts));
    try {
      const geometry = await ensurePdfVectorGeometry(1);
      assert.ok(geometry, 'geometry read');
      assert.equal(geometry.edges.filter((e) => e.c === '#ff0000').length, 0);
      assert.equal(geometry.edges.filter((e) => e.c === '#000000').length, 1);
      const line = [[20, 100], [380, 100]].map(([x, y]) => viewport.convertToViewportPoint(x, y));
      const onLine = (p) => {
        const [a, b] = line;
        const t = ((p.x - a[0]) * (b[0] - a[0]) + (p.y - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
        return t >= -1e-6 && t <= 1 + 1e-6 && near([p.x, p.y], [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      };
      // Every snap point lies on the drawing's line: none on the markup, none at the origin.
      assert.ok(geometry.points.length >= 2);
      for (const p of geometry.points) assert.ok(onLine(p), `snap point ${p.x},${p.y} is not on the drawing`);
    } finally {
      await close();
    }
  });
}

test('the region read for a first snap reads the page content alone too', async () => {
  const { ensureSnapGeometryNear, getPdfSnapPointsNear, getPdfEdgeSegmentsNear } = await import('./pdf-snap-extractor.js');
  const { viewport, close } = await open(await sheet({ rotate: 90, crop: [50, 40, 350, 260] }));
  try {
    // The markup's form space starts at 0,0: before its transform was read,
    // its appearance landed at the page origin. Look there and on the markup.
    for (const [x, y] of [viewport.convertToViewportPoint(0, 0), viewport.convertToViewportPoint(RECT[0], RECT[1])]) {
      const how = await ensureSnapGeometryNear(1, x, y, 30, { budgetMs: 0 });
      assert.ok(how === 'page' || how === 'region');
      assert.deepEqual(getPdfSnapPointsNear(1, x, y, 30), []);
      assert.deepEqual(getPdfEdgeSegmentsNear(1, x, y, 30), []);
    }
  } finally {
    await close();
  }
});

test('a form XObject in the page content is read through its /Matrix', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  page.node.set(PDFName.of('Rotate'), pdf.context.obj(90));
  page.node.set(PDFName.of('CropBox'), pdf.context.obj([50, 40, 350, 260]));
  const form = pdf.context.register(pdf.context.stream('0 0 1 RG 1 w 0 0 m 50 0 l S',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 1], Matrix: [1, 0, 0, 1, 100, 50] }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Fm0: form } }));
  const content = pdf.context.register(pdf.context.stream('q 1 0 0 1 20 10 cm /Fm0 Do Q'));
  page.node.set(PDFName.of('Contents'), content);
  const { doc, viewport, close } = await open(await pdf.save());
  try {
    const { edges } = await extractPageGeometry(1, { document: doc, edgesOnly: true });
    const blue = edges.filter((e) => e.c === '#0000ff');
    assert.equal(blue.length, 1);
    const want = [[120, 60], [170, 60]].map(([x, y]) => viewport.convertToViewportPoint(x, y));
    for (const p of ends(blue)) assert.ok(want.some((q) => near(p, q)), `edge end ${p} is not on the form's line ${JSON.stringify(want)}`);
  } finally {
    await close();
  }
});
