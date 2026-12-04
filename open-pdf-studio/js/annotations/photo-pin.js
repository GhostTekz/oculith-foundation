// Photo pins: Take Photo and Attach Photo with no markup selected (or more
// than one). The photo is taken or picked first; then a tap on the sheet
// places it as an issue pin (issue-pin.js, kind 'observation') that holds
// the photo as a capture photo, so it is saved in the PDF like the photos
// on any other pin. A bar over the page says "Tap the sheet to place the
// photo" and has Cancel (PhotoPlaceBar.jsx); Cancel keeps nothing.

import { createSignal } from 'solid-js';
import i18next from '../i18n/config.js';
import { state, getActiveDocument } from '../core/state.js';
import { CAPTURE_MAX_PHOTOS } from './capture.js';
import { newIssue } from './issue-pin.js';

export const PHOTO_PIN_KIND = 'observation';
export const PHOTO_PIN_TOOL = 'photoPin';

const tr = (key, options = {}) => i18next.t(`capture.${key}`, { ns: 'common', ...options });

/** The record of a new photo pin (pure; tested). */
export function photoPinIssue(annotations, title, now = new Date()) {
  return { ...newIssue(PHOTO_PIN_KIND, annotations, { now }), title: String(title || '').slice(0, 160) };
}

// { doc, photos } while a photo waits for its tap.
const [pending, setPending] = createSignal(null);
export const pendingPhotoPlacement = pending;

// The editor around the placement; the unit tests replace these.
const deps = {
  setTool: (name) => import('../tools/manager.js').then((m) => m.setTool(name)),
  addPin: (doc, pin) => import('./issue-actions.js').then((m) => m.addIssuePin(doc, pin)),
  title: () => tr('photoPinTitle'),
  mountBar: () => import('../solid/components/PhotoPlaceBar.jsx').then((m) => m.mountPhotoPlaceBar()),
  placed: (count) => {
    import('./capture-actions.js').then((c) => c.bumpCapture()).catch(() => {});
    import('../ui/chrome/status-bar.js')
      .then((m) => m.updateStatusMessage(tr('photosAdded', { count }), 5000)).catch(() => {});
  },
};
export const _forTests = { deps };

/**
 * Holds `photos` (prepared capture photos) until the user taps the sheet
 * of `doc`. Returns false when there is nothing to place.
 */
export async function startPhotoPlacement(photos, doc = getActiveDocument()) {
  if (!doc || !state.documents.includes(doc) || !photos?.length) return false;
  setPending({ doc, photos: photos.slice(0, CAPTURE_MAX_PHOTOS) });
  deps.mountBar().catch(() => {});
  await deps.setTool(PHOTO_PIN_TOOL);
  return true;
}

/** Cancel: the photo is dropped and the select tool comes back. */
export async function cancelPhotoPlacement() {
  if (!pending()) return;
  setPending(null);
  if (state.currentTool === PHOTO_PIN_TOOL) await deps.setTool('select');
}

/** The tool was left for another one: nothing is kept. */
export function dropPhotoPlacement() {
  setPending(null);
}

/** The tap: a photo pin with the waiting photos, its tip at (x, y) on `page`. */
export async function placePendingPhoto(page, x, y) {
  const waiting = pending();
  setPending(null);
  const doc = getActiveDocument();
  if (state.currentTool === PHOTO_PIN_TOOL) await deps.setTool('select');
  if (!waiting) return null;
  // The drawing was closed or another tab came forward meanwhile.
  if (!doc || doc !== waiting.doc || !state.documents.includes(doc)) return null;
  const ann = await deps.addPin(doc, { page, x, y, issue: photoPinIssue(doc.annotations, deps.title()), photos: waiting.photos });
  if (ann) deps.placed(waiting.photos.length);
  return ann;
}
