/**
 * Geometric text selection.
 *
 * The browser's own selection walks the text layer in DOM order, which is the
 * PDF's content-stream order. On a drawing that order has little to do with
 * where the text sits: a drag between two labels a line apart can take a
 * title block on the other side of the sheet with it. This module selects by
 * position instead. It is pure: it works on boxes in screen coordinates and
 * asks the caller for character edges, so it runs without a DOM.
 *
 * A box is one text run: { id, l, t, r, b, dir, n } with the screen rectangle,
 * the reading direction and the number of characters. dir is the direction
 * the text reads on screen: 'R' left to right, 'U' bottom to top (a run turned
 * a quarter counter-clockwise), 'L' upside down, 'D' top to bottom.
 *
 * Every direction is handled in its own reading frame: u runs along the
 * text, v runs to the next line. For 'R' that is simply u = x, v = y.
 */

/** A run is a new cell when the gap to the previous one exceeds this many line heights. */
export const CELL_GAP = 2.5;
/** Lines belong to one block when the space between them is at most this many line heights. */
export const BLOCK_LINE_GAP = 1.1;
/** Lines of one block have about the same text height. */
export const BLOCK_HEIGHT_RATIO = 1.35;

const DIRS = { R: [1, 0], U: [0, -1], L: [-1, 0], D: [0, 1] };

/** Screen point to the reading frame of a direction. */
export function toFrame(dir, x, y) {
  const [ux, uy] = DIRS[dir] || DIRS.R;
  return { u: x * ux + y * uy, v: x * -uy + y * ux };
}

/** Screen rectangle to its bounding rectangle in the reading frame of a direction. */
export function rectToFrame(dir, rect) {
  const a = toFrame(dir, rect.l, rect.t);
  const b = toFrame(dir, rect.r, rect.b);
  return { u0: Math.min(a.u, b.u), u1: Math.max(a.u, b.u), v0: Math.min(a.v, b.v), v1: Math.max(a.v, b.v) };
}

function framed(box) {
  const f = rectToFrame(box.dir, box);
  return { ...box, ...f, h: f.v1 - f.v0, vc: (f.v0 + f.v1) / 2 };
}

/**
 * Group boxes into lines. Boxes of one direction on the same baseline band
 * form a row; a row is cut into lines (cells) at gaps wider than CELL_GAP
 * line heights, so the two cells of a table row are two lines.
 * @returns {Array<{dir, row, items, u0, u1, v0, v1, h, vc}>} sorted by direction, then v, then u
 */
export function buildLines(boxes, cellGap = CELL_GAP) {
  const lines = [];
  let rowSeq = 0;
  for (const dir of Object.keys(DIRS)) {
    const items = boxes.filter(b => (b.dir || 'R') === dir && b.r > b.l && b.b > b.t).map(framed);
    if (!items.length) continue;
    items.sort((a, b) => a.vc - b.vc || a.u0 - b.u0);
    const rows = [];
    for (const it of items) {
      const row = rows[rows.length - 1];
      // Same row: the centre lies within the row's band, measured against the
      // smaller of the two heights so a superscript still joins its line.
      if (row && Math.abs(it.vc - row.vc) <= 0.5 * Math.min(it.h, row.h)) {
        row.items.push(it);
        row.h = Math.max(row.h, it.h);
      } else {
        rows.push({ items: [it], vc: it.vc, h: it.h });
      }
    }
    for (const row of rows) {
      row.items.sort((a, b) => a.u0 - b.u0);
      const rowId = rowSeq++;
      let cur = null;
      for (const it of row.items) {
        const gap = cur ? it.u0 - cur.u1 : 0;
        if (!cur || gap > cellGap * Math.max(it.h, cur.h)) {
          cur = { dir, row: rowId, items: [], u0: it.u0, u1: it.u1, v0: it.v0, v1: it.v1, h: it.h };
          lines.push(cur);
        }
        cur.items.push(it);
        cur.u1 = Math.max(cur.u1, it.u1);
        cur.v0 = Math.min(cur.v0, it.v0);
        cur.v1 = Math.max(cur.v1, it.v1);
        cur.h = Math.max(cur.h, it.h);
      }
    }
  }
  for (const line of lines) line.vc = (line.v0 + line.v1) / 2;
  return lines;
}

const uOverlap = (a, b) => Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0);

/**
 * The block a line belongs to: the lines above and below it that stack into
 * one column of text. Two lines stack when they read the same way, overlap
 * along the text, have about the same height and sit at most BLOCK_LINE_GAP
 * line heights apart. Grown outward from the start line, so a neighbouring
 * column or a label elsewhere on the sheet never joins.
 * @returns {Array} the block's lines, sorted top to bottom in reading order
 */
export function blockOf(lines, start) {
  const pool = lines.filter(l => l.dir === start.dir);
  const inBlock = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.pop();
    for (const other of pool) {
      if (inBlock.has(other)) continue;
      const gap = other.v0 >= cur.v1 ? other.v0 - cur.v1 : cur.v0 >= other.v1 ? cur.v0 - other.v1 : -1;
      if (gap < 0) continue; // same band: another cell of the row, not a line above or below
      const h = Math.max(cur.h, other.h);
      if (gap > BLOCK_LINE_GAP * h) continue;
      if (Math.max(cur.h, other.h) / Math.min(cur.h, other.h) > BLOCK_HEIGHT_RATIO) continue;
      if (uOverlap(cur, other) <= 0) continue;
      inBlock.add(other);
      queue.push(other);
    }
  }
  return [...inBlock].sort((a, b) => a.vc - b.vc || a.u0 - b.u0);
}

/** The line and box under a screen point, or null. `slack` widens every box (pixels). */
export function locate(lines, x, y, slack = 0) {
  let best = null;
  for (const line of lines) {
    for (const box of line.items) {
      if (x < box.l - slack || x > box.r + slack || y < box.t - slack || y > box.b + slack) continue;
      // Overlapping runs: take the one whose centre is nearest.
      const d = Math.hypot(x - (box.l + box.r) / 2, y - (box.t + box.b) / 2);
      if (!best || d < best.d) best = { line, box, d };
    }
  }
  return best ? { line: best.line, box: best.box } : null;
}

/** Index of the character boundary nearest to u. `edges` has n + 1 ascending entries. */
export function offsetAt(edges, u) {
  if (!edges || edges.length < 2) return 0;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const d = Math.abs(edges[i] - u);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/** Evenly spaced character edges, for a box whose glyphs were not measured. */
export function uniformEdges(box) {
  const f = rectToFrame(box.dir || 'R', box);
  const n = Math.max(1, box.n | 0);
  return Array.from({ length: n + 1 }, (_, i) => f.u0 + ((f.u1 - f.u0) * i) / n);
}

function positionIn(block, line, x, y, edgesOf) {
  const p = toFrame(line.dir, x, y);
  let box = line.items[0];
  let bestD = Infinity;
  for (const it of line.items) {
    const d = p.u < it.u0 ? it.u0 - p.u : p.u > it.u1 ? p.u - it.u1 : 0;
    if (d < bestD) { bestD = d; box = it; }
  }
  const offset = offsetAt(edgesOf(box), p.u);
  return { line, box, offset };
}

const order = (block, pos) => [block.indexOf(pos.line), pos.line.items.indexOf(pos.box), pos.offset];
const before = (a, b) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) < 0;

/**
 * Where a drag that began at `anchor` now ends: the position in the anchor's
 * block nearest to the pointer. Above the first line is the block's start,
 * below the last its end.
 */
export function focusIn(block, anchor, x, y, edgesOf) {
  const p = toFrame(anchor.line.dir, x, y);
  let line = null;
  let bestD = Infinity;
  for (const l of block) {
    const dv = p.v < l.v0 ? l.v0 - p.v : p.v > l.v1 ? p.v - l.v1 : 0;
    const du = p.u < l.u0 ? l.u0 - p.u : p.u > l.u1 ? p.u - l.u1 : 0;
    // Vertical distance decides; between cells of one row the nearer one wins.
    const d = dv * 1000 + du;
    if (d < bestD) { bestD = d; line = l; }
  }
  if (!line) return anchor;
  const first = block[0];
  const last = block[block.length - 1];
  if (p.v < first.v0) return { line: first, box: first.items[0], offset: 0 };
  if (p.v > last.v1) {
    const box = last.items[last.items.length - 1];
    return { line: last, box, offset: box.n };
  }
  return positionIn(block, line, x, y, edgesOf);
}

/**
 * The fragments between two positions of one block, in reading order.
 * @returns {Array<{line, parts: Array<{id, start, end}>}>}
 */
export function flowFragments(block, a, b) {
  let from = a;
  let to = b;
  if (before(order(block, b), order(block, a))) { from = b; to = a; }
  const i0 = block.indexOf(from.line);
  const i1 = block.indexOf(to.line);
  const out = [];
  for (let i = i0; i <= i1; i++) {
    const line = block[i];
    const parts = [];
    line.items.forEach((box, k) => {
      let start = 0;
      let end = box.n;
      if (line === from.line) {
        const fk = line.items.indexOf(from.box);
        if (k < fk) return;
        if (k === fk) start = from.offset;
      }
      if (line === to.line) {
        const tk = line.items.indexOf(to.box);
        if (k > tk) return;
        if (k === tk) end = to.offset;
      }
      if (end > start) parts.push({ id: box.id, start, end });
    });
    if (parts.length) out.push({ line, parts });
  }
  return out;
}

/**
 * Everything inside a screen rectangle, whatever block it belongs to: a run
 * counts when its centre line lies in the rectangle, and of a run that sticks
 * out only the characters whose centres are inside are taken.
 * @param {(box) => number[]} edgesOf character edges of a box in its reading frame
 * @returns {Array<{line, parts: Array<{id, start, end}>}>} in reading order
 */
export function boxFragments(boxes, rect, edgesOf) {
  const picked = [];
  const ranges = new Map();
  for (const box of boxes) {
    if (box.r <= rect.l || box.l >= rect.r || box.b <= rect.t || box.t >= rect.b) continue;
    const dir = box.dir || 'R';
    const f = rectToFrame(dir, box);
    const q = rectToFrame(dir, rect);
    const vc = (f.v0 + f.v1) / 2;
    if (vc < q.v0 || vc > q.v1) continue;
    let start = 0;
    let end = box.n;
    if (f.u0 < q.u0 || f.u1 > q.u1) {
      const edges = edgesOf(box);
      start = -1;
      end = -1;
      for (let i = 0; i < edges.length - 1; i++) {
        const c = (edges[i] + edges[i + 1]) / 2;
        if (c >= q.u0 && c <= q.u1) {
          if (start < 0) start = i;
          end = i + 1;
        }
      }
      if (start < 0) continue;
    }
    picked.push(box);
    ranges.set(box.id, { start, end });
  }
  return buildLines(picked)
    .map(line => ({ line, parts: line.items.map(b => ({ id: b.id, ...ranges.get(b.id) })) }));
}

/**
 * The selected text. Runs of one line are joined, with a space where the
 * drawing leaves one between them; cells of one row are separated by a tab
 * and rows by a line break, so a selection out of a schedule pastes into a
 * spreadsheet as a table.
 * @param {Array<{line, parts}>} fragments
 * @param {(id) => string} textOf the text of a box
 */
export function assembleText(fragments, textOf) {
  let out = '';
  let prev = null;
  for (const frag of fragments) {
    let lineText = '';
    let prevBox = null;
    for (const part of frag.parts) {
      const box = frag.line.items.find(b => b.id === part.id);
      const piece = textOf(part.id).slice(part.start, part.end);
      if (prevBox && box) {
        // Runs split inside a word (kerning, a font change) touch or overlap;
        // separate labels on one line leave a visible gap, however small.
        const gap = box.u0 - prevBox.u1;
        const needsSpace = gap > 0.08 * Math.max(box.h, prevBox.h)
          && !/\s$/u.test(lineText) && !/^\s/u.test(piece);
        if (needsSpace) lineText += ' ';
      }
      lineText += piece;
      prevBox = box;
    }
    if (prev) out += prev.line.row === frag.line.row && prev.line.dir === frag.line.dir ? '\t' : '\n';
    out += lineText.replace(/\s+$/u, '');
    prev = frag;
  }
  return out;
}

/** The word around a character offset: [start, end) of the run of non-space characters. */
export function wordAt(text, offset) {
  const n = text.length;
  let i = Math.max(0, Math.min(offset, n - 1));
  if (/\s/u.test(text[i] || '') && i > 0 && !/\s/u.test(text[i - 1])) i -= 1;
  if (/\s/u.test(text[i] || '')) return [i, Math.min(n, i + 1)];
  let start = i;
  let end = i + 1;
  while (start > 0 && !/\s/u.test(text[start - 1])) start -= 1;
  while (end < n && !/\s/u.test(text[end])) end += 1;
  return [start, end];
}
