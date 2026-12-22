// A second pick can follow a page change, a lock, undo or deletion.
// Check the actual object, not just the id (tabs can share imported ids).
import { $RAW } from 'solid-js/store';
import { getActiveDocument } from '../core/state.js';
import { isAnnotationPickableInView } from '../annotations/view-filters.js';

export function sketchTarget(ann, ctx, { reference = false } = {}) {
  const doc = getActiveDocument();
  if (!doc || !ann || (ann.locked && !reference)) return false;
  if (ann.page !== (ctx.pageNum ?? doc.currentPage) || !isAnnotationPickableInView(ann)) return false;
  const list = doc.annotations;
  return (list[$RAW] || list).includes(ann[$RAW] || ann);
}
