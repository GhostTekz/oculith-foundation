/**
 * Select Text tool.
 *
 * Selects page text by where it sits on the sheet (geo-selection.js), not by
 * the order the PDF happens to store it in:
 *
 *   - a drag that starts on text selects within that block of text (a note, a
 *     paragraph, one cell or column), character by character;
 *   - a drag that starts beside text, or with Alt held, draws a box and takes
 *     the text inside it, across blocks, laid out as rows and cells;
 *   - a double click takes the word, a triple click the line, Shift+click
 *     extends, Ctrl/Cmd+A takes the page, Escape clears.
 *
 * The tool listens on the document and measures the text layer's spans
 * itself, so it does not depend on which layer has the pointer events. The
 * highlight is drawn in an overlay inside the text layer, in the layer's own
 * coordinates, so it follows scrolling and the layer's rotation. The browser's
 * selection is not used at all while this tool is active.
 */
import { state, getActiveDocument } from '../core/state.js';
import { ensureTextLayer, isTextLayerBuilt } from './text-layer.js';
import {
  assembleText, blockOf, boxFragments, buildLines, flowFragments, focusIn,
  locate, offsetAt, rectToFrame, toFrame, uniformEdges, wordAt,
} from './geo-selection.js';

const TOOL = 'selectText';
const DRAG_THRESHOLD = 3;
// A second or third press counts as a double or triple click within this time
// and distance of the previous one (pointer events carry no click count).
const MULTI_CLICK_MS = 450;
const MULTI_CLICK_PX = 5;
const OVERLAY_CLASS = 'ocu-text-selection';

let active = false;
let observer = null;
let redrawQueued = false;

/** The current selection, or null. */
let selection = null; // { layer, pageNum, fragments: [{ line, parts }], text, kind }
/** A drag in progress. */
let drag = null;
/** Anchor kept for Shift+click. */
let lastAnchor = null;
/** The previous press, for counting double and triple clicks. */
let lastPress = { time: 0, x: 0, y: 0, count: 0 };

function pressCount(e) {
  const now = e.timeStamp || performance.now();
  const again = now - lastPress.time <= MULTI_CLICK_MS
    && Math.hypot(e.clientX - lastPress.x, e.clientY - lastPress.y) <= MULTI_CLICK_PX;
  const count = again ? lastPress.count + 1 : 1;
  lastPress = { time: now, x: e.clientX, y: e.clientY, count };
  return count;
}

const dirCache = new WeakMap();
const edgeCache = new WeakMap();

// ── Measuring the text layer ──

function layerSpans(layer) {
  return [...layer.querySelectorAll('span:not(.markedContent)')];
}

function rangeRect(node, start, end) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range.getBoundingClientRect();
}

function textNodeOf(span) {
  for (const node of span.childNodes) if (node.nodeType === Node.TEXT_NODE && node.data.length) return node;
  return null;
}

/**
 * The layer's x and y axes as they appear on screen (per layer pixel), read
 * off the overlay's probes: this includes the layer's rotation and anything
 * its ancestors do.
 */
function layerBasis(layer) {
  const overlay = overlayOf(layer, true);
  const at = (k) => overlay.querySelector(`i[data-probe="${k}"]`).getBoundingClientRect();
  const o = at('o'), x = at('x'), y = at('y');
  return {
    ex: [(x.left - o.left) / 100, (x.top - o.top) / 100],
    ey: [(y.left - o.left) / 100, (y.top - o.top) / 100],
  };
}

/**
 * Reading direction of a span on screen: the direction its own x axis points
 * after its transform (PDF.js rotates a turned run with it) and the layer's.
 * Measured from the transform, not from the glyph boxes, so a single
 * character is read as surely as a sentence.
 */
function spanDir(span, basis) {
  const key = `${basis.ex[0].toFixed(3)},${basis.ex[1].toFixed(3)},${basis.ey[0].toFixed(3)},${basis.ey[1].toFixed(3)}`;
  const cached = dirCache.get(span);
  if (cached && cached.key === key) return cached.dir;
  let a = 1, b = 0;
  const transform = getComputedStyle(span).transform;
  if (transform && transform !== 'none') {
    const m = /matrix(?:3d)?\(([^)]+)\)/u.exec(transform);
    const v = m ? m[1].split(',').map(Number) : null;
    if (v && Number.isFinite(v[0]) && Number.isFinite(v[1])) { a = v[0]; b = v[1]; }
  }
  const dx = basis.ex[0] * a + basis.ey[0] * b;
  const dy = basis.ex[1] * a + basis.ey[1] * b;
  let dir = 'R';
  if (Math.hypot(dx, dy) > 1e-6) {
    dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'R' : 'L') : (dy >= 0 ? 'D' : 'U');
  }
  dirCache.set(span, { key, dir });
  return dir;
}

/** The spans of a layer as boxes for geo-selection, in screen coordinates. */
function snapshot(layer) {
  const spans = layerSpans(layer);
  const basis = layerBasis(layer);
  const boxes = [];
  spans.forEach((span, ord) => {
    if (span.dataset.ws) return;
    const node = textNodeOf(span);
    if (!node || !node.data.trim()) return;
    const r = span.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    boxes.push({ id: ord, l: r.left, t: r.top, r: r.right, b: r.bottom, dir: spanDir(span, basis), n: node.data.length });
  });
  return { layer, spans, boxes, lines: buildLines(boxes), scrollKey: scrollKey() };
}

function scrollKey() {
  let key = `${window.scrollX},${window.scrollY}`;
  for (const id of ['canvas-container', 'continuous-container', 'pdf-container']) {
    const el = document.getElementById(id);
    if (el) key += `|${el.scrollLeft},${el.scrollTop}`;
  }
  return key;
}

/** Character edges of a box along its reading direction, measured from the glyphs. */
function edgesFor(snap, box) {
  const span = snap.spans[box.id];
  const node = span && textNodeOf(span);
  if (!node) return uniformEdges(box);
  const cached = edgeCache.get(span);
  if (cached && cached.key === snap.scrollKey && cached.n === node.data.length) return cached.edges;
  const n = node.data.length;
  const edges = new Array(n + 1);
  const f = rectToFrame(box.dir, box);
  let last = f.u0;
  for (let i = 0; i < n; i++) {
    const r = rangeRect(node, i, i + 1);
    if (r.width > 0 || r.height > 0) {
      const g = rectToFrame(box.dir, { l: r.left, t: r.top, r: r.right, b: r.bottom });
      edges[i] = Math.max(last, g.u0);
      last = Math.max(last, g.u1);
    } else {
      edges[i] = last;
    }
  }
  edges[n] = Math.max(last, f.u1 - 0);
  // Keep the edges ascending whatever the glyph order did.
  for (let i = 1; i <= n; i++) if (edges[i] < edges[i - 1]) edges[i] = edges[i - 1];
  edgeCache.set(span, { key: snap.scrollKey, n, edges });
  return edges;
}

function layerAt(x, y) {
  let found = null;
  for (const layer of document.querySelectorAll('.textLayer')) {
    const r = layer.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      // The topmost page wins when two overlap (they do not in practice).
      found = layer;
    }
  }
  return found;
}

function inPageArea(target) {
  return !!(target instanceof Element && target.closest('#canvas-container, #continuous-container, .textLayer'));
}

// ── The highlight ──

function overlayOf(layer, create) {
  let overlay = layer.querySelector(`:scope > .${OVERLAY_CLASS}`);
  if (!overlay && create) {
    overlay = document.createElement('div');
    overlay.className = OVERLAY_CLASS;
    overlay.setAttribute('aria-hidden', 'true');
    for (const corner of ['o', 'x', 'y']) {
      const probe = document.createElement('i');
      probe.dataset.probe = corner;
      overlay.appendChild(probe);
    }
    const end = layer.querySelector(':scope > .endOfContent');
    layer.insertBefore(overlay, end || null);
  }
  return overlay;
}

/**
 * Screen-to-layer mapping, read off three probe elements at known layer
 * positions. This covers the layer's own rotation and whatever scale or
 * transform its ancestors apply, without knowing any of them.
 */
function screenToLayer(overlay) {
  const at = (k) => {
    const r = overlay.querySelector(`i[data-probe="${k}"]`).getBoundingClientRect();
    return [r.left, r.top];
  };
  const [ox, oy] = at('o');
  const [xx, xy] = at('x');
  const [yx, yy] = at('y');
  const a = (xx - ox) / 100, b = (xy - oy) / 100, c = (yx - ox) / 100, d = (yy - oy) / 100;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  return (x, y) => {
    const px = x - ox, py = y - oy;
    return [(d * px - c * py) / det, (-b * px + a * py) / det];
  };
}

/**
 * Screen rectangles of one selected line: one per run, with runs that touch
 * or nearly touch joined, so a sentence is one bar and separate labels on a
 * line stay separate.
 */
function fragmentRects(snap, line, parts) {
  const out = [];
  let cur = null;
  let curU1 = 0;
  for (const part of parts) {
    const span = snap.spans[part.id];
    const node = span && textNodeOf(span);
    if (!node) continue;
    const whole = part.start === 0 && part.end >= node.data.length;
    const rect = whole ? span.getBoundingClientRect() : rangeRect(node, part.start, Math.min(part.end, node.data.length));
    if (rect.width <= 0 && rect.height <= 0) continue;
    const r = { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom };
    const f = rectToFrame(line.dir, r);
    if (cur && f.u0 - curU1 <= 0.6 * line.h) {
      cur.l = Math.min(cur.l, r.l); cur.t = Math.min(cur.t, r.t);
      cur.r = Math.max(cur.r, r.r); cur.b = Math.max(cur.b, r.b);
      curU1 = Math.max(curU1, f.u1);
    } else {
      cur = r;
      curU1 = f.u1;
      out.push(cur);
    }
  }
  return out;
}

function paint(layer, rects, marquee = null) {
  const overlay = overlayOf(layer, true);
  overlay.querySelectorAll(':scope > div').forEach(el => el.remove());
  const map = screenToLayer(overlay);
  if (!map) return;
  const add = (rect, cls) => {
    const pts = [map(rect.l, rect.t), map(rect.r, rect.t), map(rect.l, rect.b), map(rect.r, rect.b)];
    const xs = pts.map(p => p[0]);
    const ys = pts.map(p => p[1]);
    const el = document.createElement('div');
    el.className = cls;
    el.style.left = `${Math.min(...xs)}px`;
    el.style.top = `${Math.min(...ys)}px`;
    el.style.width = `${Math.max(...xs) - Math.min(...xs)}px`;
    el.style.height = `${Math.max(...ys) - Math.min(...ys)}px`;
    overlay.appendChild(el);
  };
  for (const rect of rects) add(rect, 'ocu-text-selection-run');
  if (marquee) add(marquee, 'ocu-text-selection-box');
}

function clearPaint() {
  document.querySelectorAll(`.${OVERLAY_CLASS} > div`).forEach(el => el.remove());
}

// ── The selection ──

function publish() {
  state.textSelection.hasSelection = !!selection;
  state.textSelection.selectedText = selection ? selection.text : '';
  state.textSelection.pageNum = selection ? selection.pageNum : null;
}

function pageNumOf(layer) {
  return parseInt(layer.dataset.page, 10) || (getActiveDocument()?.currentPage || 1);
}

function setSelection(snap, fragments, kind, marquee = null) {
  const rects = [];
  for (const frag of fragments) rects.push(...fragmentRects(snap, frag.line, frag.parts));
  if (!fragments.length) {
    selection = null;
    clearPaint();
    if (marquee) paint(snap.layer, [], marquee);
    publish();
    return;
  }
  const text = assembleText(fragments, id => textNodeOf(snap.spans[id])?.data || '');
  // Kept by span ordinal and text so the selection can be found again after
  // the layer is rebuilt (zoom, re-render).
  const stored = fragments.map(frag => ({
    row: frag.line.row, dir: frag.line.dir,
    parts: frag.parts.map(p => ({ ...p, text: textNodeOf(snap.spans[p.id])?.data || '' })),
  }));
  selection = { layer: snap.layer, pageNum: pageNumOf(snap.layer), fragments, stored, text, kind, rects };
  clearPaint();
  paint(snap.layer, rects, marquee);
  publish();
}

/** Remove the selection and its highlight. */
export function clearGeoSelection() {
  restoreSince = 0;
  selection = null;
  drag = null;
  lastAnchor = null;
  clearPaint();
  publish();
}

/** The Select Text tool's selection, for text-selection.js; null when there is none. */
export function getGeoSelection() {
  if (!selection) return null;
  // While the layer is being rebuilt the text is still selected (it can be
  // copied); the rectangles come back with the layer.
  return selection;
}

/** Screen rectangles of the selection, one per line. */
export function geoSelectionRects() {
  const sel = getGeoSelection();
  if (!sel || !sel.layer.isConnected) return [];
  const snap = snapshot(sel.layer);
  return sel.fragments
    .flatMap(frag => fragmentRects(snap, frag.line, frag.parts))
    .map(r => new DOMRect(r.l, r.t, r.r - r.l, r.b - r.t));
}

/** The first selected span, for reading the text direction. */
export function geoSelectionAnchorSpan() {
  const sel = getGeoSelection();
  if (!sel || !sel.layer.isConnected) return null;
  const id = sel.fragments[0]?.parts[0]?.id;
  return id === undefined ? null : layerSpans(sel.layer)[id] || null;
}

/** How long a selection waits for a rebuilt text layer to get its runs back. */
const RESTORE_WAIT_MS = 10000;
let restoreSince = 0;

/**
 * After the text layer was rebuilt (zoom, re-render): find the same runs
 * again and repaint. A rebuilt layer fills in over several frames, so runs
 * that are not there yet are waited for; the selection is let go only when a
 * run holds different text or the wait runs out.
 */
function restore() {
  if (!selection || drag) return;
  const now = performance.now();
  if (!restoreSince) restoreSince = now;
  const giveUp = () => { restoreSince = 0; clearGeoSelection(); };
  const page = String(selection.pageNum);
  const layer = selection.layer.isConnected ? selection.layer
    : [...document.querySelectorAll('.textLayer')].find(l => l.dataset.page === page);
  const waited = now - restoreSince > RESTORE_WAIT_MS;
  if (!layer) {
    // Another page is shown now: the selection went with its page.
    const doc = getActiveDocument();
    const otherPage = doc && doc.viewMode !== 'continuous' && doc.currentPage !== selection.pageNum;
    if (waited || otherPage || !doc) giveUp();
    else scheduleRestoreCheck();
    return;
  }
  // Cheap check first: are the runs there, with the same text?
  const spans = layerSpans(layer);
  for (const frag of selection.stored) {
    for (const p of frag.parts) {
      const node = spans[p.id] && textNodeOf(spans[p.id]);
      if (!spans[p.id]) { if (waited) giveUp(); return; }
      if (!node || node.data !== p.text) { giveUp(); return; }
    }
  }
  const snap = snapshot(layer);
  const lineOf = new Map();
  for (const line of snap.lines) for (const item of line.items) lineOf.set(item.id, line);
  const fragments = [];
  for (const frag of selection.stored) {
    const line = lineOf.get(frag.parts[0]?.id);
    // A run with no box yet (not laid out): try again on the next change.
    if (!line || frag.parts.some(p => !lineOf.has(p.id))) { if (waited) giveUp(); return; }
    fragments.push({ line, parts: frag.parts.map(p => ({ id: p.id, start: p.start, end: p.end })) });
  }
  restoreSince = 0;
  setSelection(snap, fragments, selection.kind);
}

let restoreTimer = 0;
/** Look again once the wait is over, in case nothing else changes the page. */
function scheduleRestoreCheck() {
  if (restoreTimer) return;
  restoreTimer = setTimeout(() => {
    restoreTimer = 0;
    if (active && selection && !selection.layer.isConnected) restore();
  }, RESTORE_WAIT_MS + 100);
}

function queueRestore() {
  if (redrawQueued) return;
  redrawQueued = true;
  requestAnimationFrame(() => {
    redrawQueued = false;
    if (!active) return;
    const overlayGone = selection && !selection.layer.querySelector(`:scope > .${OVERLAY_CLASS}`);
    if (selection && (!selection.layer.isConnected || overlayGone)) restore();
  });
}

// ── Pointer handling ──

function freshSnap() {
  if (!drag) return null;
  if (drag.snap.scrollKey !== scrollKey() || !drag.snap.layer.isConnected) {
    if (!drag.snap.layer.isConnected) return null;
    const snap = snapshot(drag.snap.layer);
    // The anchor is a position in the old snapshot; find it in the new one.
    if (drag.anchor) {
      const line = snap.lines.find(l => l.items.some(b => b.id === drag.anchor.box.id));
      const box = line?.items.find(b => b.id === drag.anchor.box.id);
      drag.anchor = line && box ? { line, box, offset: drag.anchor.offset } : null;
      drag.block = drag.anchor ? blockOf(snap.lines, drag.anchor.line) : null;
    }
    // The start corner of a box moves with the page.
    drag.snap = snap;
  }
  return drag.snap;
}

function updateDrag(x, y) {
  const snap = freshSnap();
  if (!snap) return;
  if (drag.mode === 'flow' && drag.anchor) {
    const focus = focusIn(drag.block, drag.anchor, x, y, box => edgesFor(snap, box));
    setSelection(snap, flowFragments(drag.block, drag.anchor, focus), 'flow');
    return;
  }
  // Box: the start corner is kept in layer coordinates so it stays on the
  // sheet when the view scrolls under the pointer.
  const overlay = overlayOf(snap.layer, true);
  const map = screenToLayer(overlay);
  let sx = drag.x, sy = drag.y;
  if (map && drag.startLocal) {
    const o = overlay.querySelector('i[data-probe="o"]').getBoundingClientRect();
    const px = overlay.querySelector('i[data-probe="x"]').getBoundingClientRect();
    const py = overlay.querySelector('i[data-probe="y"]').getBoundingClientRect();
    sx = o.left + ((px.left - o.left) * drag.startLocal[0] + (py.left - o.left) * drag.startLocal[1]) / 100;
    sy = o.top + ((px.top - o.top) * drag.startLocal[0] + (py.top - o.top) * drag.startLocal[1]) / 100;
  }
  const rect = { l: Math.min(sx, x), t: Math.min(sy, y), r: Math.max(sx, x), b: Math.max(sy, y) };
  setSelection(snap, boxFragments(snap.boxes, rect, box => edgesFor(snap, box)), 'box', rect);
}

function onPointerDown(e) {
  if (!active || state.currentTool !== TOOL || e.button !== 0) return;
  if (!inPageArea(e.target) || e.target.closest?.('.context-menu, .inline-text-editor')) return;
  const layer = layerAt(e.clientX, e.clientY);
  if (!layer) return;
  e.preventDefault();
  e.stopPropagation();
  window.getSelection()?.removeAllRanges();
  // preventDefault also keeps the focus where it was. A press on the page
  // must take it out of a text field, or Ctrl+C and Ctrl+A would go there.
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== document.body && typingTarget(focused)) focused.blur();

  const clicks = pressCount(e);
  const snap = snapshot(layer);
  const hit = e.altKey ? null : locate(snap.lines, e.clientX, e.clientY, 2);
  const edges = box => edgesFor(snap, box);

  if (e.shiftKey && !e.altKey && lastAnchor && lastAnchor.layer === layer) {
    // Extend from the kept anchor to the position nearest the click, on or
    // beside the text.
    const line = snap.lines.find(l => l.items.some(b => b.id === lastAnchor.boxId));
    const box = line?.items.find(b => b.id === lastAnchor.boxId);
    if (line && box) {
      const anchor = { line, box, offset: lastAnchor.offset };
      const block = blockOf(snap.lines, line);
      const focus = focusIn(block, anchor, e.clientX, e.clientY, edges);
      setSelection(snap, flowFragments(block, anchor, focus), 'flow');
      return;
    }
  }

  if (hit) {
    const p = toFrame(hit.line.dir, e.clientX, e.clientY);
    const offset = offsetAt(edges(hit.box), p.u);
    const anchor = { line: hit.line, box: hit.box, offset };
    const block = blockOf(snap.lines, hit.line);
    if (clicks === 2) {
      const text = textNodeOf(snap.spans[hit.box.id])?.data || '';
      const [start, end] = wordAt(text, Math.min(offset, Math.max(0, text.length - 1)));
      setSelection(snap, [{ line: hit.line, parts: [{ id: hit.box.id, start, end }] }], 'flow');
      lastAnchor = { layer, boxId: hit.box.id, offset: start };
      return;
    }
    if (clicks >= 3) {
      setSelection(snap, [{ line: hit.line, parts: hit.line.items.map(b => ({ id: b.id, start: 0, end: b.n })) }], 'flow');
      lastAnchor = { layer, boxId: hit.line.items[0].id, offset: 0 };
      return;
    }
    drag = { mode: 'flow', snap, anchor, block, x: e.clientX, y: e.clientY, moved: false };
    lastAnchor = { layer, boxId: hit.box.id, offset };
  } else {
    const overlay = overlayOf(layer, true);
    const map = screenToLayer(overlay);
    drag = {
      mode: 'box', snap, x: e.clientX, y: e.clientY, moved: false,
      startLocal: map ? map(e.clientX, e.clientY) : null,
    };
    lastAnchor = null;
  }
  // A plain click (no drag) clears; the new selection appears on the first move.
  selection = null;
  clearPaint();
  publish();
}

function onPointerMove(e) {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_THRESHOLD) return;
  drag.moved = true;
  e.preventDefault();
  drag.lastX = e.clientX;
  drag.lastY = e.clientY;
  updateDrag(e.clientX, e.clientY);
}

function onPointerUp(e) {
  if (!drag) return;
  const was = drag;
  if (was.moved) {
    updateDrag(e.clientX, e.clientY);
    e.preventDefault();
    e.stopPropagation();
  }
  drag = null;
  // Drop the marquee outline; the selected runs stay.
  if (selection) {
    clearPaint();
    paint(selection.layer, selection.rects);
  } else {
    clearPaint();
  }
}

function onScroll() {
  if (drag?.moved && drag.lastX !== undefined) updateDrag(drag.lastX, drag.lastY);
}

function onClick(e) {
  // The click that ends a drag must not reach the page (it would deselect).
  if (!active || state.currentTool !== TOOL) return;
  if (inPageArea(e.target) && layerAt(e.clientX, e.clientY) && e.button === 0) {
    e.stopPropagation();
  }
}

function selectAllOnPage() {
  const doc = getActiveDocument();
  const page = String(doc?.currentPage || 1);
  const layers = [...document.querySelectorAll('.textLayer')];
  const layer = layers.find(l => l.dataset.page === page) || layers[0];
  if (!layer) return false;
  if (!isTextLayerBuilt(layer)) {
    // Its text is still coming (text-layer.js): select once it is in.
    ensureTextLayer(layer).then((built) => {
      if (built && active && state.currentTool === TOOL) selectAllOnPage();
    });
    return true;
  }
  const snap = snapshot(layer);
  const fragments = snap.lines.map(line => ({ line, parts: line.items.map(b => ({ id: b.id, start: 0, end: b.n })) }));
  setSelection(snap, fragments, 'box');
  return true;
}

function typingTarget(target) {
  return target instanceof Element
    && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

function onKeyDown(e) {
  if (!active || state.currentTool !== TOOL || typingTarget(e.target)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape' && (selection || drag)) {
    clearGeoSelection();
    e.preventDefault();
    e.stopPropagation();
  } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
    if (selectAllOnPage()) { e.preventDefault(); e.stopPropagation(); }
  } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && selection) {
    copyGeoSelection();
    e.preventDefault();
    e.stopPropagation();
  }
}

function onCopy(e) {
  if (!active || !selection || typingTarget(e.target)) return;
  // Text selected in a panel is the browser's own to copy.
  const native = window.getSelection();
  if (native && !native.isCollapsed) return;
  e.clipboardData?.setData('text/plain', selection.text);
  e.preventDefault();
}

/** Copy the selection to the clipboard. */
export async function copyGeoSelection() {
  if (!selection) return false;
  const text = selection.text;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

function onContextMenu(e) {
  if (!active || state.currentTool !== TOOL || !selection) return;
  if (!inPageArea(e.target)) return;
  const inside = selection.rects.some(r => e.clientX >= r.l - 2 && e.clientX <= r.r + 2 && e.clientY >= r.t - 2 && e.clientY <= r.b + 2);
  if (!inside) return;
  e.preventDefault();
  e.stopPropagation();
  import('../ui/chrome/context-menus.js').then(m => m.showTextSelectionContextMenu(e));
}

// ── Activation ──

/** Start listening: called when the Select Text tool becomes the current tool. */
export function activateSelectTextTool() {
  if (active) return;
  active = true;
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('pointercancel', onPointerUp, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('copy', onCopy, true);
  document.addEventListener('contextmenu', onContextMenu, true);
  document.addEventListener('scroll', onScroll, true);
  observer = new MutationObserver(queueRestore);
  for (const id of ['canvas-container', 'continuous-container']) {
    const el = document.getElementById(id);
    if (el) observer.observe(el, { childList: true, subtree: true });
  }
  window.getSelection()?.removeAllRanges();
}

/** Stop listening and drop the selection: called when another tool takes over. */
export function deactivateSelectTextTool() {
  if (!active) return;
  active = false;
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('pointermove', onPointerMove, true);
  document.removeEventListener('pointerup', onPointerUp, true);
  document.removeEventListener('pointercancel', onPointerUp, true);
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('keydown', onKeyDown, true);
  document.removeEventListener('copy', onCopy, true);
  document.removeEventListener('contextmenu', onContextMenu, true);
  document.removeEventListener('scroll', onScroll, true);
  observer?.disconnect();
  observer = null;
  clearGeoSelection();
  document.querySelectorAll(`.${OVERLAY_CLASS}`).forEach(el => el.remove());
}
