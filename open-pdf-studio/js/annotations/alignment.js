import { batch, createSignal } from 'solid-js';
import { getActiveDocument, getAnnotationBounds } from '../core/state.js';
import { recordBulkModify } from '../core/undo-manager.js';
import { cloneAnnotation } from './factory.js';
import { redrawAnnotations, redrawContinuous } from './rendering.js';
import { matchAnnotationSizes } from './size-matching.js';
import { isTextAnchored } from './corrections/model.js';
import { rawOf } from '../core/undo-stacks.js';
import { applyMove } from './transforms.js';
import { isMeasurement, isScaleSource, withMeasurementRefresh } from './measurement-refresh.js';
import { isAnnotationPickableInView, metWeergaveDoorloop } from './view-filters.js';
import { pageSlots } from './page-buckets.js';
import { markupArcBounds } from './markup-arc.js';

// Uitlijn-referentie (arr-align-to dropdown, issue #313):
//  - 'selection' (default): uitlijnen op de collectieve bounding box
//  - 'last': uitlijnen op de laatst geselecteerde annotatie
const [alignTarget, setAlignTarget] = createSignal('selection');
export { alignTarget, setAlignTarget };

function redraw() {
  if (getActiveDocument()?.viewMode === 'continuous') {
    redrawContinuous();
  } else {
    redrawAnnotations();
  }
}

// A partial arc aligns by its visible sweep. Two-point polylines have no
// closed contour, so use the same bounds as an ordinary line segment.
function boundsOf(ann) {
  if (ann.type === 'arc' && Number.isFinite(ann.startAngle) && Number.isFinite(ann.endAngle)) {
    return markupArcBounds(ann);
  }
  if (ann.type === 'polyline' && ann.points?.length === 2) {
    const [a, b] = ann.points;
    return getAnnotationBounds({ type: 'line', startX: a.x, startY: a.y, endX: b.x, endY: b.y });
  }
  return getAnnotationBounds(ann);
}

// A selection from the list can contain hidden marks or span pages. Keep
// the selection order, including a visible locked reference when requested.
function entries(lastReference = false) {
  const doc = getActiveDocument();
  if (!doc || doc.readOnly || (doc.pdfaCompliance && !doc.pdfADismissed)) return [];
  const list = rawOf(doc.annotations);
  const members = new Set(pageSlots(list, doc.currentPage).map(i => list[i]));
  const ref = lastReference ? doc.selectedAnnotations.at(-1) : null;
  const result = [];
  metWeergaveDoorloop(() => {
    for (const ann of doc.selectedAnnotations) {
      const raw = rawOf(ann);
      if (!members.delete(raw) || ann.page !== doc.currentPage || isTextAnchored(ann)
          || ((ann.locked || ann.readOnly) && ann !== ref) || !isAnnotationPickableInView(ann)) continue;
      const b = boundsOf(raw);
      if (b && [b.x, b.y, b.width, b.height].every(Number.isFinite)) result.push({ ann, b });
    }
  });
  // Never silently substitute another reference if the chosen one is hidden.
  return ref && result.at(-1)?.ann !== ref ? [] : result;
}

function move(items, axis, delta) {
  const changes = items.map(({ ann, b }, i) => ({ ann, amount: delta(b, i) }))
    .filter(({ ann, amount }) => !ann.locked && !ann.readOnly && Number.isFinite(amount) && amount !== 0);
  if (!changes.length) return;
  const targets = changes.map(c => c.ann);
  const apply = () => {
    const before = targets.map(a => cloneAnnotation(rawOf(a)));
    for (const { ann, amount } of changes) applyMove(ann, axis === 'x' ? amount : 0, axis === 'y' ? amount : 0);
    recordBulkModify(targets, before);
  };
  // Moving a scale or a measured item across scales needs one refresh
  // in the move's undo step. It already repaints. A distance with its own
  // scale moves rigidly without involving any of the page scales.
  const refresh = targets.some(a => isScaleSource(a) || (isMeasurement(a)
    && !a.extMeasure && !(a.type === 'measureDistance' && Number(a.measureScale) > 0)));
  if (refresh) batch(() => withMeasurementRefresh(getActiveDocument(), apply, () => true));
  else {
    batch(apply);
    redraw();
  }
}

// The leading edge, centre and trailing edge use fractions 0, 1/2 and 1.
function align(axis, fraction) {
  const last = alignTarget() === 'last';
  const items = entries(last);
  if (items.length < 2) return;
  const size = axis === 'x' ? 'width' : 'height';
  const anchor = b => b[axis] + fraction * b[size];
  let target = anchor(items.at(-1).b);
  if (!last) {
    let min = Infinity, max = -Infinity;
    for (const { b } of items) {
      min = Math.min(min, b[axis]);
      max = Math.max(max, b[axis] + b[size]);
    }
    target = min + fraction * (max - min);
  }
  move(items, axis, b => target - anchor(b));
}

export function alignLeft() { align('x', 0); }
export function alignCenter() { align('x', 0.5); }
export function alignRight() { align('x', 1); }
export function alignTop() { align('y', 0); }
export function alignMiddle() { align('y', 0.5); }
export function alignBottom() { align('y', 1); }

function distribute(axis, fraction) {
  const items = entries();
  if (items.length < 3) return;
  const size = axis === 'x' ? 'width' : 'height';
  const anchor = b => b[axis] + fraction * b[size];
  items.sort((a, b) => anchor(a.b) - anchor(b.b));
  const first = anchor(items[0].b);
  const step = (anchor(items.at(-1).b) - first) / (items.length - 1);
  move(items.slice(1, -1), axis, (b, i) => first + step * (i + 1) - anchor(b));
}

function distributeSpace(axis) {
  const items = entries();
  if (items.length < 3) return;
  const size = axis === 'x' ? 'width' : 'height';
  items.sort((a, b) => a.b[axis] - b.b[axis]);
  const first = items[0].b, last = items.at(-1).b;
  const span = last[axis] + last[size] - first[axis];
  const gap = (span - items.reduce((sum, { b }) => sum + b[size], 0)) / (items.length - 1);
  let position = first[axis] + first[size] + gap;
  move(items.slice(1, -1), axis, b => {
    const delta = position - b[axis];
    position += b[size] + gap;
    return delta;
  });
}

export function distributeSpaceH() { distributeSpace('x'); }
export function distributeSpaceV() { distributeSpace('y'); }
export function distributeLeft() { distribute('x', 0); }
export function distributeCenter() { distribute('x', 0.5); }
export function distributeRight() { distribute('x', 1); }
export function distributeTop() { distribute('y', 0); }
export function distributeMiddle() { distribute('y', 0.5); }
export function distributeBottom() { distribute('y', 1); }

function matchDimensions(opts) {
  const items = entries(true);
  if (items.length < 2) return;
  const reference = items.at(-1).ann;
  // Stretching calibrated geometry or a scale bar by its bounding box
  // would silently change quantities without a measurement edit.
  const targets = items.filter(({ ann }) => ann === reference
    || (!isMeasurement(ann) && !isScaleSource(ann) && !ann.type?.startsWith('measure')));
  if (targets.length < 2) return;
  const originals = new Map(targets.slice(0, -1).map(({ ann }) => [ann, cloneAnnotation(rawOf(ann))]));
  batch(() => {
    const changed = matchAnnotationSizes(targets, reference, opts);
    if (!changed.length) return;
    const now = new Date().toISOString();
    for (const ann of changed) ann.modifiedAt = now;
    recordBulkModify(changed, changed.map(a => originals.get(a)));
    redraw();
  });
}

export function sameSize() { matchDimensions({ width: true, height: true }); }
export function sameWidth() { matchDimensions({ width: true }); }
export function sameHeight() { matchDimensions({ height: true }); }
