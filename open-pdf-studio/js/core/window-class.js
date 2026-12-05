// The window size classes of Android's adaptive layout guidance, by the
// width of the app's own window (not the screen): compact under 600 dp,
// medium 600-839 dp, expanded 840 dp and wider. In the WebView one CSS px
// is one dp. A tablet in split screen or a free-form window gets the
// layout of the window it has; the panes dock by it:
//   expanded  a side pane that pushes the drawing aside
//   medium    a pane docked under the drawing
//   compact   a sheet over the drawing (one supporting pane at a time)
//
// Which editor runs at all (the tablet editor or the phone viewer) is a
// device decision made once at start from the screen (platform.js
// isPhoneScreen): switching it with the window would end the editing
// session. Everything inside the tablet editor that depends on room follows
// the window, through this module. Pure; node tests the classification.

/** Below this width (dp) a window is compact. */
export const COMPACT_MAX_DP = 600;
/** From this width (dp) a window is expanded. */
export const EXPANDED_MIN_DP = 840;
export const WINDOW_CLASSES = Object.freeze(['compact', 'medium', 'expanded']);

/** The size class of a window `width` dp wide: 'compact', 'medium' or 'expanded'. */
export function windowSizeClass(width) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return 'expanded';
  if (w < COMPACT_MAX_DP) return 'compact';
  if (w < EXPANDED_MIN_DP) return 'medium';
  return 'expanded';
}

/** Where a supporting pane (Markups, Properties) docks for a window `width`: 'side', 'bottom' or 'sheet'. */
export function paneDock(width) {
  const c = windowSizeClass(width);
  return c === 'expanded' ? 'side' : c === 'medium' ? 'bottom' : 'sheet';
}

/**
 * The app window's size in CSS px (= dp): the layout viewport
 * (innerWidth/innerHeight), which follows split screen and free-form
 * resizing. The visual viewport is only the fallback: it also shrinks for
 * the on-screen keyboard, which is not a new window size.
 * @param {{innerWidth?:number, innerHeight?:number, visualViewport?:{width?:number, height?:number},
 *   document?:{documentElement?:{clientWidth?:number, clientHeight?:number}}}} [win]
 */
export function appWindowSize(win = typeof window !== 'undefined' ? window : undefined) {
  const el = win?.document?.documentElement;
  const width = win?.innerWidth || el?.clientWidth || win?.visualViewport?.width || 0;
  const height = win?.innerHeight || el?.clientHeight || win?.visualViewport?.height || 0;
  return { width, height };
}
