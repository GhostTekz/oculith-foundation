// The zoom a sheet opens at when the person turns to it, in a set whose sheets
// differ in size (a letter cover, an 11 x 17 schedule, 36 x 24 drawings).
//
// A fit is a mode, not a number. While the view is still at the zoom the
// last Fit Page or Fit Width gave it (the person has not zoomed since), every
// sheet opens at its own fit in that same mode, whatever its size. Without
// this the zoom that fitted a small cover showed every large sheet zoomed in,
// drawn at the bitmap cap (the renderer of a tablet ran to its memory budget
// on such a set).
//
// A zoom the person set (pinch, the zoom buttons or field, 100 %) is kept as
// the same percentage: points to screen pixels stay the same, so the paper
// shows at the same size from sheet to sheet, as in other PDF viewers.
//
// Pure rules (node tests); the single-page view (renderer.js) and the
// computer's vector viewport (pdf-viewport.js) apply them.

/** Fit modes. */
export const FIT_PAGE = 'page';
export const FIT_WIDTH = 'width';

/** Is the view still at the zoom its last fit gave it? */
export function isFitted(scale, fittedScale) {
  if (!(fittedScale > 0) || !(scale > 0)) return false;
  return Math.abs(scale - fittedScale) <= fittedScale * 1e-3;
}

/** The sheet's size as it lies on screen, as a key: two sheets of one key fit alike. */
export function sheetSizeKey(width, height) {
  return `${Math.round(width * 100) / 100}x${Math.round(height * 100) / 100}`;
}

/** The fit zoom of a sheet of `pageW` x `pageH` (points, as on screen) in an area of `areaW` x `areaH` CSS px. */
export function fitZoom(mode, pageW, pageH, areaW, areaH) {
  if (!(pageW > 0) || !(pageH > 0) || !(areaW > 0) || !(areaH > 0)) return null;
  return mode === FIT_WIDTH ? areaW / pageW : Math.min(areaW / pageW, areaH / pageH);
}

/**
 * The zoom for the sheet about to be shown, or null to keep the zoom as it is.
 * `view`: { scale, fittedScale, fitMode, fittedFor } (fittedFor: the size key
 * of the sheet the fit was made for). `sheet`: { width, height } in points as
 * on screen. `area`: { width, height } of the page area in CSS px.
 * Returns { scale, fittedScale, fittedFor } when the view is fitted and the
 * sheet is of another size than the one the fit was made for.
 */
export function carriedFit(view, sheet, area) {
  if (!view || !isFitted(view.scale, view.fittedScale)) return null;
  const key = sheetSizeKey(sheet?.width, sheet?.height);
  if (key === view.fittedFor) return null;
  const zoom = fitZoom(view.fitMode === FIT_WIDTH ? FIT_WIDTH : FIT_PAGE, sheet?.width, sheet?.height, area?.width, area?.height);
  if (!(zoom > 0)) return null;
  return { scale: zoom, fittedScale: zoom, fittedFor: key };
}
