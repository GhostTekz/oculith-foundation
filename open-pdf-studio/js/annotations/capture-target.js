import { getActiveDocument } from '../core/state.js';
import { isLayerLocked, layerForNewAnnotation } from './annotatie-lagen.js';

export function captureDocumentEditable(doc) {
  return !!doc?.pdfDoc && !doc.readOnly && !(doc.pdfaCompliance && !doc.pdfADismissed);
}

// A picker, a file read and decoding a bitmap can each outlive the sheet
// that requested them. Never redirect a pending insertion to another sheet.
export function capturePlacementTarget(doc = getActiveDocument()) {
  if (!captureDocumentEditable(doc)) return null;
  const { pdfDoc, currentPage } = doc;
  const layer = layerForNewAnnotation(doc);
  if (isLayerLocked(doc, { layer })) return null;
  return () => getActiveDocument() === doc && doc.pdfDoc === pdfDoc &&
    doc.currentPage === currentPage && captureDocumentEditable(doc) &&
    layerForNewAnnotation(doc) === layer && !isLayerLocked(doc, { layer });
}
