/**
 * Shape tool — handles box, circle, highlight, cloud, polygon, redaction, textbox, callout
 * All use the same drag-to-create pattern via buildAnnotationProps + drawShapePreview
 */
import { drawingPage } from './drawing-page.js';
import { isKlikSleep } from '../../annotations/minimummaat.js';
import { weergaveVectorNaarPagina } from '../../pdf/weergave-ruimte.js';
import { activeDrawingToolPreset } from '../tool-chest-presets.js';
import { paintHoverSnap } from '../pointer-snap.js';
import { isSquareDrag } from '../drawing-constraints.js';
import { edition } from '../../editions/active.js';

const gesture = drawingPage();

export const shapeTool = {
  name: 'shape',
  cursor: 'crosshair',

  onPointerDown(ctx, e) {
    if (e.button !== 0) return;
    gesture.start(ctx);
    const { state } = ctx;
    state.isDrawing = true;
    // Start the marching-ants animation as soon as a redaction drag begins so
    // the live preview border animates while dragging (and keeps animating for
    // the resulting pending mark). The loop self-terminates when no redaction
    // remains pending.
    if (state.currentTool === 'redaction') {
      import('../../pdf/pdf-viewport.js').then(m => m.kickRedactAnts && m.kickRedactAnts());
    }
  },

  onPointerMove(ctx, e) {
    const { x, y, state } = ctx;
    if (!state.isDrawing) {
      // Hover snap indicator
      _drawHoverSnap(ctx, x, y);
      return;
    }

    if (!gesture.matches(ctx)) return;
    const end = shapeEnd(ctx, e, true);
    ctx.drawShapePreview(end.x, end.y, e);
  },

  onPointerUp(ctx, e) {
    const { state } = ctx;
    if (!state.isDrawing) return false;
    if (!gesture.matches(ctx)) {
      state.isDrawing = false;
      ctx.redraw();
      return true;
    }

    let { x: endX, y: endY } = shapeEnd(ctx, e, false);
    state.isDrawing = false;

    const tool = state.currentTool;

    // Single-click detection: if barely dragged, use default size.
    // Klik of sleep is een SCHERMbegrip: de drempel staat in schermpixels
    // (px / zoom). Een vaste drempel in paginapunten (5 pt = 176 mm op 1:100)
    // slokte ingezoomd een bewuste sleep van honderden pixels op.
    const dx = Math.abs(endX - state.startX);
    const dy = Math.abs(endY - state.startY);
    const isClick = isKlikSleep(dx, dy, ctx.scale);

    if (isClick && tool === 'textbox' && !activeDrawingToolPreset(tool)) {
      // Compact standaardvak, passend bij de 8pt-standaardtekst: op het
      // scherm naar rechts en omlaag, ook in een gedraaide weergave (#200).
      const naar = weergaveVectorNaarPagina(100, 20);
      endX = state.startX + naar.x;
      endY = state.startY + naar.y;
    } else if (isClick && tool === 'mask') {
      // Maskeer: a single click PLACES a default-size cover (the user thinks
      // "plaatsen", not "drag a rectangle"); dragging still sets a custom size.
      // Op het scherm rechts onder de klik, ook in een gedraaide weergave.
      const naar = weergaveVectorNaarPagina(200, 140);
      endX = state.startX + naar.x;
      endY = state.startY + naar.y;
    } else if (isClick && tool === 'callout') {
      // Click places arrow tip; box appears offset above-right (on screen,
      // also in a rotated view)
      const naar = weergaveVectorNaarPagina(80, -40);
      endX = state.startX + naar.x;
      endY = state.startY + naar.y;
    } else if (isClick && (tool === 'comment' || tool === 'stamp' || tool === 'signature' || tool === 'count')) {
      // These already handle single click (count = place one marker at the click)
    } else if (isClick && tool === 'parametricSymbol') {
      // Single click: use template default size
      // (handled inside buildAnnotationProps via b.width/height fallback)
    } else if (isClick && tool === 'stavenreeks') {
      // Single click: place a default-length series (the creator falls back to
      // 120 px horizontally when start and end coincide).
    } else if (isClick && edition.tools?.allowClick?.includes(tool)) {
    } else if (isClick && activeDrawingToolPreset(tool)) {
      // Drawing Mode uses the saved relative size at this click position.
    } else if (isClick) {
      // Other shapes: too small to be useful, skip creation
      ctx.redraw();
      return false;
    }

    const ann = ctx.createAnnotationFromTool(tool, state.startX, state.startY, endX, endY, e);
    if (ann) {
      const doc = state.documents[state.activeDocumentIndex];
      if (doc) doc.annotations.push(ann);
      ctx.recordAdd(ann);
    }
    ctx.redraw({ appended: ann });

    // Auto-start text editing for textbox/callout
    if (ann && ['textbox', 'callout'].includes(ann.type)) {
      const doc = state.documents[state.activeDocumentIndex];
      if (doc) { doc.selectedAnnotations = [ann]; doc.selectedAnnotation = ann; }
      ctx.showProperties(ann);
      if (ann.type !== 'textbox' || !activeDrawingToolPreset('textbox')) ctx.startTextEditing(ann);
    }

    // Auto-reset to select tool
    import("../../tools/manager.js").then(m => m.maybeRevertToSelect && m.maybeRevertToSelect());

    return true;
  },
};

// The creator squares the bounds for both preview and placement. Keep the
// snapped anchor, but let an explicit Shift drag choose its size and quadrant.
function shapeEnd(ctx, e, preview) {
  const { state, x, y } = ctx;
  const square = isSquareDrag(state.currentTool, e);
  if (square && e.shiftKey) {
    state.lastSnapResult = null;
    return { x, y };
  }
  const snap = ctx.snap(x, y);
  state.lastSnapResult = preview && !square && snap.snapped ? snap : null;
  if (snap.snapped) return snap;
  if (preview && !square) return { x, y };
  return { x: ctx.snapToGrid(x), y: ctx.snapToGrid(y) };
}

function _drawHoverSnap(ctx, x, y) {
  paintHoverSnap(ctx, x, y);
}
