// Which scale a measurement was taken at, as a word for the user.
//
// The scale of a point is the first of nine levels that gives one
// (measurement.js getMeasureScale, schaal-op-punt.js). Each level has a tag
// of its own here. The lookups' older `method` field is left as it is: it
// is compared when a file is opened (a markup's stored measureScaleChoice
// names its source by it, scale-crossing.js scaleSourceId) and two levels
// share one value in it, so it cannot name the level.
//
//   level                                   tag                  word
//   1 scale region around the point         scaleRegion          region
//   2 viewport drawn in the app             viewport             viewport
//   3 scale bar on the same page            scaleBar             bar
//   4 viewport stored in the PDF            pdfViewport          viewport (from the file)
//   5 page scale                            page                 page
//   6 scale kept for the whole document     document             legacy (this document)
//   7 scale bar on another page             scaleBarElsewhere    bar (another page)
//   8 scale from the old global preference  preference           legacy
//   9 nothing: page points                  none                 uncalibrated
//   – the markup's own scale (a /Measure
//     from the file, a per-markup override) markup               markup
//
// Levels 6 and 7 are not on the page being measured, and the words say so:
// a bar on another sheet does not read as "bar", a scale kept for the whole
// document does not read as "page". Levels 6 and 8 still count as
// calibrated; they are named legacy so the user sees that nothing on this
// sheet set the scale.
//
// Pure: no app state.

export const SCALE_SOURCE = Object.freeze({
  region: 'scaleRegion',
  viewport: 'viewport',
  bar: 'scaleBar',
  pdfViewport: 'pdfViewport',
  page: 'page',
  document: 'document',
  barElsewhere: 'scaleBarElsewhere',
  preference: 'preference',
  none: 'none',
  markup: 'markup',
});

// The English words; the catalog (common.json scaleSource.*) translates them.
const WORDS = Object.freeze({
  scaleRegion: 'region',
  viewport: 'viewport',
  scaleBar: 'bar',
  pdfViewport: 'viewport (from the file)',
  page: 'page',
  document: 'legacy (this document)',
  scaleBarElsewhere: 'bar (another page)',
  preference: 'legacy',
  none: 'uncalibrated',
  markup: 'markup',
});

/** Every level tag, in the order of the lookup, the markup's own scale last. */
export const SCALE_SOURCE_LEVELS = Object.freeze(Object.keys(WORDS));

/** Whether `level` is one of the tags. */
export function isScaleSource(level) {
  return typeof level === 'string' && Object.hasOwn(WORDS, level);
}

/** The catalog key of a level's word (namespace common), or '' for no level. */
export function scaleSourceKey(level) {
  return isScaleSource(level) ? `scaleSource.${level}` : '';
}

/**
 * The word for a level: "region", "viewport", "bar", "page", "legacy",
 * "uncalibrated", … ('' for no level). `t` is a common-namespace translator;
 * without one the English word.
 * @param {string|null|undefined} level
 * @param {(key:string, opts?:object) => string} [t]
 */
export function scaleSourceWord(level, t) {
  if (!isScaleSource(level)) return '';
  const fallback = WORDS[level];
  if (typeof t !== 'function') return fallback;
  const text = t(scaleSourceKey(level), { defaultValue: fallback });
  return typeof text === 'string' && text ? text : fallback;
}

/** Whether a level is a scale on the sheet itself (not a fallback from elsewhere, not none). */
export function scaleSourceIsOnSheet(level) {
  return level === SCALE_SOURCE.region || level === SCALE_SOURCE.viewport || level === SCALE_SOURCE.bar
    || level === SCALE_SOURCE.pdfViewport || level === SCALE_SOURCE.page || level === SCALE_SOURCE.markup;
}
