// A page's snap geometry held packed: the points and edges the snap
// extractor reads (pdf-snap-extractor.js), in typed arrays, with an R-tree
// over their numbers instead of a wrapper object per item.
//
// A dense data-center sheet gives close to a million snap points and a few
// hundred thousand edges. Held as one object per point, one per edge and a
// box object per R-tree item, the page took hundreds of megabytes of the
// page process, and making them allocated as much again. Packed, a point is
// two 64-bit numbers and a type byte, an edge four numbers and the number of
// its pen; the values are the same doubles, so every snap answer stays the
// same to the last bit.
//
// What the rest of the app sees does not change: a point is
// { x, y, type, annotation: null }, an edge { x1, y1, x2, y2 } with its pen
// (paint, w, c, d) when it has one, in the order the page drew them. They
// are made when asked for and kept for the next search, up to
// OBJECT_CACHE_LIMIT of each; past that the kept ones are let go (a pointer
// that swept the whole sheet would otherwise make every object again).
// The R-tree is built from the same boxes in the same order as the R-tree
// of wrapper objects was, so a search finds the same items in the same order.

import RBush from '../vendor/rbush.js';

const TYPE_NAMES = ['endpoint', 'midpoint'];
export const OBJECT_CACHE_LIMIT = 1 << 16;
export const POINT_ENDPOINT = 0;
export const POINT_MIDPOINT = 1;

function grown(arr, need) {
  if (need <= arr.length) return arr;
  let size = arr.length || 1024;
  while (size < need) size *= 2;
  const next = new arr.constructor(size);
  next.set(arr);
  return next;
}

/**
 * The keys a point is deduplicated on: Math.round(x * 10), Math.round(y * 10)
 * (a tenth of a page unit), held in an open-addressing table of 64-bit
 * numbers. Two keys are the same exactly when the old "kx,ky" strings were:
 * the same numbers (0 and -0 alike), or both not a number.
 */
export class PointKeySet {
  constructor(capacity = 1 << 12) {
    let cap = 1;
    while (cap < capacity) cap <<= 1;
    this._init(cap);
  }

  _init(cap) {
    this.cap = cap;
    this.mask = cap - 1;
    this.keys = new Float64Array(cap * 2);
    this.used = new Uint8Array(cap);
    this.size = 0;
  }

  static _hash(kx, ky) {
    // NaN | 0 and Infinity | 0 are 0: such keys only share a bucket.
    let h = Math.imul(kx | 0, 0x9e3779b1) ^ Math.imul((ky | 0) + 0x7f4a7c15, 0x85ebca77);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    return h >>> 0;
  }

  /** Adds (kx, ky); true when it was not in the set yet. */
  add(kx, ky) {
    if ((this.size + 1) * 2 > this.cap) this._grow();
    const { keys, used, mask } = this;
    let i = PointKeySet._hash(kx, ky) & mask;
    for (;;) {
      if (!used[i]) {
        used[i] = 1;
        keys[2 * i] = kx;
        keys[2 * i + 1] = ky;
        this.size++;
        return true;
      }
      const a = keys[2 * i], b = keys[2 * i + 1];
      if ((a === kx || (a !== a && kx !== kx)) && (b === ky || (b !== b && ky !== ky))) return false;
      i = (i + 1) & mask;
    }
  }

  has(kx, ky) {
    const { keys, used, mask } = this;
    let i = PointKeySet._hash(kx, ky) & mask;
    while (used[i]) {
      const a = keys[2 * i], b = keys[2 * i + 1];
      if ((a === kx || (a !== a && kx !== kx)) && (b === ky || (b !== b && ky !== ky))) return true;
      i = (i + 1) & mask;
    }
    return false;
  }

  _grow() {
    const { keys, used, cap } = this;
    this._init(cap * 2);
    for (let i = 0; i < cap; i++) if (used[i]) this.add(keys[2 * i], keys[2 * i + 1]);
  }
}

/**
 * Points and edges of one read, appended in drawing order. `pen(meta)` turns
 * an edge's pen ({ paint, w, c, d } or null) into a number shared by every
 * edge drawn with the same pen.
 */
export class PackedGeometryBuilder {
  constructor({ withPoints = true } = {}) {
    this.withPoints = withPoints;
    this.pointCount = 0;
    this.px = new Float64Array(withPoints ? 4096 : 0);
    this.py = new Float64Array(withPoints ? 4096 : 0);
    this.ptype = new Uint8Array(withPoints ? 4096 : 0);
    this.edgeCount = 0;
    this.ec = new Float64Array(4096 * 4);
    this.epen = new Int32Array(4096);
    this.pens = [];
    this._penKeys = new Map();
    this._last = null;
    this._lastIndex = -1;
    this.keys = withPoints ? new PointKeySet() : null;
  }

  /** The number of a pen; -1 for an edge without one (a rectangle operator's). */
  pen(meta) {
    if (!meta) return -1;
    const l = this._last;
    if (l && l.paint === meta.paint && Object.is(l.w, meta.w) && l.c === meta.c && l.d === meta.d) return this._lastIndex;
    const key = `${meta.paint}\u0000${Object.is(meta.w, -0) ? '-0' : meta.w}\u0000${meta.c}\u0000${meta.d}`;
    let index = this._penKeys.get(key);
    if (index === undefined) {
      index = this.pens.length;
      this.pens.push({ paint: meta.paint, w: meta.w, c: meta.c, d: meta.d });
      this._penKeys.set(key, index);
    }
    this._last = this.pens[index];
    this._lastIndex = index;
    return index;
  }

  addPoint(x, y, type) {
    const n = this.pointCount;
    if (n >= this.px.length) {
      this.px = grown(this.px, n + 1);
      this.py = grown(this.py, n + 1);
      this.ptype = grown(this.ptype, n + 1);
    }
    this.px[n] = x;
    this.py[n] = y;
    this.ptype[n] = type;
    this.pointCount = n + 1;
  }

  addEdge(x1, y1, x2, y2, pen) {
    const n = this.edgeCount;
    if (n >= this.epen.length) {
      this.ec = grown(this.ec, (n + 1) * 4);
      this.epen = grown(this.epen, n + 1);
    }
    const o = n * 4;
    this.ec[o] = x1;
    this.ec[o + 1] = y1;
    this.ec[o + 2] = x2;
    this.ec[o + 3] = y2;
    this.epen[n] = pen;
    this.edgeCount = n + 1;
  }

  /** The finished geometry, its arrays cut to size. */
  finish() {
    this.keys = null;
    return new PackedGeometry({
      px: this.px.slice(0, this.pointCount), py: this.py.slice(0, this.pointCount), ptype: this.ptype.slice(0, this.pointCount),
      ec: this.ec.slice(0, this.edgeCount * 4), epen: this.epen.slice(0, this.edgeCount), pens: this.pens,
    });
  }
}

/** One read's points and edges, packed; objects made on demand. */
export class PackedGeometry {
  constructor({ px, py, ptype, ec, epen, pens }) {
    this.px = px;
    this.py = py;
    this.ptype = ptype;
    this.ec = ec;
    this.epen = epen;
    this.pens = pens;
    this.pointCount = px.length;
    this.edgeCount = epen.length;
    this.index = null;
    this._pointObjects = null; // id -> object, as asked for
    this._edgeObjects = null;
    this._allPoints = null;
    this._allEdges = null;
  }

  /** Every point as an object (see allPoints): a geometry reads as { points, edges, index }. */
  get points() { return this.allPoints(); }
  /** Every edge as an object (see allEdges). */
  get edges() { return this.allEdges(); }

  pointAt(i) {
    if (this._allPoints) return this._allPoints[i];
    const cache = (this._pointObjects ||= new Map());
    let p = cache.get(i);
    if (!p) {
      if (cache.size >= OBJECT_CACHE_LIMIT) cache.clear();
      p = { x: this.px[i], y: this.py[i], type: TYPE_NAMES[this.ptype[i]], annotation: null };
      cache.set(i, p);
    }
    return p;
  }

  edgeAt(i) {
    if (this._allEdges) return this._allEdges[i];
    const cache = (this._edgeObjects ||= new Map());
    let e = cache.get(i);
    if (!e) {
      if (cache.size >= OBJECT_CACHE_LIMIT) cache.clear();
      e = this._makeEdge(i);
      cache.set(i, e);
    }
    return e;
  }

  _makeEdge(i) {
    const o = i * 4;
    const pen = this.epen[i] >= 0 ? this.pens[this.epen[i]] : null;
    return pen
      ? { x1: this.ec[o], y1: this.ec[o + 1], x2: this.ec[o + 2], y2: this.ec[o + 3], paint: pen.paint, w: pen.w, c: pen.c, d: pen.d }
      : { x1: this.ec[o], y1: this.ec[o + 1], x2: this.ec[o + 2], y2: this.ec[o + 3] };
  }

  /** Every point as an object, in drawing order (made once, then kept). */
  allPoints() {
    if (!this._allPoints) {
      const out = new Array(this.pointCount);
      for (let i = 0; i < this.pointCount; i++) out[i] = this.pointAt(i);
      this._allPoints = out;
      this._pointObjects = null;
    }
    return this._allPoints;
  }

  /**
   * Every edge as an object, in drawing order, for one pass over the whole
   * page: the list is not kept with the geometry (allEdges keeps its list as
   * long as the page's geometry is kept). The same objects as allEdges when
   * that list was made already.
   */
  edgeList() {
    if (this._allEdges) return this._allEdges;
    const out = new Array(this.edgeCount);
    for (let i = 0; i < this.edgeCount; i++) out[i] = this._makeEdge(i);
    return out;
  }

  /** Every edge as an object, in drawing order (made once, then kept). */
  allEdges() {
    if (!this._allEdges) {
      const out = new Array(this.edgeCount);
      for (let i = 0; i < this.edgeCount; i++) out[i] = this.edgeAt(i);
      this._allEdges = out;
      this._edgeObjects = null;
    }
    return this._allEdges;
  }
}

// An R-tree whose items are the numbers of a geometry's points or edges;
// their boxes are read from the typed arrays.
class PointIdTree extends RBush {
  constructor(g) { super(); this.g = g; }
  toBBox(i) { const x = this.g.px[i], y = this.g.py[i]; return { minX: x, minY: y, maxX: x, maxY: y }; }
  compareMinX(a, b) { return this.g.px[a] - this.g.px[b]; }
  compareMinY(a, b) { return this.g.py[a] - this.g.py[b]; }
}

class EdgeIdTree extends RBush {
  constructor(g) { super(); this.g = g; }
  toBBox(i) {
    const c = this.g.ec, o = i * 4;
    return { minX: Math.min(c[o], c[o + 2]), minY: Math.min(c[o + 1], c[o + 3]), maxX: Math.max(c[o], c[o + 2]), maxY: Math.max(c[o + 1], c[o + 3]) };
  }
  compareMinX(a, b) { const c = this.g.ec; return Math.min(c[a * 4], c[a * 4 + 2]) - Math.min(c[b * 4], c[b * 4 + 2]); }
  compareMinY(a, b) { const c = this.g.ec; return Math.min(c[a * 4 + 1], c[a * 4 + 3]) - Math.min(c[b * 4 + 1], c[b * 4 + 3]); }
}

// RBush calls toBBox and the comparisons unbound in places: bind them to the tree.
function bound(tree) {
  tree.toBBox = tree.toBBox.bind(tree);
  tree.compareMinX = tree.compareMinX.bind(tree);
  tree.compareMinY = tree.compareMinY.bind(tree);
  return tree;
}

// Loaded in slices of this many items, as the wrapper trees were (the same
// slices give the same tree).
export const INDEX_LOAD_CHUNK = 8000;

// RBush loads fewer items than a node's minimum one by one through insert(),
// which skips a falsy item: item number 0 would be left out of the tree. Such
// a slice goes in through _insert, the step insert() takes for a truthy item,
// so the tree is the same as the wrapper trees built.
function loadSlice(tree, list) {
  if (list.length >= tree._minEntries) { tree.load(list); return; }
  for (const id of list) tree._insert(id, tree.data.height - 1);
}

async function loadIds(tree, count, pause) {
  if (!count) return;
  const ids = (start, end) => { const a = new Array(end - start); for (let k = start; k < end; k++) a[k - start] = k; return a; };
  if (count <= INDEX_LOAD_CHUNK) { loadSlice(tree, ids(0, count)); return; }
  for (let start = 0; start < count; start += INDEX_LOAD_CHUNK) {
    loadSlice(tree, ids(start, Math.min(count, start + INDEX_LOAD_CHUNK)));
    if (start + INDEX_LOAD_CHUNK < count) await pause();
  }
}

/** Builds `g.index` ({ packed: true, pointTree, edgeTree, geometry }) in slices. */
export async function indexPackedGeometry(g, pause = async () => {}) {
  const pointTree = bound(new PointIdTree(g));
  const edgeTree = bound(new EdgeIdTree(g));
  await loadIds(pointTree, g.pointCount, pause);
  await loadIds(edgeTree, g.edgeCount, pause);
  g.index = { packed: true, pointTree, edgeTree, geometry: g };
  return g.index;
}

/** Points and edges (objects) whose boxes meet the square of `radius` around (x, y), in R-tree order. */
export function searchPackedIndex(index, x, y, radius) {
  const r = Number.isFinite(radius) ? radius : 0;
  const box = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
  const g = index.geometry;
  const pointIds = index.pointTree.search(box);
  const edgeIds = index.edgeTree.search(box);
  const points = new Array(pointIds.length);
  const edges = new Array(edgeIds.length);
  for (let i = 0; i < pointIds.length; i++) points[i] = g.pointAt(pointIds[i]);
  for (let i = 0; i < edgeIds.length; i++) edges[i] = g.edgeAt(edgeIds[i]);
  return { points, edges };
}

/** Bytes the packed arrays hold (the R-tree's nodes not counted). */
export function packedBytes(g) {
  return g.px.byteLength + g.py.byteLength + g.ptype.byteLength + g.ec.byteLength + g.epen.byteLength;
}
