// Finds how far a revised page has moved on its sheet.
//
// Both pages are given as RGBA rasters at the same scale. The result is the
// move, in raster pixels, that puts the old page's linework on the new page's,
// and how much of the linework then agrees. Moves only: a rotated or rescaled
// page is reported as not found, never guessed.
//
//   1. The edges of the ink are counted per column and per row. Comparing those
//      counts gives a few likely moves across and a few down.
//   2. Every combination is checked on the page itself: how much old linework
//      lands on new linework, and the other way round.
//   3. The best one is refined to a fraction of a pixel.
//
// Pure, no app state. The same two pages always give the same answer.

const INK = 15;              // mean departure from white that counts as ink (as change-detector)
const MAX_MOVE = 0.25;       // largest move tried, as a share of the page
const PEAKS = 6;             // likely moves kept per direction
const MAX_POINTS = 6000;     // linework points checked per page
const MIN_POINTS = 60;       // fewer than this is not enough linework to judge
const MIN_AGREEMENT = 0.5;   // share of linework that has to agree
const MIN_LEAD = 0.08;       // how much better than any other move it has to be

/** Mean darkness per pixel, 0 (paper) to 255. */
function darknessOf({ width, height, data }) {
  const rgba = data.data || data;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = rgba[p + 3] === 0 ? 0 : 255 - (rgba[p] + rgba[p + 1] + rgba[p + 2]) / 3;
  }
  return out;
}

/** Ink pixels with paper beside them. A solid area counts by its outline. */
function edgesOf(dark, width, height) {
  const edge = new Uint8Array(width * height);
  const columns = new Float64Array(width);
  const rows = new Float64Array(height);
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (dark[i] <= INK) continue;
      if (dark[i - 1] > INK && dark[i + 1] > INK && dark[i - width] > INK && dark[i + width] > INK) continue;
      edge[i] = 1;
      columns[x]++;
      rows[y]++;
      count++;
    }
  }
  return { edge, columns, rows, count };
}

// Long lines stand out, but one border must not outweigh the drawing.
function flatten(counts) {
  const n = counts.length;
  const out = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) { out[i] = Math.sqrt(counts[i]); mean += out[i]; }
  mean /= n || 1;
  for (let i = 0; i < n; i++) out[i] -= mean;
  return out;
}

function likelyMoves(oldCounts, newCounts) {
  const a = flatten(oldCounts);
  const b = flatten(newCounts);
  const limit = Math.floor(Math.min(a.length, b.length) * MAX_MOVE);
  const sums = [];
  for (let move = -limit; move <= limit; move++) {
    let sum = 0;
    const from = Math.max(0, -move);
    const to = Math.min(a.length, b.length - move);
    for (let i = from; i < to; i++) sum += a[i] * b[i + move];
    sums.push({ move, sum });
  }
  sums.sort((p, q) => q.sum - p.sum || Math.abs(p.move) - Math.abs(q.move));
  const kept = [0];
  for (const { move } of sums) {
    if (kept.length > PEAKS) break;
    if (kept.every(other => Math.abs(other - move) > 2)) kept.push(move);
  }
  return kept;
}

/** Evenly spread linework points, at most MAX_POINTS. */
function pointsOf({ edge, count }, width) {
  const step = Math.max(1, count / MAX_POINTS);
  const points = [];
  let seen = 0;
  let next = 0;
  for (let i = 0; i < edge.length; i++) {
    if (!edge[i]) continue;
    if (seen >= next) { points.push(i % width, (i / width) | 0); next += step; }
    seen++;
  }
  return points;
}

/** 2 on linework, 1 beside it. */
function reachOf({ edge }, width, height) {
  const reach = new Uint8Array(edge.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!edge[i]) continue;
      for (let r = -width; r <= width; r += width) {
        for (let c = -1; c <= 1; c++) if (!reach[i + r + c]) reach[i + r + c] = 1;
      }
    }
  }
  for (let i = 0; i < edge.length; i++) if (edge[i]) reach[i] = 2;
  return reach;
}

// `near` is the share of points on or beside the other page's linework.
// `exact` weighs points right on it double, to pick between neighbouring moves.
function landing(points, reach, width, height, dx, dy) {
  let near = 0;
  let exact = 0;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i] + dx;
    const y = points[i + 1] + dy;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const hit = reach[y * width + x];
    if (hit) { near++; exact += hit; }
  }
  const total = points.length / 2;
  return { near: near / total, exact: exact / (2 * total) };
}

// The last fraction of a pixel, from how the darkness changes across each line.
function fractionOf(points, oldDark, oldWidth, newDark, newWidth, newHeight, dx, dy) {
  let ux = 0;
  let uy = 0;
  const at = (x, y) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    if (x0 < 1 || y0 < 1 || x0 >= newWidth - 2 || y0 >= newHeight - 2) return -1;
    const fx = x - x0;
    const fy = y - y0;
    const i = y0 * newWidth + x0;
    return (newDark[i] * (1 - fx) + newDark[i + 1] * fx) * (1 - fy)
      + (newDark[i + newWidth] * (1 - fx) + newDark[i + newWidth + 1] * fx) * fy;
  };
  for (let round = 0; round < 4; round++) {
    let xx = 0; let yy = 0; let xy = 0; let xe = 0; let ye = 0;
    for (let i = 0; i < points.length; i += 2) {
      for (let side = -1; side <= 1; side++) {
        // The line and the paper on both sides of it, along each direction.
        for (let axis = 0; axis < 2; axis++) {
          const px = points[i] + (axis ? 0 : side);
          const py = points[i + 1] + (axis ? side : 0);
          const x = px + dx + ux;
          const y = py + dy + uy;
          const here = at(x, y);
          if (here < 0) continue;
          const gx = (at(x + 0.5, y) - at(x - 0.5, y));
          const gy = (at(x, y + 0.5) - at(x, y - 0.5));
          const error = oldDark[py * oldWidth + px] - here;
          if (Math.abs(error) > 200) continue; // changed work, not a small move
          xx += gx * gx; yy += gy * gy; xy += gx * gy;
          xe += gx * error; ye += gy * error;
        }
      }
    }
    const det = xx * yy - xy * xy;
    if (!(det > 1e-6 * xx * yy)) break;
    const clamp = value => Math.max(-0.5, Math.min(0.5, value));
    ux += clamp((yy * xe - xy * ye) / det);
    uy += clamp((xx * ye - xy * xe) / det);
    if (Math.abs(ux) > 1 || Math.abs(uy) > 1) return { ux: 0, uy: 0 };
  }
  return { ux, uy };
}

const NOT_FOUND = Object.freeze({ status: 'unsure', dx: 0, dy: 0, agreement: 0 });

/**
 * @param {{width:number,height:number,data:object}} oldPage raster of the old page
 * @param {{width:number,height:number,data:object}} newPage raster of the new page, same scale
 * @returns {{status:'moved'|'in-place'|'unsure', dx:number, dy:number, agreement:number}}
 *   `moved`: shift the old page by dx, dy. `in-place`: the pages already line
 *   up. `unsure`: nothing fits clearly better than the rest; dx and dy are 0.
 */
export function findPageMove(oldPage, newPage) {
  if (!oldPage || !newPage) return { ...NOT_FOUND };
  const { width: ow, height: oh } = oldPage;
  const { width: nw, height: nh } = newPage;
  const oldDark = darknessOf(oldPage);
  const newDark = darknessOf(newPage);
  // Nothing to line up, also when both sheets are blank.
  if (ow === nw && oh === nh && oldDark.every((value, i) => value === newDark[i])) {
    return { status: 'in-place', dx: 0, dy: 0, agreement: 1 };
  }
  const oldEdges = edgesOf(oldDark, ow, oh);
  const newEdges = edgesOf(newDark, nw, nh);
  if (oldEdges.count < MIN_POINTS || newEdges.count < MIN_POINTS) return { ...NOT_FOUND };

  const oldPoints = pointsOf(oldEdges, ow);
  const newPoints = pointsOf(newEdges, nw);
  const oldReach = reachOf(oldEdges, ow, oh);
  const newReach = reachOf(newEdges, nw, nh);
  // Added or removed work lowers one of the two shares, not both.
  const check = (dx, dy) => {
    const there = landing(oldPoints, newReach, nw, nh, dx, dy);
    const back = landing(newPoints, oldReach, ow, oh, -dx, -dy);
    return { dx, dy, agreement: (there.near + back.near) / 2, exact: (there.exact + back.exact) / 2 };
  };

  const stay = check(0, 0);
  const tried = [];
  for (const dx of likelyMoves(oldEdges.columns, newEdges.columns)) {
    for (const dy of likelyMoves(oldEdges.rows, newEdges.rows)) tried.push(check(dx, dy));
  }
  tried.sort((a, b) => b.exact - a.exact || Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));
  let best = tried[0];
  for (let y = tried[0].dy - 2; y <= tried[0].dy + 2; y++) {
    for (let x = tried[0].dx - 2; x <= tried[0].dx + 2; x++) {
      const candidate = check(x, y);
      if (candidate.exact > best.exact) best = candidate;
    }
  }

  if (best.agreement < MIN_AGREEMENT) return { ...NOT_FOUND, agreement: best.agreement };
  const inPlace = { status: 'in-place', dx: 0, dy: 0, agreement: stay.agreement };
  const small = Math.max(Math.abs(best.dx), Math.abs(best.dy)) <= 2;
  // A page that lines up as it is stays where it is.
  if (!small && stay.agreement >= best.agreement - MIN_LEAD) return inPlace;
  const rival = !small && tried.some(other => other.agreement > best.agreement - MIN_LEAD
    && Math.max(Math.abs(other.dx - best.dx), Math.abs(other.dy - best.dy)) > 3);
  if (rival) return { ...NOT_FOUND, agreement: best.agreement };

  const { ux, uy } = fractionOf(oldPoints, oldDark, ow, newDark, nw, nh, best.dx, best.dy);
  const move = { status: 'moved', dx: best.dx + ux, dy: best.dy + uy, agreement: best.agreement };
  return Math.hypot(move.dx, move.dy) < 0.15 ? inPlace : move;
}
