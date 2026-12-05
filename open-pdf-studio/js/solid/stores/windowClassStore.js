// The app window's size and size class (core/window-class.js) as signals,
// from one listener: the tablet panes dock by it and the root element
// carries it as data-window-class for the tablet stylesheet. Re-evaluated
// on every resize (split screen, free-form window, rotation); nothing is
// re-created, so the editing session and the selection stay as they are.

import { createSignal } from 'solid-js';
import { appWindowSize, paneDock, windowSizeClass } from '../../core/window-class.js';

const [size, setSize] = createSignal(typeof window !== 'undefined' ? appWindowSize() : { width: 1280, height: 800 });

/** The window's width and height in dp. */
export const windowWidth = () => size().width;
export const windowHeight = () => size().height;
/** 'compact', 'medium' or 'expanded'. */
export const windowClass = () => windowSizeClass(size().width);
/** Where the Markups and Properties panes dock: 'side', 'bottom' or 'sheet'. */
export const windowPaneDock = () => paneDock(size().width);

function update() {
  const next = appWindowSize();
  const prev = size();
  if (next.width !== prev.width || next.height !== prev.height) setSize(next);
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (root?.dataset) root.dataset.windowClass = windowSizeClass(next.width);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('resize', update);
  update();
}
