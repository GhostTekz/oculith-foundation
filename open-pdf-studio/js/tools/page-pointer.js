import { getActiveDocument } from '../core/state.js';
import { annotationCanvas } from '../ui/dom-elements.js';
import { viewportNaarPagina } from '../pdf/weergave-rotatie.js';
import { weergaveNaarPagina } from '../pdf/weergave-ruimte.js';

function getCanvasAndScale(e) {
  const doc = getActiveDocument();
  const scale = doc?.scale || 1.5;
  if (doc?.viewMode === 'continuous') {
    // Find the annotation-canvas under the pointer
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const canvas = el && el.closest ? el.closest('.annotation-canvas') : null;
    if (canvas) return { canvas, scale };
    return { canvas: null, scale };
  }
  return { canvas: annotationCanvas, scale };
}

// Shared with g-rotate-mode.js — ONE pointer→app-space mapping for all
// interactive sessions (single-page viewport transform + continuous mode).
export function pointerToAppCoords(e) {
  const { canvas, scale } = getCanvasAndScale(e);
  if (!canvas) return null;
  // Doorlopend: canvas is een viewport-uitsnede; pagina-oorsprong = container.
  const meetEl = (getActiveDocument()?.viewMode === 'continuous'
    && canvas.closest && canvas.closest('.canvas-container-cont')) || canvas;
  const rect = meetEl.getBoundingClientRect();
  const vp = window.__pdfViewport;
  const doc = getActiveDocument();
  // Met een gedraaide weergave (#200) van het scherm terug naar de pagina.
  if (vp && vp.active && doc?.viewMode !== 'continuous') {
    return viewportNaarPagina(vp, e.clientX - rect.left, e.clientY - rect.top);
  }
  const pagina = parseInt(canvas.dataset?.page ?? meetEl.dataset?.page, 10) || doc?.currentPage || 1;
  // Enkelpagina bij diepe zoom: het annotatiecanvas is een uitsnede vanaf
  // (clipX, clipY) CSS-px (doorlopend meet al tegen de paginacontainer).
  const geknipt = meetEl === canvas && doc?.viewMode !== 'continuous';
  const clipX = geknipt ? parseFloat(canvas.dataset?.clipX) || 0 : 0;
  const clipY = geknipt ? parseFloat(canvas.dataset?.clipY) || 0 : 0;
  return weergaveNaarPagina(pagina, (e.clientX - rect.left + clipX) / scale, (e.clientY - rect.top + clipY) / scale, doc);
}

// Keep screen coordinates. Scrolling, zoom or a page turn between the last
// mouse event and Paste changes the page coordinate under a stationary mouse.
// The document is held weakly: a tab closed after the last mouse move must
// not stay in memory because of it.
let pointer = null;
export function pastePoint() {
  const doc = getActiveDocument();
  if (!doc || pointer?.doc?.deref() !== doc) return null;
  const { canvas } = getCanvasAndScale(pointer);
  const hit = document.elementFromPoint(pointer.clientX, pointer.clientY);
  if (!canvas || !hit || !(hit === canvas || canvas.contains(hit))) return null;
  const p = pointerToAppCoords(pointer);
  if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) return null;
  const page = doc.viewMode === 'continuous'
    ? Number(canvas.dataset.page || canvas.closest('.canvas-container-cont')?.dataset.page)
    : doc.currentPage;
  return page > 0 ? { ...p, page } : null;
}

export function trackPointer(e) {
  const doc = e ? getActiveDocument() : null;
  pointer = e ? { clientX: e.clientX, clientY: e.clientY, doc: doc ? new WeakRef(doc) : null } : null;
}
