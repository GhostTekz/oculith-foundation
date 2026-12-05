// Tablet layout state (js/core/tablet-layout.js): the writing hand (which
// side the tool strip docks on), glove mode, and whether a workflow tab has
// dropped its tools down over the page. Read from the preferences at start
// and after Preferences ▸ Save; the root classes follow.

import { createSignal } from 'solid-js';
import { state } from '../../core/state.js';
import { applyTabletRoot, isTabletLayout, stripSide } from '../../core/tablet-layout.js';
import { effectiveTextScale, keepTextScale, systemFontScale } from '../../ui/text-scale.js';

const [hand, setHand] = createSignal('right');
const [glove, setGlove] = createSignal(false);
const [ribbonOpen, setRibbonOpen] = createSignal(false);
const [textPercent, setTextPercent] = createSignal(100);

export const tabletLayout = isTabletLayout();

/** 'right' or 'left': the side the tool strip is docked on. */
export const toolStripSide = () => stripSide(hand());
export const gloveMode = glove;
/** The interface text size as a factor (1 = 100 %; text-scale.js). */
export const uiTextScale = () => textPercent() / 100;
/** The workflow tab's tools shown over the page (the tablet ribbon). */
export { ribbonOpen, setRibbonOpen };

/** Take the hand and glove mode from the preferences and lay out for them. */
export function applyTabletPreferences(prefs = state.preferences || {}) {
  if (!tabletLayout) return;
  setHand(prefs.tabletHand === 'left' ? 'left' : 'right');
  setGlove(!!prefs.gloveMode);
  applyTabletRoot({ hand: hand(), glove: glove() });
  // The interface text size: chosen, else the system font size (text-scale.js).
  const percent = effectiveTextScale(prefs.tabletTextScale, systemFontScale());
  setTextPercent(percent);
  keepTextScale(percent);
}

// The system font size changed while the app runs (MainActivity.kt): apply
// it when the text size follows the system.
if (tabletLayout && typeof window !== 'undefined') {
  window.addEventListener('ocudraw:font-scale', () => {
    if (!Number(state.preferences?.tabletTextScale)) applyTabletPreferences();
  });
}
