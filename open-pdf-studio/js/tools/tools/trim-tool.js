import { sketchTarget } from '../sketch-target.js';
import { getActiveDocument } from '../../core/state.js';
import { pathOf, trimPair } from '../../annotations/path-cross.js';
import { recordModify, beginUndoTransaction, endUndoTransaction } from '../../core/undo-manager.js';

const _trimState = { cuttingEdge: null };

export const trimTool = {
  name: 'trim',
  cursor: 'crosshair',

  onPointerDown(ctx, e) {
    if (e.button !== 0) return;
    const { x, y } = ctx;
    const clicked = ctx.findAnnotationAt(x, y);
    if (_trimState.cuttingEdge && !sketchTarget(_trimState.cuttingEdge, ctx)) _trimState.cuttingEdge = null;
    if (!sketchTarget(clicked, ctx) || !pathOf(clicked)) return;

    if (!_trimState.cuttingEdge) {
      _trimState.cuttingEdge = clicked;
      const doc = getActiveDocument();
      if (doc) { doc.selectedAnnotations = [clicked]; doc.selectedAnnotation = clicked; }
      ctx.redraw();
      return;
    }

    const target = clicked;
    const cutter = _trimState.cuttingEdge;
    if (target === cutter) { _trimState.cuttingEdge = null; return; }

    // Two-point lines still meet on the infinite corner. A longer path is
    // cut only where the segments actually cross.
    const cut = trimPair(target, cutter, { x, y });
    _trimState.cuttingEdge = null;
    if (!cut) return;

    beginUndoTransaction();
    recordModify(target.id, cut.oldTarget, target);
    recordModify(cutter.id, cut.oldCutter, cutter);
    endUndoTransaction();
    ctx.redraw();
    _trimState.cuttingEdge = null;
    import("../../tools/manager.js").then(m => m.maybeRevertToSelect && m.maybeRevertToSelect());
  },

  onDeactivate() { _trimState.cuttingEdge = null; },
};
