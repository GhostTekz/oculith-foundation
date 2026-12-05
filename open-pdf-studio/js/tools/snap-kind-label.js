// The name of a kind of snap point (on the snap marker and in the loupe),
// in the app's language. i18next straight from the package (the instance
// i18n/config.js sets up), so this stays usable where the locales are not
// loaded (node tests): there the English name is used.

import i18next from 'i18next';

const EN = Object.freeze({
  endpoint: 'Endpoint', corner: 'Corner', midpoint: 'Midpoint', center: 'Center', edge: 'Edge',
  intersection: 'Intersection', apparent: 'Apparent intersection', perpendicular: 'Perpendicular',
  quadrant: 'Quadrant', tangent: 'Tangent', nearest: 'Nearest', grid: 'Grid', polar: 'Polar',
});

/** The name of a snap point's kind ('' for an unknown one). */
export function snapKindLabel(type, apparent = false) {
  const key = type === 'intersection' && apparent ? 'apparent' : type;
  const en = EN[key];
  if (!en) return '';
  try {
    if (!i18next.isInitialized) return en;
    return i18next.t(`snapKinds.${key}`, { ns: 'common', defaultValue: en }) || en;
  } catch {
    return en;
  }
}

/** A statusbar text in the app's language, the English `fallback` without locales. */
export function statusText(key, fallback) {
  try {
    if (!i18next.isInitialized) return fallback;
    return i18next.t(key, { ns: 'statusbar', defaultValue: fallback }) || fallback;
  } catch {
    return fallback;
  }
}
