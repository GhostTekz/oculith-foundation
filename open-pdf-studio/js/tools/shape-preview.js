import { state, getActiveDocument } from '../core/state.js';
import { annotationCtx as singlePageCtx } from '../ui/dom-elements.js';
import { redrawAnnotations, redrawContinuous, drawAnnotation } from '../annotations/rendering.js';
import { drawSnapIndicator } from './snap-engine.js';
import { buildAnnotationProps } from './annotation-creators.js';
import { getAnnotationType } from '../plugins/annotation-type-registry.js';
import { applyToolTransform } from './tool-transform.js';

/**
 * Draw a live preview of the shape being created.
 *
 * Uses the same buildAnnotationProps() + drawAnnotation() pipeline as
 * final annotation creation and rendering. This guarantees the preview
 * looks identical to the final result (line widths, arrowhead styles,
 * hatch patterns, border styles, etc.).
 */
export function drawShapePreview(currentX, currentY, e) {
  // Het voorbeeld VOOR de basisredraw bouwen: voor de betonbalk doet het
  // voorbeeld als sibling mee (state._previewJoinAnn), zodat bestaande
  // balken hun verstek/open-T al tonen tijdens het tekenen — zie de
  // betonbalk-case in annotations/rendering.js.
  state._isPreview = true;
  let tempAnn;
  try {
    tempAnn = buildAnnotationProps(state.currentTool, state.startX, state.startY, currentX, currentY, e);
  } finally {
    state._isPreview = false;
  }
  if (tempAnn && tempAnn.type === 'betonbalk') state._previewJoinAnn = tempAnn;
  try {
  const doc = getActiveDocument();
  const continuous = doc?.viewMode === 'continuous';
  const annotationCtx = continuous ? state.activeContinuousCanvas?.getContext?.('2d') : singlePageCtx;
  if (!annotationCtx) return;
  if (continuous) redrawContinuous(true);
  else redrawAnnotations(true);
  const vp = window.__pdfViewport;
  // Blank docs (no filePath) bypass the viewport singleton — see
  // tool-context.js for the full rationale.
  const useViewport = vp && vp.active && doc?.filePath;
  annotationCtx.save();
  // Zelfde transform als de annotatieweergave: viewport (zoom + verschuiving)
  // of de oude modus (schaal × dpr), met een gedraaide weergave (#200) erin.
  applyToolTransform(annotationCtx);

  const tool = state.currentTool;

  if (tempAnn) {
    drawAnnotation(annotationCtx, tempAnn);
  } else {
    // Fallback: plugin types with custom preview
    const typeHandler = getAnnotationType(tool);
    if (typeHandler && typeHandler.preview) {
      typeHandler.preview(annotationCtx, state.startX, state.startY, currentX, currentY, state, e);
    }
  }

  // Draw snap indicator overlay
  if (state.lastSnapResult && state.lastSnapResult.snapped) {
    const snapScale = useViewport ? vp.zoom : (doc?.scale || 1.5);
    drawSnapIndicator(annotationCtx, state.lastSnapResult, snapScale);
  }

  annotationCtx.restore();
  } finally {
    state._previewJoinAnn = null;
  }
}
