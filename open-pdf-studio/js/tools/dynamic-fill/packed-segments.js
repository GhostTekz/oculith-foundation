// The boundary segments of a page for Dynamic Fill, read straight from the
// page's packed snap geometry (tools/pdf-snap-geometry.js) instead of from an
// object per edge.
//
// The fill itself runs in a Web Worker (fill-engine.js), which gets the
// segments as one Float64Array of x1, y1, x2, y2. Taking the page's edges as
// objects to fill that array made every edge of the sheet an object (about
// 350,000 on a dense data-center sheet) and kept them with the page for as
// long as its geometry was kept. Here the segments are the numbers of the
// edges that bound a fill, in drawing order; the array for the worker and
// the lines for polygonize are read from the packed coordinates. The values
// are the same doubles in the same order, so a fill gives the same region.
//
// Pure: no app imports, so the node tests drive it directly.

/** Whether an edge with this pen bounds a fill (fill-region.js boundarySegments). */
function penBounds(pen, min) {
  if (!pen) return true;
  if (pen.paint === 'n') return false;
  if (min > 0 && pen.paint === 's' && Number.isFinite(pen.w) && pen.w < min) return false;
  return true;
}

/**
 * The edges of `geometry` (a PackedGeometry) that bound a fill at line
 * weight `minWeight`: the same segments, in the same order, as
 * boundarySegments(geometry.allEdges(), minWeight).
 */
export class PackedBoundarySegments {
  constructor(geometry, minWeight = 0) {
    const min = Number(minWeight) > 0 ? Number(minWeight) : 0;
    const { epen, pens, edgeCount } = geometry;
    const keep = pens.map((pen) => penBounds(pen, min));
    const ids = new Int32Array(edgeCount);
    let n = 0;
    for (let i = 0; i < edgeCount; i++) {
      const p = epen[i];
      if (p < 0 || keep[p]) ids[n++] = i;
    }
    this.geometry = geometry;
    this.ids = n === edgeCount ? ids : ids.slice(0, n);
    this.length = n;
    this._segments = null;
  }

  /** The segments as x1, y1, x2, y2 per segment (a new array, to transfer). */
  buffer() {
    const { ids, length } = this;
    const ec = this.geometry.ec;
    const buf = new Float64Array(length * 4);
    for (let k = 0; k < length; k++) {
      const o = ids[k] * 4;
      buf[4 * k] = ec[o];
      buf[4 * k + 1] = ec[o + 1];
      buf[4 * k + 2] = ec[o + 2];
      buf[4 * k + 3] = ec[o + 3];
    }
    return buf;
  }

  /** fn(x1, y1, x2, y2) per segment in order; stops when fn returns false. */
  forEachSegment(fn) {
    const { ids, length } = this;
    const ec = this.geometry.ec;
    for (let k = 0; k < length; k++) {
      const o = ids[k] * 4;
      if (fn(ec[o], ec[o + 1], ec[o + 2], ec[o + 3]) === false) return false;
    }
    return true;
  }

  /**
   * The segments as { x1, y1, x2, y2 } objects, made once and kept with this
   * list: for the fill run in place where there is no worker (the gap
   * bridges are cached on this array).
   */
  segments() {
    if (!this._segments) {
      const buf = this.buffer();
      const out = new Array(this.length);
      for (let k = 0; k < out.length; k++) out[k] = { x1: buf[4 * k], y1: buf[4 * k + 1], x2: buf[4 * k + 2], y2: buf[4 * k + 3] };
      this._segments = out;
    }
    return this._segments;
  }
}

/** Whether `edges` is a PackedBoundarySegments (else an array of segment objects). */
export const isPackedSegments = (edges) => edges instanceof PackedBoundarySegments;

/** The segments as objects: the array itself, or a packed list's segments(). */
export const segmentObjects = (edges) => (isPackedSegments(edges) ? edges.segments() : edges);

/**
 * A packed list followed by more segment objects (temporary boundary lines),
 * read through forEachSegment: what edges.concat(extra) is for an array.
 */
export function withExtraSegments(packed, extra) {
  return {
    forEachSegment(fn) {
      if (packed.forEachSegment(fn) === false) return false;
      for (const s of extra) if (fn(s.x1, s.y1, s.x2, s.y2) === false) return false;
      return true;
    },
  };
}
