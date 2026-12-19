// Your own count symbols from a file: an SVG is read as vector paths; a PNG,
// JPEG or a PDF page (rendered first, symbol-import-app.js) is traced into
// filled outlines. Either way the result is a list of paths fitted into the
// count symbols' 24-unit square and drawn in the count's colour, so it is a
// count symbol like the built-in ones: counted per category, saved in the
// PDF as a vector appearance. Pure: no DOM, so node tests run it.
//
// Definition (kept in the app's local storage):
//   { v: 1, id: 'user.<slug>-<hash>', name, paths: [{ ops, fill: '' | 'nonzero' | 'evenodd', stroke: 0 | width }] }
//   ops: [['M', x, y], ['L', x, y], ['C', x1, y1, x2, y2, x, y], ['Q', x1, y1, x, y], ['Z']]

export const SYMBOL_DEF_VERSION = 1;
export const MAX_OPS = 20000;
export const MAX_IMPORTED_SYMBOLS = 200;
const DESIGN = 22; // fitted into 22 of the 24 units, leaving a margin

// ── A small XML reader (elements and attributes only) ─────────────────────
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/giu, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENTITIES[e.toLowerCase()];
});

/** Parse XML into { name, attrs, children } (text is ignored). Throws on bad nesting. */
export function parseXml(text) {
  const src = String(text || '').replace(/<!--[\s\S]*?-->/gu, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/gu, '')
    .replace(/<\?[\s\S]*?\?>/gu, '').replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/iu, '');
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const tag = /<\/?([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>/gu;
  let m;
  let count = 0;
  while ((m = tag.exec(src))) {
    if (++count > 50000) throw new Error('too many elements');
    const [whole, name, attrText, selfClose] = m;
    if (whole.startsWith('</')) {
      const open = stack.pop();
      if (!open || open.name !== name) throw new Error('bad nesting');
      continue;
    }
    const attrs = {};
    const at = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/gu;
    let a;
    while ((a = at.exec(attrText))) attrs[a[1].toLowerCase()] = unescape(a[2] ?? a[3] ?? '');
    const node = { name: name.replace(/^.*:/u, '').toLowerCase(), attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

// ── Affine transforms ───────────────────────────────────────────────────────
const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const nums = (s) => (String(s || '').match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/giu) || []).map(Number);

export function parseTransform(text) {
  let m = I;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/giu;
  let t;
  while ((t = re.exec(String(text || '')))) {
    const v = nums(t[2]);
    const k = t[1].toLowerCase();
    let n = I;
    if (k === 'matrix' && v.length === 6) n = v;
    else if (k === 'translate') n = [1, 0, 0, 1, v[0] || 0, v[1] || 0];
    else if (k === 'scale') n = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (k === 'rotate') {
      const r = ((v[0] || 0) * Math.PI) / 180;
      const c = Math.cos(r); const s = Math.sin(r);
      n = [c, s, -s, c, 0, 0];
      if (v.length >= 3) n = mul(mul([1, 0, 0, 1, v[1], v[2]], n), [1, 0, 0, 1, -v[1], -v[2]]);
    } else if (k === 'skewx') n = [1, 0, Math.tan(((v[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (k === 'skewy') n = [1, Math.tan(((v[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    m = mul(m, n);
  }
  return m;
}

// ── SVG path data to M/L/C/Q/Z ───────────────────────────────────────────────
function arcToCubics(x1, y1, rx, ry, phi, large, sweep, x2, y2) {
  // SVG implementation notes F.6 (endpoint to centre), then ≤ 90° Béziers.
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [['L', x2, y2]];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const cphi = Math.cos(phi); const sphi = Math.sin(phi);
  const dx = (x1 - x2) / 2; const dy = (y1 - y2) / 2;
  const xp = cphi * dx + sphi * dy; const yp = -sphi * dx + cphi * dy;
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const den = rx * rx * yp * yp + ry * ry * xp * xp;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * yp) / ry; const cyp = (-coef * ry * xp) / rx;
  const cx = cphi * cxp - sphi * cyp + (x1 + x2) / 2;
  const cy = sphi * cxp + cphi * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const segs = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2)));
  const d = dt / segs;
  const k = (4 / 3) * Math.tan(d / 4);
  const out = [];
  const pt = (t) => [cx + rx * Math.cos(t) * cphi - ry * Math.sin(t) * sphi, cy + rx * Math.cos(t) * sphi + ry * Math.sin(t) * cphi];
  const dpt = (t) => [-rx * Math.sin(t) * cphi - ry * Math.cos(t) * sphi, -rx * Math.sin(t) * sphi + ry * Math.cos(t) * cphi];
  for (let i = 0; i < segs; i++) {
    const a = t1 + i * d; const b = a + d;
    const [ax, ay] = pt(a); const [bx, by] = pt(b);
    const [dax, day] = dpt(a); const [dbx, dby] = dpt(b);
    out.push(['C', ax + k * dax, ay + k * day, bx - k * dbx, by - k * dby, bx, by]);
  }
  return out;
}

/** SVG path data to absolute M/L/C/Q/Z ops. */
export function parsePathData(d) {
  const tokens = String(d || '').match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gu) || [];
  const ops = [];
  let i = 0; let cmd = ''; let x = 0; let y = 0; let sx = 0; let sy = 0;
  let lastC = null; let lastQ = null;
  const n = () => Number(tokens[i++]);
  const more = () => i < tokens.length && !/[A-Za-z]/u.test(tokens[i]);
  while (i < tokens.length) {
    if (/[A-Za-z]/u.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') { ops.push(['Z']); x = sx; y = sy; lastC = lastQ = null; if (!more()) continue; cmd = rel ? 'l' : 'L'; continue; }
    if (!more()) break;
    if (C === 'M') {
      x = (rel ? x : 0) + n(); y = (rel ? y : 0) + n(); sx = x; sy = y; ops.push(['M', x, y]);
      cmd = rel ? 'l' : 'L'; lastC = lastQ = null; continue;
    }
    if (C === 'L') { x = (rel ? x : 0) + n(); y = (rel ? y : 0) + n(); ops.push(['L', x, y]); lastC = lastQ = null; continue; }
    if (C === 'H') { x = (rel ? x : 0) + n(); ops.push(['L', x, y]); lastC = lastQ = null; continue; }
    if (C === 'V') { y = (rel ? y : 0) + n(); ops.push(['L', x, y]); lastC = lastQ = null; continue; }
    if (C === 'C' || C === 'S') {
      let x1; let y1;
      if (C === 'C') { x1 = (rel ? x : 0) + n(); y1 = (rel ? y : 0) + n(); } else { [x1, y1] = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y]; }
      const x2 = (rel ? x : 0) + n(); const y2 = (rel ? y : 0) + n();
      x = (rel ? x : 0) + n(); y = (rel ? y : 0) + n();
      ops.push(['C', x1, y1, x2, y2, x, y]); lastC = [x2, y2]; lastQ = null; continue;
    }
    if (C === 'Q' || C === 'T') {
      let x1; let y1;
      if (C === 'Q') { x1 = (rel ? x : 0) + n(); y1 = (rel ? y : 0) + n(); } else { [x1, y1] = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y]; }
      x = (rel ? x : 0) + n(); y = (rel ? y : 0) + n();
      ops.push(['Q', x1, y1, x, y]); lastQ = [x1, y1]; lastC = null; continue;
    }
    if (C === 'A') {
      const rx = n(); const ry = n(); const rot = n(); const large = n(); const sweep = n();
      const nx = (rel ? x : 0) + n(); const ny = (rel ? y : 0) + n();
      ops.push(...arcToCubics(x, y, rx, ry, (rot * Math.PI) / 180, !!large, !!sweep, nx, ny));
      x = nx; y = ny; lastC = lastQ = null; continue;
    }
    break;
  }
  return ops.filter((op) => op.slice(1).every(Number.isFinite));
}

function ellipseOps(cx, cy, rx, ry) {
  const k = 0.5522847498;
  return [['M', cx + rx, cy], ['C', cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry],
    ['C', cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy], ['C', cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry],
    ['C', cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy], ['Z']];
}

function styleOf(node, inherited) {
  const style = { ...inherited };
  const decl = {};
  for (const part of String(node.attrs.style || '').split(';')) {
    const [k, v] = part.split(':').map((s) => s && s.trim());
    if (k && v) decl[k.toLowerCase()] = v;
  }
  const get = (k) => decl[k] ?? node.attrs[k];
  if (get('fill') !== undefined) style.fill = get('fill');
  if (get('stroke') !== undefined) style.stroke = get('stroke');
  if (get('stroke-width') !== undefined) style.strokeWidth = Number.parseFloat(get('stroke-width'));
  if (get('fill-rule') !== undefined) style.fillRule = get('fill-rule');
  if (get('display') === 'none' || get('visibility') === 'hidden') style.hidden = true;
  return style;
}

const painted = (v) => v !== undefined && v !== null && v !== 'none' && v !== 'transparent';

/** The paths of an SVG document, in its own units, with transforms applied. */
export function svgPaths(text) {
  const root = parseXml(text);
  const svg = root.children.find((c) => c.name === 'svg');
  if (!svg) throw new Error('not an SVG file');
  const out = [];
  let ops = 0;
  const walk = (node, m, style) => {
    if (['defs', 'clippath', 'mask', 'symbol', 'title', 'desc', 'metadata', 'style', 'script', 'pattern', 'lineargradient', 'radialgradient', 'text'].includes(node.name)) return;
    const s = styleOf(node, style);
    if (s.hidden) return;
    const mm = node.attrs.transform ? mul(m, parseTransform(node.attrs.transform)) : m;
    const a = node.attrs;
    const f = (k, d = 0) => (Number.isFinite(Number.parseFloat(a[k])) ? Number.parseFloat(a[k]) : d);
    let path = null;
    switch (node.name) {
      case 'path': path = parsePathData(a.d); break;
      case 'line': path = [['M', f('x1'), f('y1')], ['L', f('x2'), f('y2')]]; break;
      case 'polyline': case 'polygon': {
        const v = nums(a.points);
        path = [];
        for (let k = 0; k + 1 < v.length; k += 2) path.push([k ? 'L' : 'M', v[k], v[k + 1]]);
        if (node.name === 'polygon' && path.length) path.push(['Z']);
        break;
      }
      case 'rect': {
        const x = f('x'); const y = f('y'); const w = f('width'); const h = f('height');
        if (w > 0 && h > 0) path = [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
        break;
      }
      case 'circle': if (f('r') > 0) path = ellipseOps(f('cx'), f('cy'), f('r'), f('r')); break;
      case 'ellipse': if (f('rx') > 0 && f('ry') > 0) path = ellipseOps(f('cx'), f('cy'), f('rx'), f('ry')); break;
      default: break;
    }
    if (path && path.length) {
      ops += path.length;
      if (ops > MAX_OPS) throw new Error('the drawing is too detailed for a symbol');
      const scale = Math.sqrt(Math.abs(mm[0] * mm[3] - mm[1] * mm[2])) || 1;
      const t = path.map(([c, ...v]) => {
        const p = [];
        for (let k = 0; k < v.length; k += 2) p.push(...apply(mm, v[k], v[k + 1]));
        return [c, ...p];
      });
      const fill = painted(s.fill ?? 'black') && node.name !== 'line' && node.name !== 'polyline' ? (s.fillRule === 'evenodd' ? 'evenodd' : 'nonzero') : '';
      const stroke = painted(s.stroke) ? Math.max(0.1, (Number.isFinite(s.strokeWidth) ? s.strokeWidth : 1) * scale) : 0;
      if (fill || stroke) out.push({ ops: t, fill, stroke });
    }
    for (const c of node.children) walk(c, mm, s);
  };
  // The viewBox origin moves to 0; fitting happens afterwards.
  walk(svg, I, {});
  return out;
}

// ── Tracing a bitmap into outlines ──────────────────────────────────────────
/**
 * Outlines of the dark pixels: `ink(x, y)` says whether a pixel is ink.
 * Each boundary between ink and paper becomes an edge; edges are linked
 * into closed loops and straight runs merged. Filled even-odd, the loops
 * give the shape with its holes.
 */
export function traceInk(width, height, ink) {
  const at = (x, y) => x >= 0 && y >= 0 && x < width && y < height && ink(x, y);
  // Directed edges with ink on the right: start point key -> list of end points.
  const next = new Map();
  const key = (x, y) => y * (width + 1) + x;
  const add = (x1, y1, x2, y2) => {
    const k = key(x1, y1);
    if (!next.has(k)) next.set(k, []);
    next.get(k).push([x2, y2]);
  };
  let edges = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) { add(x, y, x + 1, y); edges++; }
      if (!at(x + 1, y)) { add(x + 1, y, x + 1, y + 1); edges++; }
      if (!at(x, y + 1)) { add(x + 1, y + 1, x, y + 1); edges++; }
      if (!at(x - 1, y)) { add(x, y + 1, x, y); edges++; }
      if (edges > MAX_OPS * 4) throw new Error('the picture is too detailed for a symbol');
    }
  }
  const loops = [];
  for (const [startKey, list] of next) {
    while (list.length) {
      const sx = startKey % (width + 1);
      const sy = Math.floor(startKey / (width + 1));
      const pts = [[sx, sy]];
      let [cx, cy] = list.pop();
      let guard = 0;
      while ((cx !== sx || cy !== sy) && guard++ < 1e6) {
        pts.push([cx, cy]);
        const outs = next.get(key(cx, cy));
        if (!outs || !outs.length) break;
        [cx, cy] = outs.pop();
      }
      // Merge collinear points.
      const simple = pts.filter((p, i) => {
        const a = pts[(i - 1 + pts.length) % pts.length];
        const b = pts[(i + 1) % pts.length];
        return (p[0] - a[0]) * (b[1] - p[1]) !== (p[1] - a[1]) * (b[0] - p[0]);
      });
      if (simple.length >= 3) loops.push(simple);
    }
  }
  // One path for all loops: filled even-odd, an inner loop is a hole.
  if (!loops.length) return [];
  return [{ ops: loops.flatMap((loop) => [['M', ...loop[0]], ...loop.slice(1).map((p) => ['L', ...p]), ['Z']]), fill: 'evenodd', stroke: 0 }];
}

/**
 * Ink of an RGBA image: dark and opaque pixels (luminance below `threshold`
 * after compositing on white). Returns ink(x, y).
 */
export function inkOfRgba(data, width, threshold = 160) {
  return (x, y) => {
    const i = (y * width + x) * 4;
    const a = data[i + 3] / 255;
    const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) * a + 255 * (1 - a);
    return lum < threshold;
  };
}

// ── Fitting and drawing ─────────────────────────────────────────────────────
function boundsOf(paths) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const p of paths) {
    const pad = (p.stroke || 0) / 2;
    for (const [, ...v] of p.ops) {
      for (let k = 0; k + 1 < v.length; k += 2) {
        minX = Math.min(minX, v[k] - pad); maxX = Math.max(maxX, v[k] + pad);
        minY = Math.min(minY, v[k + 1] - pad); maxY = Math.max(maxY, v[k + 1] + pad);
      }
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

const r2 = (v) => Math.round(v * 100) / 100;

/** Paths fitted and centred in the 24-unit design square (−12…12). */
export function fitPaths(paths) {
  const b = boundsOf(paths);
  if (!b) throw new Error('the file has nothing to draw');
  const w = b.maxX - b.minX; const h = b.maxY - b.minY;
  const s = DESIGN / Math.max(w, h, 1e-6);
  const cx = (b.minX + b.maxX) / 2; const cy = (b.minY + b.maxY) / 2;
  return paths.map((p) => ({
    fill: p.fill || '', stroke: p.stroke ? r2(Math.max(0.3, p.stroke * s)) : 0,
    ops: p.ops.map(([c, ...v]) => [c, ...v.map((n, k) => r2((n - (k % 2 ? cy : cx)) * s))]),
  }));
}

function slug(name) {
  const base = String(name || 'symbol').replace(/\.[a-z0-9]+$/iu, '').normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || 'symbol';
  let h = 0x811c9dc5;
  for (const ch of String(name)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${base}-${((h ^ Date.now()) >>> 0).toString(36).slice(-6)}`;
}

/** A symbol definition from fitted paths. */
export function makeSymbolDef(name, paths, { id } = {}) {
  const clean = String(name || 'Symbol').replace(/\.[a-z0-9]+$/iu, '').replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 48) || 'Symbol';
  return { v: SYMBOL_DEF_VERSION, id: id || `user.${slug(clean)}`, name: clean, paths: fitPaths(paths) };
}

const OP_ARITY = { M: 2, L: 2, C: 6, Q: 4, Z: 0 };

/** A stored definition checked again (it comes from local storage), or null. */
export function validSymbolDef(def) {
  if (!def || def.v !== SYMBOL_DEF_VERSION || typeof def.id !== 'string' || !/^user\.[a-z0-9-]{1,60}$/u.test(def.id)) return null;
  if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > 48 || !Array.isArray(def.paths)) return null;
  let total = 0;
  for (const p of def.paths) {
    if (!p || !Array.isArray(p.ops) || !['', 'nonzero', 'evenodd'].includes(p.fill) || !(p.stroke === 0 || (p.stroke > 0 && p.stroke < 24))) return null;
    for (const op of p.ops) {
      total++;
      if (!Array.isArray(op) || !(op[0] in OP_ARITY) || op.length !== OP_ARITY[op[0]] + 1) return null;
      if (!op.slice(1).every((n) => Number.isFinite(n) && Math.abs(n) <= 13)) return null;
    }
  }
  return total > 0 && total <= MAX_OPS ? def : null;
}

/** The count symbol's draw function for a definition. */
export function drawSymbolDef(def) {
  return (ctx, box) => {
    const s = Math.min(box.width, box.height);
    const col = box.color || '#e11d48';
    ctx.save();
    ctx.translate(box.width / 2, box.height / 2);
    ctx.scale(s / 24, s / 24);
    ctx.setLineDash([]);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const p of def.paths) {
      ctx.beginPath();
      for (const [c, ...v] of p.ops) {
        if (c === 'M') ctx.moveTo(v[0], v[1]);
        else if (c === 'L') ctx.lineTo(v[0], v[1]);
        else if (c === 'C') ctx.bezierCurveTo(v[0], v[1], v[2], v[3], v[4], v[5]);
        else if (c === 'Q') ctx.quadraticCurveTo(v[0], v[1], v[2], v[3]);
        else ctx.closePath();
      }
      if (p.fill) { ctx.fillStyle = col; ctx.fill(p.fill); }
      if (p.stroke) { ctx.strokeStyle = col; ctx.lineWidth = p.stroke; ctx.stroke(); }
    }
    ctx.restore();
  };
}
