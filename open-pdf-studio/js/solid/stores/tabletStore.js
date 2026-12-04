// Tablet layout state (js/core/tablet-layout.js): the writing hand (which
// side the tool strip docks on), glove mode, and whether a workflow tab has
// dropped its tools down over the page. Read from the preferences at start
// and after Preferences ▸ Save; the root classes follow.

import { createSignal } from 'solid-js';
import { state } from '../../core/state.js';
import { applyTabletRoot, isTabletLayout, stripSide } from '../../core/tablet-layout.js';

const [hand, setHand] = createSignal('right');
const [glove, setGlove] = createSignal(false);
const [ribbonOpen, setRibbonOpen] = createSignal(false);

export const tabletLayout = isTabletLayout();

/** 'right' or 'left': the side the tool strip is docked on. */
export const toolStripSide = () => stripSide(hand());
export const gloveMode = glove;
/** The workflow tab's tools shown over the page (the tablet ribbon). */
export { ribbonOpen, setRibbonOpen };

/** Take the hand and glove mode from the preferences and lay out for them. */
export function applyTabletPreferences(prefs = state.preferences || {}) {
  if (!tabletLayout) return;
  setHand(prefs.tabletHand === 'left' ? 'left' : 'right');
  setGlove(!!prefs.gloveMode);
  applyTabletRoot({ hand: hand(), glove: glove() });
}
