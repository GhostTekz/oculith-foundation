// A region read of a page's snap geometry (pdf-snap-extractor.js
// ensureSnapGeometryNear: a tap that waits for the geometry around it) gives
// exactly what the whole page's read has in that region, and does not unpack
// the paths that lie outside it. Before, every path of the sheet was turned
// into point objects only to be dropped: on a dense data-center sheet (two
// million segments) each waiting tap allocated as much as the whole read,
// beside it, and the tablet's page process ran out of memory.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { extractPageGeometry, pathOutsideRegion } = await import('./pdf-snap-extractor.js');
const { state } = await import('../core/state.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const { PDFDocument, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = await import('pdf-lib');

// A sheet of a 40 x 30 grid of short lines and circles, part of it drawn
// through a scaled and turned transform (cm), so the bounds test meets
// transforms and curves.
async function sheet() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([800, 600]);
  for (let i = 0; i < 40; i++) {
    for (let j = 0; j < 30; j++) {
      const x = 10 + i * 19.5, y = 10 + j * 19.5;
      page.drawLine({ start: { x, y }, end: { x: x + 12.25, y: y + 7.5 }, thickness: 0.5, color: rgb(0, 0, 0) });
      if ((i + j) % 3 === 0) page.drawCircle({ x: x + 6, y: y + 12, size: 3.3, borderWidth: 0.4, borderColor: rgb(0, 0, 0.6) });
    }
  }
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(0.8, 0.6, -0.6, 0.8, 400, 120));
  for (let k = 0; k < 25; k++) page.drawLine({ start: { x: k * 7, y: 0 }, end: { x: k * 7 + 3, y: 90 }, thickness: 0.3, color: rgb(0.2, 0.2, 0.2) });
  page.pushOperators(popGraphicsState());
  return (await pdf.save()).slice();
}

// A reader of the file that counts the paths whose points were unpacked
// (the first point of a constructPath read).
function countingReader(pdfDoc) {
  const seen = { paths: 0, unpacked: new Set() };
  return {
    seen,
    reader: {
      async getPage(n) {
        const page = await pdfDoc.getPage(n);
        return new Proxy(page, {
          get(target, key) {
            if (key !== 'getOperatorList') { const v = Reflect.get(target, key, target); return typeof v === 'function' ? v.bind(target) : v; }
            return async (opts) => {
              const ol = await target.getOperatorList(opts);
              const argsArray = ol.argsArray.map((a, i) => {
                if (ol.fnArray[i] !== pdfjs.OPS.constructPath || !a?.[1]?.[0]) return a;
                const id = seen.paths++;
                const data = new Proxy(a[1][0], {
                  get(t, k) { if (k === '0') seen.unpacked.add(id); const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; },
                });
                return [a[0], [data], a[2]];
              });
              return { ...ol, argsArray };
            };
          },
        });
      },
    },
  };
}

const key = (p) => `${p.x.toFixed(9)},${p.y.toFixed(9)},${p.type}`;
const ekey = (e) => `${e.x1.toFixed(9)},${e.y1.toFixed(9)},${e.x2.toFixed(9)},${e.y2.toFixed(9)}`;
const meets = (r, ax, ay, bx, by) => !(Math.max(ax, bx) < r.minX || Math.min(ax, bx) > r.maxX || Math.max(ay, by) < r.minY || Math.min(ay, by) > r.maxY);

for (const turn of [0, 90]) {
  test(`a region read (sheet turned ${turn}°) gives exactly the whole read's points and edges in that region`, async () => {
    const task = pdfjs.getDocument({ data: await sheet(), isEvalSupported: false, verbosity: 0 });
    const pdfDoc = await task.promise;
    try {
      state.documents = [{ id: `region-${turn}`, filePath: null, pdfDoc, currentPage: 1, annotations: [], pageRotations: turn ? { 1: turn } : {}, textEdits: [] }];
      state.activeDocumentIndex = 0;
      const doc = state.documents[0];
      const whole = await extractPageGeometry(1, { document: doc, withoutAnnotations: true });
      assert.ok(whole.edges.length > 1500);
      const regions = turn
        ? [{ minX: 100, minY: 200, maxX: 140, maxY: 240 }, { minX: 380, minY: 300, maxX: 470, maxY: 420 }, { minX: 0, minY: 0, maxX: 8, maxY: 8 }]
        : [{ minX: 100, minY: 200, maxX: 140, maxY: 240 }, { minX: 380, minY: 330, maxX: 470, maxY: 520 }, { minX: 0, minY: 0, maxX: 8, maxY: 8 }];
      for (const r of regions) {
        const part = await extractPageGeometry(1, { document: doc, withoutAnnotations: true, region: r });
        const wantPoints = whole.points.filter((p) => meets(r, p.x, p.y, p.x, p.y)).map(key).sort();
        const wantEdges = whole.edges.filter((e) => meets(r, e.x1, e.y1, e.x2, e.y2)).map(ekey).sort();
        // Midpoints are kept with their edge (inside or not), as the whole read keeps them.
        const gotPoints = part.points.filter((p) => meets(r, p.x, p.y, p.x, p.y)).map(key).sort();
        assert.deepEqual(part.edges.map(ekey).sort(), wantEdges, `edges in ${JSON.stringify(r)}`);
        assert.deepEqual(gotPoints, wantPoints, `points in ${JSON.stringify(r)}`);
      }
    } finally {
      state.documents = [];
      await task.destroy();
    }
  });
}

test('a region read does not unpack the paths outside the region', async () => {
  const task = pdfjs.getDocument({ data: await sheet(), isEvalSupported: false, verbosity: 0 });
  const pdfDoc = await task.promise;
  try {
    state.documents = [{ id: 'region-count', filePath: null, pdfDoc, currentPage: 1, annotations: [], pageRotations: {}, textEdits: [] }];
    state.activeDocumentIndex = 0;
    const doc = state.documents[0];
    const { seen, reader } = countingReader(pdfDoc);
    const part = await extractPageGeometry(1, { document: doc, reader, withoutAnnotations: true, region: { minX: 100, minY: 200, maxX: 130, maxY: 230 } });
    assert.ok(part.edges.length > 0, 'the region has line work');
    assert.ok(seen.paths > 1500, `the sheet has its paths (${seen.paths})`);
    assert.ok(seen.unpacked.size <= 40, `paths unpacked for a 30 px region: ${seen.unpacked.size} of ${seen.paths}`);
  } finally {
    state.documents = [];
    await task.destroy();
  }
});

test('pathOutsideRegion: bounds through the transforms, slack at the edge, and unknown bounds are read', () => {
  const id = [1, 0, 0, 1, 0, 0];
  const r = { minX: 100, minY: 100, maxX: 200, maxY: 200 };
  assert.equal(pathOutsideRegion([0, 0, 50, 50], id, id, r), true);
  assert.equal(pathOutsideRegion([0, 0, 99.5, 99.5], id, id, r), false, 'within the slack');
  assert.equal(pathOutsideRegion([150, 150, 160, 160], id, id, r), false);
  // Turned a quarter and moved: (0..10, 0..10) lands on (140..150, 150..160).
  assert.equal(pathOutsideRegion([0, 0, 10, 10], [0, 1, -1, 0, 150, 150], id, r), false);
  assert.equal(pathOutsideRegion([0, 0, 10, 10], [0, 1, -1, 0, 500, 150], id, r), true);
  // The viewport flips y: a path at page y 650..660 of an 800 high page lands at 140..150.
  assert.equal(pathOutsideRegion([150, 650, 160, 660], id, [1, 0, 0, -1, 0, 800], r), false);
  assert.equal(pathOutsideRegion(null, id, id, r), false);
  assert.equal(pathOutsideRegion(new Float32Array([Infinity, Infinity, -Infinity, -Infinity]), id, id, r), false);
});
