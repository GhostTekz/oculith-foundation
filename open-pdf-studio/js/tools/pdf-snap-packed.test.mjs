// A page's snap geometry is held packed (pdf-snap-geometry.js): typed arrays
// and an R-tree over item numbers, not an object per point, per edge and per
// tree item. On a dense data-center sheet (827,176 points, 352,709 edges)
// the objects and the operator list PDF.js kept held 858 MB of heap after
// the read; packed, with the list let go, 64 MB. What the snapping sees must not
// change: the same points and edges, in the same order, with the same
// values, and the same search answers in the same order.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const X = await import('./pdf-snap-extractor.js');
const { PointKeySet, PackedGeometryBuilder, OBJECT_CACHE_LIMIT, indexPackedGeometry, searchPackedIndex } = await import('./pdf-snap-geometry.js');
const { state } = await import('../core/state.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const { PDFDocument, rgb, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, setDashPattern } = await import('pdf-lib');

// Lines (some dashed, some shorter than half a unit, some meeting at
// shared ends), circles and curves, rectangles, closed paths, a turned cm
// block, a turned page with a nonzero origin.
async function sheet() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([900, 640]);
  page.setMediaBox(-30, 20, 900, 640);
  page.setRotation(degrees(90));
  let s = 7;
  const r = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < 900; i++) {
    const x = r() * 860 - 20, y = r() * 600 + 30;
    page.drawLine({ start: { x, y }, end: { x: x + (r() - 0.5) * 60, y: y + (r() - 0.5) * (i % 7 ? 60 : 0.6) }, thickness: r() * 2,
      color: rgb(i % 3 ? 0 : 1, 0, 0), dashArray: i % 5 ? undefined : [4, 2] });
  }
  for (let i = 0; i < 60; i++) page.drawLine({ start: { x: 100, y: 100 }, end: { x: 100 + i * 5, y: 400 }, thickness: 1, color: rgb(0, 0, 0) });
  for (let i = 0; i < 120; i++) page.drawCircle({ x: r() * 850, y: r() * 580 + 30, size: r() * 9 + 0.3, borderWidth: 0.5, borderColor: rgb(0, 0, 1) });
  for (let i = 0; i < 120; i++) page.drawRectangle({ x: r() * 850, y: r() * 580 + 30, width: r() * 30, height: r() * 30, color: rgb(0, 0.5, 0) });
  page.drawSvgPath('M 0 0 Q 40 80 80 0 T 160 0 C 180 40 220 40 240 0 Z', { x: 200, y: 300, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(0.8, 0.6, -0.6, 0.8, 400, 120), setDashPattern([2, 1], 0));
  for (let k = 0; k < 40; k++) page.drawLine({ start: { x: k * 7, y: 0 }, end: { x: k * 7 + 3, y: 90 }, thickness: 0.3, color: rgb(0.2, 0.2, 0.2) });
  page.pushOperators(popGraphicsState());
  return (await pdf.save()).slice();
}

// The object read the packed one replaced, kept here as the reference: a
// subpath's points through the CTM and the viewport, deduplicated on string
// keys of a tenth of a unit, an edge with its pen when longer than 0.5.
function referenceGeometry(opList, vt, meta) {
  const points = [], edges = [], seen = new Set();
  const stack = []; let ctm = [1, 0, 0, 1, 0, 0];
  const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const bez = (p0, p1, p2, p3, t) => { const mt = 1 - t, mt2 = mt * mt, t2 = t * t;
    return { x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x, y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y }; };
  const commit = (paths, m) => {
    for (const path of paths) {
      const tp = path.map((pt) => { const cx = ctm[0] * pt.x + ctm[2] * pt.y + ctm[4], cy = ctm[1] * pt.x + ctm[3] * pt.y + ctm[5];
        return { x: vt[0] * cx + vt[2] * cy + vt[4], y: vt[1] * cx + vt[3] * cy + vt[5] }; });
      for (let j = 0; j < tp.length; j++) {
        const p = tp[j]; const k = `${Math.round(p.x * 10)},${Math.round(p.y * 10)}`;
        if (!seen.has(k)) { seen.add(k); points.push({ x: p.x, y: p.y, type: 'endpoint', annotation: null }); }
        if (j < tp.length - 1) {
          const q = tp[j + 1];
          if (Math.hypot(q.x - p.x, q.y - p.y) > 0.5) {
            edges.push(m ? { x1: p.x, y1: p.y, x2: q.x, y2: q.y, ...m } : { x1: p.x, y1: p.y, x2: q.x, y2: q.y });
            const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, mk = `${Math.round(mx * 10)},${Math.round(my * 10)}`;
            if (!seen.has(mk)) { seen.add(mk); points.push({ x: mx, y: my, type: 'midpoint', annotation: null }); }
          }
        }
      }
    }
  };
  for (let i = 0; i < opList.fnArray.length; i++) {
    const op = opList.fnArray[i], a = opList.argsArray[i];
    if (op === pdfjs.OPS.save) stack.push(ctm);
    else if (op === pdfjs.OPS.restore) ctm = stack.pop() || ctm;
    else if (op === pdfjs.OPS.transform) ctm = mul(ctm, a);
    else if (op === pdfjs.OPS.constructPath && a[1]?.[0]?.length) {
      const d = a[1][0]; const paths = []; let cur = []; let x = 0, y = 0;
      for (let k = 0; k < d.length;) {
        const c = d[k++];
        if (c === 0) { if (cur.length >= 2) paths.push(cur); x = d[k++]; y = d[k++]; cur = [{ x, y }]; }
        else if (c === 1) { x = d[k++]; y = d[k++]; cur.push({ x, y }); }
        else if (c === 2) { const s0 = { x, y }, c1 = { x: d[k++], y: d[k++] }, c2 = { x: d[k++], y: d[k++] }, e = { x: d[k++], y: d[k++] };
          for (let t = 1; t <= 4; t++) cur.push(bez(s0, c1, c2, e, t / 4)); x = e.x; y = e.y; }
        else if (c === 3) { const qx = d[k++], qy = d[k++], ex = d[k++], ey = d[k++];
          const c1 = { x: x + 2 / 3 * (qx - x), y: y + 2 / 3 * (qy - y) }, c2 = { x: ex + 2 / 3 * (qx - ex), y: ey + 2 / 3 * (qy - ey) };
          for (let t = 1; t <= 4; t++) cur.push(bez({ x, y }, c1, c2, { x: ex, y: ey }, t / 4)); x = ex; y = ey; }
        else if (c === 4) { if (cur.length > 1) cur.push({ x: cur[0].x, y: cur[0].y }); }
      }
      if (cur.length >= 2) paths.push(cur);
      commit(paths, meta(a[0], ctm));
    }
  }
  return { points, edges };
}

async function openSheet() {
  const task = pdfjs.getDocument({ data: await sheet(), isEvalSupported: false, verbosity: 0 });
  const pdfDoc = await task.promise;
  state.documents = [{ id: `packed-${Math.random()}`, filePath: null, pdfDoc, currentPage: 1, annotations: [], pageRotations: { 1: 90 }, textEdits: [] }];
  state.activeDocumentIndex = 0;
  X.clearPdfVectorCache();
  return { doc: state.documents[0], pdfDoc, close: () => task.destroy() };
}

test('the page read gives exactly the object read: same points, edges and pens, in the same order', async () => {
  const { doc, pdfDoc, close } = await openSheet();
  try {
    const got = await X.extractPageGeometry(1, { document: doc, withoutAnnotations: true });
    const page = await pdfDoc.getPage(1);
    const vt = page.getViewport({ scale: 1, rotation: (page.rotate + 90) % 360 }).transform;
    const ol = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
    // The pens through the module's own helpers: the colours and dash
    // patterns are not tracked here, so compare those apart.
    const want = referenceGeometry(ol, vt, () => null);
    assert.ok(want.points.length > 3000 && want.edges.length > 2000, `${want.points.length} points, ${want.edges.length} edges`);
    assert.equal(got.points.length, want.points.length);
    assert.equal(got.edges.length, want.edges.length);
    for (let i = 0; i < want.points.length; i++) {
      const a = got.points[i], b = want.points[i];
      if (!(Object.is(a.x, b.x) && Object.is(a.y, b.y) && a.type === b.type && a.annotation === null)) assert.fail(`point ${i}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
      assert.deepEqual(Object.keys(a), ['x', 'y', 'type', 'annotation']);
    }
    const dashed = got.edges.filter((e) => e.d).length;
    assert.ok(dashed > 0 && got.edges.some((e) => e.c === '#ff0000') && got.edges.some((e) => e.paint === 'f'), 'pens read');
    for (let i = 0; i < want.edges.length; i++) {
      const a = got.edges[i], b = want.edges[i];
      if (!(Object.is(a.x1, b.x1) && Object.is(a.y1, b.y1) && Object.is(a.x2, b.x2) && Object.is(a.y2, b.y2))) assert.fail(`edge ${i}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
      assert.deepEqual(Object.keys(a), ['x1', 'y1', 'x2', 'y2', 'paint', 'w', 'c', 'd']);
    }
  } finally { await close(); }
});

test('the page is held packed, and its search gives what a tree of objects gives, in the same order', async () => {
  const { close } = await openSheet();
  try {
    const g = await X.ensurePdfVectorGeometry(1);
    assert.ok(g.px instanceof Float64Array && g.ec instanceof Float64Array, 'typed arrays');
    for (const tree of [g.index.pointTree, g.index.edgeTree]) {
      let node = tree.data;
      while (!node.leaf) node = node.children[0];
      assert.equal(typeof node.children[0], 'number', 'a tree item is the number of a point or edge');
    }
    // Answers before any full list is made.
    const queries = [];
    for (let y = 0; y <= 900; y += 23) for (let x = 0; x <= 640; x += 17) queries.push([x, y, (x + y) % 3 ? 6 : 30]);
    const before = queries.map(([x, y, r]) => [X.getPdfSnapPointsNear(1, x, y, r), X.getPdfEdgeSegmentsNear(1, x, y, r)]);
    assert.equal(g._allPoints, null, 'a search makes no full list');
    const ref = X.pdfSnapIndex(g.points, g.edges);
    let hits = 0;
    queries.forEach(([x, y, r], i) => {
      const want = X.searchPdfSnapIndex(ref, x, y, r);
      assert.deepEqual(before[i][0], want.points, `points near ${x},${y}`);
      assert.deepEqual(before[i][1], want.edges, `edges near ${x},${y}`);
      hits += want.points.length;
    });
    assert.ok(hits > 1000, `${hits} hits`);
  } finally { await close(); }
});

test('a whole page read lets PDF.js free its operator list; a region read keeps it for the whole read', async () => {
  const { doc, pdfDoc, close } = await openSheet();
  try {
    let cleanups = 0;
    const counted = {
      ...doc,
      pdfDoc: { getPage: async (n) => { const p = await pdfDoc.getPage(n); return new Proxy(p, { get(t, k) {
        if (k === 'cleanup') return (...a) => { cleanups++; return t.cleanup(...a); };
        const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; } }); } },
    };
    await X.extractPageGeometry(1, { document: counted, isCurrent: () => true, withoutAnnotations: true, region: { minX: 0, minY: 0, maxX: 50, maxY: 50 } });
    assert.equal(cleanups, 0, 'region read');
    await X.extractPageGeometry(1, { document: counted, isCurrent: () => true, withoutAnnotations: true });
    assert.equal(cleanups, 1, 'whole read');
  } finally { await close(); }
});

test('point keys are the same when the old "kx,ky" strings were', () => {
  const set = new PointKeySet(4);
  const strings = new Set();
  const values = [0, -0, 1, -1, 2 ** 31, -(2 ** 31), 2 ** 31 - 1, 2 ** 32, 2 ** 53, -(2 ** 53), 1e21, NaN, Infinity, -Infinity, 123456789012];
  for (const a of values) for (const b of values) {
    const fresh = set.add(a, b);
    const k = `${a},${b}`;
    assert.equal(fresh, !strings.has(k), `${k}`);
    strings.add(k);
    assert.ok(set.has(a, b));
  }
  assert.equal(set.size, strings.size);
  for (let i = 0; i < 50000; i++) assert.equal(set.add(1000 + (i % 977), 1000 + Math.floor(i / 977)), true);
  assert.equal(set.size, strings.size + 50000);
});

test('edges share a numbered pen; a pen differs in paint, width, colour, dash or the sign of a zero width', () => {
  const b = new PackedGeometryBuilder();
  const pens = [{ paint: 's', w: 1, c: '#000000', d: '' }, { paint: 's', w: 1, c: '#000000', d: '' }, { paint: 'f', w: 1, c: '#000000', d: '' },
    { paint: 's', w: 0, c: '#000000', d: '' }, { paint: 's', w: -0, c: '#000000', d: '' }, { paint: 's', w: NaN, c: null, d: '2 1' }, null];
  const nums = pens.map((p) => b.pen(p));
  assert.deepEqual(nums, [0, 0, 1, 2, 3, 4, -1]);
  pens.forEach((p, i) => b.addEdge(i, 0, i + 1, 0, nums[i]));
  const g = b.finish();
  assert.ok(Object.is(g.edgeAt(4).w, -0));
  assert.deepEqual(Object.keys(g.edgeAt(6)), ['x1', 'y1', 'x2', 'y2']);
});

test('objects made for searches are let go past the limit', async () => {
  const b = new PackedGeometryBuilder();
  const n = OBJECT_CACHE_LIMIT + 10;
  for (let i = 0; i < n; i++) b.addPoint(i, 0, 0);
  const g = b.finish();
  await indexPackedGeometry(g);
  const first = g.pointAt(0);
  assert.equal(g.pointAt(0), first, 'kept while under the limit');
  for (let i = 1; i < n; i++) g.pointAt(i);
  assert.ok(g._pointObjects.size <= OBJECT_CACHE_LIMIT);
  assert.deepEqual(searchPackedIndex(g.index, 5, 0, 0.5).points.map((p) => p.x).sort((a, c) => a - c), [5]);
});

// RBush loads fewer than four items one by one through insert(), which skips
// a falsy item: item number 0, the first point or edge, was left out of the
// tree. A region read around one line gives one edge and two or three points.
test('a geometry of one to five points and edges finds every one of them', async () => {
  for (let n = 1; n <= 5; n++) {
    const b = new PackedGeometryBuilder();
    for (let i = 0; i < n; i++) { b.addPoint(10 + i, 10, 0); b.addEdge(10 + i, 10, 11 + i, 10, -1); }
    const g = b.finish();
    await indexPackedGeometry(g);
    const found = searchPackedIndex(g.index, 10, 10, 100);
    assert.equal(found.points.length, n, `${n}: points`);
    assert.equal(found.edges.length, n, `${n}: edges`);
    assert.ok(found.points.some((p) => p.x === 10 && p.y === 10), `${n}: the first point`);
    assert.ok(found.edges.some((e) => e.x1 === 10 && e.x2 === 11), `${n}: the first edge`);
  }
});

// A caller that reads the whole page's edges once, for one pass, takes
// edgeList: the same objects as allEdges, not kept.
test('edgeList gives the edges as allEdges does, without keeping them with the page', async () => {
  const { close } = await openSheet();
  try {
    const g = await X.ensurePdfVectorGeometry(1);
    const ref = (await X.extractPageGeometry(1, { withoutAnnotations: true })).edges;
    const list = g.edgeList();
    assert.equal(g._allEdges, null, 'not kept');
    assert.deepStrictEqual(list, ref);
    for (let i = 0; i < list.length; i++) assert.deepEqual(Object.keys(list[i]), Object.keys(ref[i]));
    const all = g.allEdges();
    assert.equal(g.edgeList(), all, 'the kept list once it is made');
  } finally { await close(); }
});

test('a packed edge read preserves rotated drawing order, pen values and the object fallback', async () => {
  const { doc, close } = await openSheet();
  try {
    const options = { document: doc, edgesOnly: true, withoutAnnotations: true };
    const expected = (await X.extractPageGeometry(1, options)).edges;
    const result = await X.extractPageGeometry(1, { ...options, packedEdges: true });
    const { xy, pen, pens } = result.packedEdges;
    assert.ok(xy instanceof Float64Array && pen instanceof Int32Array);
    assert.equal(pen.length, expected.length);
    assert.equal(xy.length, 4 * expected.length);
    const unpacked = Array.from(pen, (id, i) => ({
      x1: xy[i * 4], y1: xy[i * 4 + 1], x2: xy[i * 4 + 2], y2: xy[i * 4 + 3],
      ...(id >= 0 ? pens[id] : {}),
    }));
    assert.deepEqual(unpacked, expected);
    assert.equal(typeof Object.getOwnPropertyDescriptor(result, 'edges').get, 'function');
    assert.deepEqual(result.edges, expected);
    assert.deepEqual(result.points, []);
  } finally { await close(); }
});
