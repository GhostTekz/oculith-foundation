// Whether a page needs the multiply canvas (#text-highlight-canvas): only
// text highlights and markups with blend mode Multiply draw there
// (rendering.js redrawAnnotationsNow).

/** True when a markup on `page` draws on the multiply canvas. */
export function pageNeedsHighlightCanvas(annotations, page) {
  if (!Array.isArray(annotations)) return false;
  for (const a of annotations) {
    if (a && a.page === page && (a.type === 'textHighlight' || a.blendMode === 'multiply')) return true;
  }
  return false;
}
