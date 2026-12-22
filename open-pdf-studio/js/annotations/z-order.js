import { batch } from 'solid-js';
import { getActiveDocument } from '../core/state.js';
import { rawOf } from '../core/undo-stacks.js';
import {
  recordAnnotationOrder,
  recordBulkModify,
  beginUndoTransaction,
  endUndoTransaction,
} from '../core/undo-manager.js';
import { cloneAnnotation } from './factory.js';
import { redrawAnnotations, redrawContinuous } from './rendering.js';
import { showProperties, showMultiSelectionProperties } from '../ui/panels/properties-panel.js';
import { isPointPolygon, rotatePointPolygon, flipPointPolygon } from './polygon-transform.js';
import { isTextAnchored } from './corrections/model.js';
import { isAnnotationPickableInView, metWeergaveDoorloop } from './view-filters.js';
import { pageSlots } from './page-buckets.js';

// A context menu can outlive the selection or the sheet that opened it.
// Match by identity and read paint order from the active sheet only.
function targetsForPage(doc, input, slots) {
  const requested = new Set((Array.isArray(input) ? input : [input]).map(rawOf));
  const list = rawOf(doc.annotations);
  const targets = [];
  metWeergaveDoorloop(() => {
    for (const slot of slots) {
      const a = list[slot];
      if (requested.has(a) && !a.locked && !a.readOnly && isAnnotationPickableInView(a)) targets.push(doc.annotations[slot]);
    }
  });
  return targets;
}

function reorder(input, direction, all) {
  const doc = getActiveDocument();
  if (!doc || doc.readOnly || (doc.pdfaCompliance && !doc.pdfADismissed)) return;
  const slots = pageSlots(doc.annotations, doc.currentPage);
  const targets = targetsForPage(doc, input, slots);
  if (!targets.length) return;
  const list = rawOf(doc.annotations);
  const selected = new Set(targets.map(rawOf));
  // A step crosses one neighbour in this sheet's paint order, even
  // when the document stores marks from different sheets interleaved.
  const page = slots.map(i => list[i]);
  if (all) {
    const picked = page.filter(a => selected.has(a));
    const rest = page.filter(a => !selected.has(a));
    const sorted = direction > 0 ? rest.concat(picked) : picked.concat(rest);
    for (let i = 0; i < page.length; i++) page[i] = sorted[i];
  } else {
    for (let i = direction > 0 ? page.length - 2 : 1; i >= 0 && i < page.length; i -= direction) {
      const j = i + direction;
      if (selected.has(page[i]) && !selected.has(page[j])) [page[i], page[j]] = [page[j], page[i]];
    }
  }
  const moved = new Set(page.filter((a, i) => a !== list[slots[i]] && selected.has(a)));
  if (!moved.size) return;
  const changed = targets.filter(a => moved.has(rawOf(a)));
  const originals = changed.map(a => cloneAnnotation(rawOf(a)));
  const oldOrder = list.map(a => a.id);
  const modifiedAt = new Date().toISOString();
  batch(() => {
    beginUndoTransaction();
    try {
      for (let i = 0; i < page.length; i++) {
        if (page[i] !== list[slots[i]]) doc.annotations[slots[i]] = page[i];
      }
      for (const ann of changed) ann.modifiedAt = modifiedAt;
      recordAnnotationOrder(oldOrder, rawOf(doc.annotations).map(a => a.id));
      recordBulkModify(changed, originals);
    } finally {
      endUndoTransaction();
    }
  });
  if (doc.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
}

export function bringToFront(input) { reorder(input, 1, true); }
export function sendToBack(input) { reorder(input, -1, true); }
export function bringForward(input) { reorder(input, 1, false); }
export function sendBackward(input) { reorder(input, -1, false); }

function pointBounds(points) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// The path renderers consume coordinates directly. A rotation or flip
// flag alone has no effect on their appearance, picking or PDF output.
const paths = {
  polyline: 'points', cloudPolyline: 'points', splineArrow: 'points', draw: 'path', spline: 'controlPoints',
};

function transformGeometry(ann, degrees, flip) {
  const radians = degrees * Math.PI / 180;
  if (ann.type === 'arc') {
    const { startAngle, endAngle } = ann;
    if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return false;
    // Reflection reverses winding. Swap the ends to keep the same sweep.
    const axis = flip === 'x' ? Math.PI : 0;
    ann.startAngle = flip ? axis - endAngle : startAngle + radians;
    ann.endAngle = flip ? axis - startAngle : endAngle + radians;
  } else if (isPointPolygon(ann)) {
    if (flip) flipPointPolygon(ann, flip);
    else rotatePointPolygon(ann, degrees);
  } else if (ann.type === 'line' || ann.type === 'arrow' || Object.hasOwn(paths, ann.type)) {
    const field = paths[ann.type];
    const pts = field ? ann[field] : [{ x: ann.startX, y: ann.startY }, { x: ann.endX, y: ann.endY }];
    if (!pts?.length || pts.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return false;
    const b = pointBounds(pts);
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const quarter = degrees % 90 === 0;
    const cos = quarter ? Math.round(Math.cos(radians)) : Math.cos(radians);
    const sin = quarter ? Math.round(Math.sin(radians)) : Math.sin(radians);
    const mapped = pts.map(p => {
      if (flip === 'x') return { ...p, x: 2 * cx - p.x };
      if (flip === 'y') return { ...p, y: 2 * cy - p.y };
      const dx = p.x - cx, dy = p.y - cy;
      return { ...p, x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
    });
    if (field) {
      ann[field] = mapped;
      if (ann.x !== undefined || ann.type === 'polyline') Object.assign(ann, pointBounds(mapped));
    } else {
      ann.startX = mapped[0].x;
      ann.startY = mapped[0].y;
      ann.endX = mapped[1].x;
      ann.endY = mapped[1].y;
    }
  } else if (flip === 'x') ann.flipX = !ann.flipX;
  else if (flip === 'y') ann.flipY = !ann.flipY;
  else ann.rotation = ((ann.rotation || 0) + degrees) % 360;
  return true;
}

// One selection, one undo command and one repaint, regardless of its size.
function transform(input, degrees, flip) {
  const doc = getActiveDocument();
  if (!doc || doc.readOnly || (doc.pdfaCompliance && !doc.pdfADismissed) || !Number.isFinite(degrees)) return;
  const targets = targetsForPage(doc, input, pageSlots(doc.annotations, doc.currentPage));
  const changed = [], originals = [];
  const modifiedAt = new Date().toISOString();
  batch(() => {
    for (const ann of targets) {
      if (isTextAnchored(ann)) continue;
      const before = cloneAnnotation(rawOf(ann));
      if (!transformGeometry(ann, degrees, flip)) continue;
      ann.modifiedAt = modifiedAt;
      changed.push(ann);
      originals.push(before);
    }
    if (changed.length) recordBulkModify(changed, originals);
  });
  if (!changed.length) return;
  if (doc.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
  const selection = doc.selectedAnnotations;
  if (selection.length === 1) showProperties(selection[0], { redraw: false });
  else if (selection.length > 1) showMultiSelectionProperties();
}

export function rotateAnnotation(input, degrees) { transform(input, degrees); }
export function flipHorizontal(input) { transform(input, 0, 'x'); }
export function flipVertical(input) { transform(input, 0, 'y'); }
