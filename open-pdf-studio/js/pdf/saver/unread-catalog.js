// What a save writes for the catalog data the loader did not read.
//
// The loader reads a file's style presets, tool sequence counters, markup
// layers and bookmarks after the first sheet is shown, and marks each kind
// once it is in the model (loader.js expectFileReads, annotatie-lagen.js
// pasGelezenLagenToe). When a read failed, or the load ended before it, the
// model holds none of the file's data of that kind. "None read" is not
// "none": the file's stays as it is, and what the user made meanwhile is
// written beside it where the format has an id or a key to tell them apart.
// Bookmarks have neither; a save with new ones is refused in its own words.
//
// A document that was never loaded from a file (the marks unset) is its
// model, as before.

import i18next from '../../i18n/config.js';
import { readStylePresetsFromCatalog } from './style-presets-read.js';
import { readToolSequencesFromCatalog } from './tool-sequences-catalog.js';
import { leesAnnotatieLagen } from './annotatie-lagen.js';

/** The file's catalog fields (presets, counters, columns) are not in the model. */
export const catalogFieldsUnread = (doc) => doc?._catalogFieldsRead === false;
/** The file's markup layers are not in the model. */
export const layersUnread = (doc) => doc?._annotatieLagenGelezen === false;
/** The file's bookmarks are not in the model. */
export const bookmarksUnread = (doc) => doc?._bookmarksRead === false;

/**
 * The style presets to write, or null to leave the file's entry as it is.
 * Not read: the file's presets, then the model's (one with the same id
 * replaces the file's).
 */
export function stylePresetsForSave(doc, pdfDocLib) {
  const mine = Array.isArray(doc?.stylePresets) ? doc.stylePresets : [];
  if (!catalogFieldsUnread(doc)) return mine;
  if (!mine.length) return null;
  const ids = new Set(mine.map((preset) => preset?.id));
  return [...readStylePresetsFromCatalog(pdfDocLib).filter((preset) => !ids.has(preset.id)), ...mine];
}

/**
 * The tool sequence counters to write, or null to leave the file's entry as
 * it is (the model has none). Not read: the file's counters with the
 * model's, the higher next number of each.
 */
export function toolSequencesForSave(doc, pdfDocLib) {
  const mine = doc?.toolSequences && typeof doc.toolSequences === 'object' ? doc.toolSequences : null;
  if (!mine) return null;
  if (!catalogFieldsUnread(doc)) return mine;
  const merged = { ...readToolSequencesFromCatalog(pdfDocLib) };
  for (const [key, next] of Object.entries(mine)) {
    if (!Number.isInteger(merged[key]) || merged[key] < next) merged[key] = next;
  }
  return merged;
}

/**
 * The markup layers to write: `layers` (annotatie-lagen.js layersForSave),
 * or, not read, { keep: true } when the model has none to save (the file's
 * layers are left alone), else the file's layers followed by the model's
 * new ones.
 * @returns {{keep: true}|{keep: false, layers: Array<object>|null}}
 */
export function markupLayersForSave(doc, pdfDocLib, layers) {
  if (!layersUnread(doc)) return { keep: false, layers };
  if (!Array.isArray(layers) || !layers.length) return { keep: true };
  const filed = leesAnnotatieLagen(pdfDocLib)?.lagen || [];
  if (!filed.length) return { keep: false, layers };
  const ids = new Set(filed.map((layer) => layer.id));
  return { keep: false, layers: [...filed, ...layers.filter((layer) => layer && !ids.has(layer.id))] };
}

/** Why a save with new bookmarks is refused while the file's own were not read. */
export function bookmarksUnreadMessage() {
  return i18next.t('bookmarksUnreadSave', {
    defaultValue: 'The bookmarks of this drawing were not read, so new bookmarks cannot be saved without losing them. Close the drawing and open it again.',
  });
}
