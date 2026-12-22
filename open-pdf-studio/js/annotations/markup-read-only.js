import { isLayerLocked, layerIdOf } from './annotatie-lagen.js';

// Separate from the markup's own Lock switch. An operator can turn off
// that switch only if the drawing, the layer and the object allow edits.
export function markupReadOnly(doc, annotation, layerLocks) {
  if (!annotation || annotation.readOnly || !doc || doc.readOnly ||
      (doc.pdfaCompliance && !doc.pdfADismissed)) return true;
  if (!layerLocks) return isLayerLocked(doc, annotation);
  // The list may contain thousands of rows. This map lasts for one build.
  const id = layerIdOf(annotation);
  if (!layerLocks.has(id)) layerLocks.set(id, isLayerLocked(doc, annotation));
  return layerLocks.get(id);
}
