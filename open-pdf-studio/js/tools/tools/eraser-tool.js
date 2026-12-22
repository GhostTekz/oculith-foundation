import { getActiveDocument } from '../../core/state.js';
import { execute } from '../../core/undo-manager.js';
import { rawOf } from '../../core/undo-stacks.js';
import { isAnnotationPickableInView } from '../../annotations/view-filters.js';
import { schermPxNaarPt } from '../../annotations/minimummaat.js';
import { cloneAnnotation } from '../../annotations/factory.js';
import { eraserHitsPath } from './eraser-hit.js';

// Ink eraser (issue #329) — drag over freehand ink strokes to remove them.
//
// - Whole-stroke erase only: any ink ('draw') annotation whose path is swept
//   within the eraser radius is removed entirely (partial erase = future work).
// - ONLY 'draw' annotations are affected — never the PDF page content and
//   never any other annotation type.
// - One drag = one undo step: hits are removed live (immediate feedback) and
//   committed as a single bulkDelete on pointer-up, so Ctrl+Z restores the
//   whole stroke at once.
// - Pointer events (dispatcher-wide) make pen/stylus work out of the box.

// Eraser radius in SCREEN pixels; converted to app coordinates per stroke so
// the felt size is zoom-independent. Matches the cursor circle in ui/cursor.js.
export const ERASER_RADIUS_PX = 8;

// Module-local stroke state (never on `state` — the generic _finishDrawing
// path in the dispatcher must not see this as a drawing gesture).
let _stroke = null;

function _eraseHitsAt(ctx, x0, y0, x1, y1) {
  const doc = getActiveDocument();
  if (!doc || !_stroke || doc !== _stroke.doc.deref()) return;
  const baseTol = schermPxNaarPt(ERASER_RADIUS_PX, ctx.scale);
  const pageNum = _stroke.pageNum;

  // Read the live geometry without creating reactive proxies for every
  // point of every stroke. Re-read on each move so edits cannot go stale.
  const list = rawOf(doc.annotations);
  const hits = new Set();
  for (let i = 0; i < list.length; i++) {
    const ann = list[i];
    if (ann.type !== 'draw') continue; // ink only — never other types
    if (ann.page !== pageNum) continue;
    if (ann.locked) continue;
    // Half the stroke width counts too, so touching the visible line erases.
    // NOTE: like findAnnotationAt's 'draw' case, the raw path is tested
    // (rotation-parity with the existing selection hit-test).
    const tol = baseTol + (ann.lineWidth || 2) / 2;
    if (!eraserHitsPath(x0, y0, x1, y1, ann.path, tol) || !isAnnotationPickableInView(ann)) continue;
    if (!_stroke.origIndex) {
      // Only a gesture that removes ink needs the original paint order.
      _stroke.origIndex = new WeakMap();
      for (let j = 0; j < list.length; j++) {
        if (list[j].type === 'draw') _stroke.origIndex.set(list[j], j);
      }
    }
    const index = _stroke.origIndex.get(ann) ?? i;
    if (_stroke.touch) _stroke.touch.ink.push({ annotation: ann, index });
    _stroke.items.push({
      annotation: cloneAnnotation(ann),
      // Index in the pre-stroke array: undo re-inserts ascending by index,
      // which reconstructs the original order only with ORIGINAL indices
      // (post-removal indices would scramble multi-hit strokes).
      index,
    });
    hits.add(ann);
  }
  if (hits.size === 0) return;
  // REASSIGN (not splice) like the keyboard delete flow — panels observe the
  // array reference.
  doc.annotations = list.filter(a => !hits.has(a));
  if (doc.selectedAnnotations?.some(a => hits.has(rawOf(a)))) {
    doc.selectedAnnotations = doc.selectedAnnotations.filter(a => !hits.has(rawOf(a)));
  }
  if (hits.has(rawOf(doc.selectedAnnotation))) doc.selectedAnnotation = doc.selectedAnnotations?.[0] || null;
  ctx.redraw();
}

function _commitStroke(ctx) {
  if (!_stroke) return;
  const doc = _stroke.doc.deref();
  const items = _stroke.items;
  _stroke = null;
  if (!doc || items.length === 0) return;
  // Same command shape as recordBulkDelete — but with pre-stroke indices,
  // recorded AFTER the live removal (execute() only records; it re-applies
  // on redo, which is a no-op-safe id-based splice).
  execute({ type: 'bulkDelete', items }, doc);
  // Refresh the doc-info panel (annotation totals) the same way the keyboard
  // delete flow does after removing annotations.
  if (doc === getActiveDocument()) ctx?.hideProperties?.();
}

// A touch sweep is provisional until lift. A second finger may turn it
// into navigation. Restore only the ink this finger removed, leaving
// markups read from other pages and both undo stacks untouched.
function _cancelTouchStroke(ctx) {
  const { touch, doc: owner } = _stroke;
  _stroke = null;
  const doc = owner.deref();
  if (!doc || !touch.ink.length) return;
  const restored = rawOf(doc.annotations).slice();
  const ids = new Set(restored.map(a => a.id));
  for (const { annotation, index } of touch.ink.sort((a, b) => a.index - b.index)) {
    if (!ids.has(annotation.id)) restored.splice(index, 0, annotation);
  }
  doc.annotations = restored;
  if (touch.selection.length) {
    const live = new Set(restored);
    doc.selectedAnnotations = touch.selection.filter(a => live.has(a));
    doc.selectedAnnotation = live.has(touch.primary) ? touch.primary : doc.selectedAnnotations[0] || null;
  }
  if (doc === getActiveDocument()) ctx.redraw();
}

export const eraserTool = {
  name: 'eraser',
  cursor: 'crosshair', // actual circle cursor comes from ui/cursor.js

  onPointerDown(ctx, e) {
    if (e.button !== 0) return;
    if (ctx.isPdfAReadOnly && ctx.isPdfAReadOnly()) return;
    const doc = getActiveDocument();
    if (!doc) return;

    _commitStroke(ctx);
    _stroke = {
      doc: new WeakRef(doc),
      pageNum: ctx.pageNum,
      lastX: ctx.x,
      lastY: ctx.y,
      items: [],
      origIndex: null,
      touch: e.pointerType === 'touch' ? {
        ink: [], selection: rawOf(doc.selectedAnnotations) || [], primary: rawOf(doc.selectedAnnotation),
      } : null,
    };
    // A click without movement erases at the down-point too.
    _eraseHitsAt(ctx, ctx.x, ctx.y, ctx.x, ctx.y);
  },

  onPointerMove(ctx, e) {
    if (!_stroke) return;
    if (e.buttons === 0 || getActiveDocument() !== _stroke.doc.deref()) { _commitStroke(ctx); return; }
    // Continuous mode: crossing onto another page restarts the sweep segment
    // there instead of sweeping "through" the gap between pages.
    if (ctx.pageNum !== _stroke.pageNum) {
      _stroke.pageNum = ctx.pageNum;
      _stroke.lastX = ctx.x;
      _stroke.lastY = ctx.y;
    }
    _eraseHitsAt(ctx, _stroke.lastX, _stroke.lastY, ctx.x, ctx.y);
    if (_stroke) {
      _stroke.lastX = ctx.x;
      _stroke.lastY = ctx.y;
    }
  },

  onPointerUp(ctx, e) {
    if (!_stroke) return false;
    // A quick lift can travel past the last pointermove. Never bridge a
    // page gap, a cancelled gesture or the switch to another document.
    if (e.button === 0 && ctx.canvas !== null && ctx.pageNum === _stroke.pageNum
        && (ctx.x !== _stroke.lastX || ctx.y !== _stroke.lastY)) {
      _eraseHitsAt(ctx, _stroke.lastX, _stroke.lastY, ctx.x, ctx.y);
    }
    _commitStroke(ctx);
    return true;
  },

  // A cancelled mouse or pen keeps what it already erased as one undo step.
  onPointerCancel(ctx) {
    if (!_stroke) return false;
    if (_stroke.touch) _cancelTouchStroke(ctx);
    else _commitStroke(ctx);
    return true;
  },

  onDeactivate() {
    _commitStroke();
  },
};
