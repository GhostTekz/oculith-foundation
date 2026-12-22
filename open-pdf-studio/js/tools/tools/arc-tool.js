/**
 * Arc tool — 3-point arc drawing
 * Click three points: start, mid-point on arc, end.
 * The arc is computed as the circular arc passing through all three points.
 */
import { drawingPage } from './drawing-page.js';
import { state, getActiveDocument } from '../../core/state.js';
import { applyToolTransform } from '../tool-context.js';
import { calculateArcFrom3Points } from '../../annotations/markup-arc.js';

const gesture = drawingPage();

const _arcState = { clicks: [], pending: false };

export const arcTool = {
  name: 'arc',
  cursor: 'crosshair',

  onPointerDown(ctx, e) {
    if (e.button === 2) {
      // Right-click cancels (shared routine, also used by Escape)
      _cancelArcDrawing(ctx);
      return;
    }

    if (_arcState.pending) arcTool.onPointerCancel(ctx);
    if (_arcState.clicks.length && !gesture.matches(ctx)) _cancelArcDrawing(ctx);
    if (!_arcState.clicks.length) gesture.start(ctx);
    const rawX = ctx.x, rawY = ctx.y;
    const snap = ctx.snap(rawX, rawY);
    const sx = snap.snapped ? snap.x : ctx.snapToGrid(rawX);
    const sy = snap.snapped ? snap.y : ctx.snapToGrid(rawY);
    _arcState.clicks.push({ x: sx, y: sy });
    state.isDrawing = true;

    // A palm rejection or pinch can cancel a contact even after the
    // third point lands. Keep the snapped location for the preview and
    // commit that point only when the pen or finger actually lifts.
    _arcState.pending = e.pointerType === 'pen' || e.pointerType === 'touch';
    if (!_arcState.pending && _arcState.clicks.length === 3) finishArc(ctx);
  },

  onPointerMove(ctx, e) {
    const { x, y, canvasCtx } = ctx;

    if (_arcState.clicks.length === 0) {
      const snap = ctx.snap(x, y);
      if (snap.snapped) {
        state.lastSnapResult = snap;
        ctx.redraw();
        ctx.drawSnapIndicator(snap);
      } else if (state.lastSnapResult) {
        state.lastSnapResult = null;
        ctx.redraw();
      }
      return;
    }

    if (!canvasCtx || !gesture.matches(ctx)) return;

    ctx.redraw();
    canvasCtx.save();
    applyToolTransform(canvasCtx);
    canvasCtx.setLineDash([4, 4]);
    canvasCtx.strokeStyle = '#FF0000';
    canvasCtx.lineWidth = 1;

    if (_arcState.clicks.length === 1) {
      canvasCtx.beginPath();
      canvasCtx.moveTo(_arcState.clicks[0].x, _arcState.clicks[0].y);
      canvasCtx.lineTo(x, y);
      canvasCtx.stroke();
    } else {
      const [start, middle, end] = _arcState.clicks;
      const arc = calculateArcFrom3Points(start, middle, end || { x, y });
      if (arc) {
        canvasCtx.beginPath();
        canvasCtx.arc(arc.centerX, arc.centerY, arc.radius, arc.startAngle, arc.endAngle);
        canvasCtx.stroke();
      }
    }
    canvasCtx.restore();

    const snap = ctx.snap(x, y);
    if (snap.snapped) {
      state.lastSnapResult = snap;
      ctx.drawSnapIndicator(snap);
    }
  },

  onPointerUp(ctx, e) {
    if (!_arcState.pending) return _arcState.clicks.length > 0;
    if (!gesture.matches(ctx) || ctx.canvas === null) return _cancelArcDrawing(ctx);
    _arcState.pending = false;
    if (_arcState.clicks.length === 3) finishArc(ctx);
    return true;
  },

  onPointerCancel(ctx) {
    if (!_arcState.pending) return false;
    _arcState.pending = false;
    _arcState.clicks.pop();
    state.isDrawing = _arcState.clicks.length > 0;
    return true;
  },

  // Escape (GitHub #273): zelfde annulering als rechtermuisklik. De
  // keyboard-handler schakelt daarna naar de selectietool.
  onEscape(ctx) {
    return _cancelArcDrawing(ctx);
  },

  onDeactivate(ctx) {
    _arcState.pending = false;
    _arcState.clicks = [];
    state.isDrawing = false;
  },
};

// Gedeelde annuleerroutine: rechtermuisklik én Escape gooien de tot-nu-toe
// geklikte boogpunten weg. Retourneert true als er punten stonden.
function _cancelArcDrawing(ctx) {
  _arcState.pending = false;
  const hadClicks = _arcState.clicks.length > 0;
  _arcState.clicks = [];
  state.isDrawing = false;
  ctx.redraw();
  return hadClicks;
}

function finishArc(ctx) {
  const [p1, p2, p3] = _arcState.clicks;
  const arc = calculateArcFrom3Points(p1, p2, p3);
  _arcState.clicks = [];
  state.isDrawing = false;
  state.lastSnapResult = null;

  if (arc) {
    const doc = getActiveDocument();
    const prefs = state.preferences || {};
    const ann = ctx.createAnnotation({
      type: 'arc',
      page: doc?.currentPage || 1,
      centerX: arc.centerX,
      centerY: arc.centerY,
      radius: arc.radius,
      startAngle: arc.startAngle,
      endAngle: arc.endAngle,
      color: prefs.lineStrokeColor || '#000000',
      lineWidth: prefs.lineLineWidth || 1,
      opacity: (prefs.lineOpacity ?? 100) / 100,
    });
    if (doc) {
      doc.annotations.push(ann);
      doc.selectedAnnotations = [ann];
      doc.selectedAnnotation = ann;
    }
    ctx.recordAdd(ann);
    ctx.redraw();
    import("../../tools/manager.js").then(m => m.maybeRevertToSelect && m.maybeRevertToSelect());
  } else {
    ctx.redraw();
  }
}
