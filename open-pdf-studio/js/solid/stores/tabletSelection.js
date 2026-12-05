// What the tablet layout keeps about the selection (js/core/selection-bar.js):
// whether each tap adds or removes a markup ("Select more"), and whether the
// Properties pane is open.

import { createSignal } from 'solid-js';

const [addMode, setAddMode] = createSignal(false);
const [propertiesOpen, setPropertiesOpen] = createSignal(false);

/** "Select more": a tap on a markup adds it to the selection or takes it out. */
export const selectMoreMode = addMode;
export function setSelectMoreMode(on) { setAddMode(!!on); }

/** The Properties pane of the tablet layout (TabletPropertiesPane.jsx). */
export const tabletPropertiesOpen = propertiesOpen;
export function openTabletProperties() { setPropertiesOpen(true); }
export function closeTabletProperties() { setPropertiesOpen(false); }
export function toggleTabletProperties() { setPropertiesOpen(!propertiesOpen()); }
