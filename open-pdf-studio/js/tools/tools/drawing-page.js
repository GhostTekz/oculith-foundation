import { getActiveDocument } from '../../core/state.js';

// Multi-click and drag tools can outlive the tab, the PDF after a structural
// edit, or the active sheet. A dormant tool must not keep a closed file alive.
export function drawingPage() {
  let owner, pdf, page;
  return {
    start(ctx) {
      const doc = getActiveDocument();
      owner = doc && new WeakRef(doc);
      pdf = doc?.pdfDoc && new WeakRef(doc.pdfDoc);
      page = ctx.pageNum ?? doc?.currentPage ?? 1;
    },
    matches(ctx) {
      const doc = getActiveDocument();
      if (!doc || owner?.deref() !== doc) return false;
      if (doc.pdfDoc ? pdf?.deref() !== doc.pdfDoc : pdf) return false;
      // Pointer capture can keep reporting the previous sheet after
      // navigation. The creator uses the active page, so check both.
      return page === (ctx?.pageNum ?? page) && page === (doc.currentPage ?? page);
    },
  };
}

// A real double-click sends two pointerdowns followed by dblclick. Store
// only one coincident endpoint, while preserving arbitrarily short segments.
export function appendDistinctPoint(points, x, y) {
  const last = points[points.length - 1];
  if (last && last.x === x && last.y === y) return false;
  points.push({ x, y });
  return true;
}
