// Dynamic Fill reads the page's boundary segments from the packed snap
// geometry (packed-segments.js). It used to take `geometry.edges`, which made
// every edge of the sheet an object and kept the list with the page's
// geometry. The fills must not change: on a synthetic sheet (a page turned
// by /Rotate with a nonzero origin, a block of rooms through a turned cm,
// hatching, columns and a clip path) every fill, paint stroke, encircling,
// polygonize request and worker copy is compared with what the object list
// gives, in place and through the worker.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const X = await import('../pdf-snap-extractor.js');
const { state } = await import('../../core/state.js');
const session = await import('./session.js');
const engine = await import('./fill-engine.js');
const { PackedBoundarySegments, withExtraSegments } = await import('./packed-segments.js');
const { exactClosedFace, MAX_POLYGONIZE_SEGMENTS } = await import('./fill-exact.js');
const { boundarySegments } = await import('./fill-region.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const { roomSheet, openSheet, sameDoubles } = await import('../snap-consumers.testhulp.mjs');

const sheet = await roomSheet({ loose: 400 });

// Every polygonize request (the lines it was given), answered with the box
// round those lines: the same lines give the same face.
const polygonized = [];
globalThis.window.__TAURI__ = { core: { invoke: async (cmd, { lines }) => {
  polygonized.push(lines);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [[x1, y1], [x2, y2]] of lines) {
    minX = Math.min(minX, x1, x2); maxX = Math.max(maxX, x1, x2); minY = Math.min(minY, y1, y2); maxY = Math.max(maxY, y1, y2);
  }
  return [{ shell: [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]], holes: [], area: (maxX - minX) * (maxY - minY) }];
} } };

async function open(appRotation = 90, bytes = sheet) {
  const opened = await openSheet({ bytes: bytes.slice(), state, extractor: X, pdfjs, appRotation });
  const g = await X.ensurePdfVectorGeometry(1);
  // The object list the session used to take, from a read of its own (the
  // page's kept geometry is left untouched).
  const ref = (await X.extractPageGeometry(1, { document: opened.doc, withoutAnnotations: true })).edges;
  assert.equal(ref.length, g.edgeCount);
  for (let i = 0; i < ref.length; i++) {
    const e = ref[i], o = i * 4;
    if (!sameDoubles([e.x1, e.y1, e.x2, e.y2], g.ec.subarray(o, o + 4))) assert.fail(`edge ${i}`);
  }
  assert.ok(ref.some((e) => e.paint === 'n') && ref.some((e) => e.paint === 'f') && ref.some((e) => e.paint === 's' && e.w < 0.5), 'clip, fill and hairlines read');
  return { ...opened, g, ref };
}

function seeds([w, h]) {
  const out = [];
  for (let j = 1; j < 8; j++) for (let i = 1; i < 10; i++) out.push({ x: (w * i) / 10 + 0.37, y: (h * j) / 8 + 0.61 });
  return out;
}

// One run of clicks: fills, paint strokes, Shift clicks and an encircling.
async function run(load, pts, { gap, minWeight, boundary }) {
  session.cancel();
  session.setOptions({ gap, minWeight, output: 'area', mode: 'fill' });
  if (boundary) {
    session.setOptions({ mode: 'boundary' });
    for (const p of boundary) session.addBoundaryPoint(1, p.x, p.y);
    session.finishBoundary();
    session.setOptions({ mode: 'fill' });
  }
  polygonized.length = 0;
  const out = { fills: [], paint: [], shift: [], inside: 0, regions: null, polygonized: null };
  for (const p of pts) out.fills.push(await session.fillAt(1, p.x, p.y, false, load));
  session.clearFills();
  for (const p of pts.slice(0, 30)) out.paint.push(await session.fillAt(1, p.x, p.y, 'paint', load));
  session.clearFills();
  for (const p of pts.slice(0, 12)) out.shift.push(await session.fillAt(1, p.x, p.y, true, load));
  session.clearFills();
  // Round the first closed fills, so whole rooms lie inside the loop.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of out.fills.filter((f) => f.status === 'ok').slice(0, 5)) {
    for (const p of r.outer) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  }
  [minX, minY, maxX, maxY] = [minX - 3, minY - 3, maxX + 3, maxY + 3];
  const loop = [];
  for (let k = 0; k < 10; k++) loop.push({ x: minX + ((maxX - minX) * k) / 10, y: minY });
  for (let k = 0; k < 10; k++) loop.push({ x: maxX, y: minY + ((maxY - minY) * k) / 10 });
  for (let k = 0; k < 10; k++) loop.push({ x: maxX - ((maxX - minX) * k) / 10, y: maxY });
  for (let k = 0; k < 10; k++) loop.push({ x: minX, y: maxY - ((maxY - minY) * k) / 10 });
  out.inside = await session.fillInside(1, loop, load);
  out.regions = structuredClone(session._session().regions);
  out.polygonized = structuredClone(polygonized);
  session.cancel();
  return structuredClone(out);
}

const CASES = [
  { gap: 0, minWeight: 0 },
  { gap: 12, minWeight: 0 },
  { gap: 0, minWeight: 0.5 },
  { gap: 6, minWeight: 0.5, boundary: true },
];

async function compareAll(appRotation) {
  const { g, ref, size, close } = await open(appRotation);
  try {
    const pts = seeds(size);
    let ok = 0;
    for (const c of CASES) {
      const opts = { ...c, boundary: c.boundary ? [{ x: size[0] * 0.3, y: 0 }, { x: size[0] * 0.3, y: size[1] }] : null };
      const want = await run(async () => ref, pts, opts);
      const got = await run(undefined, pts, opts);
      assert.deepStrictEqual(got, want, JSON.stringify(c));
      ok += want.fills.filter((r) => r.status === 'ok').length;
      assert.ok(want.polygonized.length > 0, 'polygonize asked');
      assert.ok(want.inside > 0, 'encircling filled rooms');
    }
    assert.ok(ok > 40, `${ok} closed fills`);
    return g;
  } finally { await close(); }
}

test('packed boundary segments are the object list\'s boundary segments, in order, at every line weight', async () => {
  const { g, ref, close } = await open();
  try {
    for (const min of [0, 0.1, 0.5, 2, 10]) {
      const want = boundarySegments(ref, min);
      const got = new PackedBoundarySegments(g, min);
      assert.equal(got.length, want.length, `${min}`);
      const buf = new Float64Array(want.length * 4);
      want.forEach((s, i) => { buf[4 * i] = s.x1; buf[4 * i + 1] = s.y1; buf[4 * i + 2] = s.x2; buf[4 * i + 3] = s.y2; });
      assert.ok(sameDoubles(got.buffer(), buf), `buffer at ${min}`);
      assert.deepStrictEqual(got.segments(), want.map(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 })));
    }
  } finally { await close(); }
});

test('polygonize gets the same lines from packed segments, up to and past its limit', async () => {
  const { g, ref, size, close } = await open(90, await roomSheet({ loose: 1500 }));
  try {
    const extra = [{ x1: 5, y1: 5, x2: size[0] - 5, y2: size[1] - 5 }, { x1: 20.5, y1: 0, x2: 20.5, y2: size[1] }];
    const packed = new PackedBoundarySegments(g, 0.5);
    const list = boundarySegments(ref, 0.5).concat(extra);
    let past = 0, asked = 0;
    for (const half of [3, 10, 25, 40, 60, 90, 140, 400]) {
      for (const [fx, fy] of [[0.3, 0.3], [0.5, 0.5], [0.7, 0.4]]) {
        const cx = size[0] * fx, cy = size[1] * fy;
        const region = { status: 'ok', outer: [{ x: cx - half, y: cy - half }, { x: cx + half, y: cy - half }, { x: cx + half, y: cy + half }, { x: cx - half, y: cy + half }], holes: [], area: 4 * half * half, cell: 1 };
        polygonized.length = 0;
        const want = await exactClosedFace(list, { x: cx, y: cy }, region, globalThis.window.__TAURI__.core.invoke);
        const wantLines = polygonized.splice(0);
        const got = await exactClosedFace(withExtraSegments(packed, extra), { x: cx, y: cy }, region, globalThis.window.__TAURI__.core.invoke);
        assert.deepStrictEqual(got, want, `${half} at ${fx},${fy}`);
        assert.deepStrictEqual(polygonized, wantLines);
        if (wantLines.length) asked++; else if (want === region) past++;
      }
    }
    assert.ok(asked > 3 && past > 0, `${asked} asked, ${past} past ${MAX_POLYGONIZE_SEGMENTS}`);
  } finally { await close(); }
});

test('in place, every fill, paint stroke, encircling and polygonize request is the same as from the object list', async () => {
  assert.equal(engine.usesWorker(), false);
  await compareAll(90);
  await compareAll(0);
});

test('a fill does not make the page\'s edges objects or keep them with the page', async () => {
  const { g, size, close } = await open();
  try {
    let calls = 0;
    const allEdges = g.allEdges;
    g.allEdges = function counted() { calls++; return allEdges.call(this); };
    session.setOptions({ gap: 12, minWeight: 0 });
    const pts = seeds(size);
    for (const p of pts.slice(0, 30)) await session.fillAt(1, p.x, p.y, false);
    await session.fillInside(1, [{ x: 1, y: 1 }, { x: size[0] - 1, y: 1 }, { x: size[0] - 1, y: size[1] - 1 }, { x: 1, y: size[1] - 1 }]);
    assert.equal(calls, 0, 'allEdges is not called');
    assert.equal(g._allEdges, null, 'no edge list kept with the page');
    assert.ok(!g._edgeObjects || g._edgeObjects.size === 0, 'no edge objects made');
    session.cancel();
  } finally { await close(); }
});

// The worker as the app starts it, run in this process: fill-worker.js with
// its own `self`, messages copied (and transferred) as a worker gets them.
async function installWorker() {
  const scope = {};
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'self');
  globalThis.self = scope;
  await import('./fill-worker.js');
  if (saved) Object.defineProperty(globalThis, 'self', saved); else delete globalThis.self;
  const handler = scope.onmessage;
  const sent = [];
  globalThis.Worker = class {
    postMessage(msg, transfer) {
      const data = structuredClone(msg, { transfer });
      if (data.op === 'edges') sent.push(data.buf);
      setTimeout(() => {
        const prev = Object.getOwnPropertyDescriptor(globalThis, 'self');
        globalThis.self = { postMessage: (r) => { const copy = structuredClone(r); setTimeout(() => this.onmessage({ data: copy })); } };
        try { handler({ data }); } finally { if (prev) Object.defineProperty(globalThis, 'self', prev); else delete globalThis.self; }
      });
    }
  };
  return sent;
}

test('through the worker the fills and the segments it is sent are the same, and the page keeps no segment objects', async () => {
  const sent = await installWorker();
  assert.equal(engine.usesWorker(), true);
  const { g, ref, size, close } = await open();
  try {
    let made = 0;
    const segments = PackedBoundarySegments.prototype.segments;
    PackedBoundarySegments.prototype.segments = function counted() { made++; return segments.call(this); };
    const pts = seeds(size);
    for (const c of CASES) {
      const opts = { ...c, boundary: c.boundary ? [{ x: size[0] * 0.3, y: 0 }, { x: size[0] * 0.3, y: size[1] }] : null };
      sent.length = 0;
      const want = await run(async () => ref, pts, opts);
      const wantSent = sent.splice(0);
      const got = await run(undefined, pts, opts);
      assert.deepStrictEqual(got, want, JSON.stringify(c));
      assert.equal(sent.length, 1, 'the page is sent once');
      assert.equal(wantSent.length, 1);
      assert.ok(sameDoubles(sent[0], wantSent[0]), 'the worker gets the same numbers');
    }
    PackedBoundarySegments.prototype.segments = segments;
    assert.equal(made, 0, 'no segment objects on the page side');
    assert.equal(g._allEdges, null);
  } finally { await close(); }
});
