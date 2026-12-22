import { createSignal } from 'solid-js';
import { lazyMemo } from './lazy-memo.js';
import { getActiveDocument } from '../../core/state.js';
import i18next from '../../i18n/config.js';
import { language } from '../../i18n/useTranslation.js';
import { countCategoryId } from '../../annotations/count-category-ids.js';

// The store's own words, from the catalog (common:tally.*); the English
// source string when a language has no entry.
const word = (key, source) => i18next.t(`tally.${key}`, { ns: 'common', defaultValue: source });

// --- Count categories (per session; the starting ones plus those added) ---
// The id of a starting category is its English source string in lower case
// and is what a count markup stores. Its name is shown from the catalog
// (common:countCategories.<id>, English when a language has no entry) until
// the user renames the category. Earlier ids: annotations/count-category-ids.js.
const DEFAULT_CATEGORIES = [
  { id: 'doors',       nameKey: 'countCategories.doors',       sourceName: 'Doors',       color: '#e11d48', markerStyle: 'dot' },
  { id: 'windows',     nameKey: 'countCategories.windows',     sourceName: 'Windows',     color: '#2563eb', markerStyle: 'dot' },
  { id: 'receptacles', nameKey: 'countCategories.receptacles', sourceName: 'Receptacles', color: '#16a34a', markerStyle: 'dot' },
];

const [categories, setCategories] = createSignal([...DEFAULT_CATEGORIES]);
const [activeCategoryId, setActiveCategoryId] = createSignal('doors');

function withName(category) {
  if (category.name || !category.nameKey) return category;
  const { nameKey, sourceName, ...rest } = category;
  return { ...rest, name: i18next.t(nameKey, { ns: 'common', defaultValue: sourceName }) };
}

/** The session's categories with the name to show; follows the language. */
export const countCategories = lazyMemo(() => {
  language();
  return categories().map(withName);
});
export const activeCountCategoryId = activeCategoryId;
export const activeCountCategory = () => {
  const id = countCategoryId(activeCategoryId());
  return countCategories().find(c => c.id === id) || countCategories()[0] || null;
};
export function setActiveCountCategory(id) { setActiveCategoryId(countCategoryId(id)); }

/**
 * The markup to save as a Tool Chest preset: a symbol count carries the name
 * of its count category (tool-preset-count.js), so the preset keeps counting
 * in that category; any other markup is returned as it is.
 */
export function countPresetSource(markup) {
  if (markup?.type !== 'count' || markup.markerStyle !== 'symbol') return markup;
  const category = countCategories().find(c => c.id === markup.categoryId);
  return category ? { ...markup, countCategory: category.name } : markup;
}

export function addCountCategory(name, color = '#e11d48', markerStyle = 'dot', symbolId) {
  const id = (name || 'cat').toLowerCase().replace(/\s+/g, '-') + '-' + Math.random().toString(36).slice(2, 6);
  setCategories([...categories(), { id, name: name || word('newCategory', 'Category'), color, markerStyle, symbolId }]);
  return id;
}

export function updateCountCategory(id, patch) {
  setCategories(categories().map(c => c.id === id ? { ...c, ...patch } : c));
}

/** Verwijderen geblokkeerd zolang er markeringen in deze categorie staan. */
export function removeCountCategory(id) {
  const doc = getActiveDocument();
  const inUse = (doc?.annotations || []).some(a => a.type === 'count' && a.categoryId === id);
  if (inUse) return false;
  setCategories(categories().filter(c => c.id !== id));
  if (activeCategoryId() === id) setActiveCategoryId(categories()[0]?.id || '');
  return true;
}

/** Volgnummer na het hoogste bestaande nummer in deze categorie.
 * Na undo van de laatste markering wordt dat nummer weer beschikbaar; een
 * eerder verwijderd of ingeladen gat mag geen dubbel nummer veroorzaken.
 */
export function nextCountNumber(id) {
  const categoryId = countCategoryId(id);
  const doc = getActiveDocument();
  let count = 0;
  let highest = 0;
  const used = new Set();
  for (const annotation of doc?.annotations || []) {
    if (annotation.type !== 'count' || annotation.categoryId !== categoryId) continue;
    count++;
    if (Number.isSafeInteger(annotation.number) && annotation.number > 0) {
      used.add(annotation.number);
      highest = Math.max(highest, annotation.number);
    }
  }
  const next = Math.max(count, highest) + 1;
  if (Number.isSafeInteger(next)) return next;
  // Een geïmporteerd extreem nummer kan de veilige integergrens raken.
  // Kies dan het eerste vrije positieve nummer, nog steeds zonder duplicaat.
  let firstFree = 1;
  while (used.has(firstFree)) firstFree++;
  return firstFree;
}

/** Reactieve telling per categorie, afgeleid van de annotaties van het actieve document. */
export const countTallies = lazyMemo(() => {
  language();
  const doc = getActiveDocument();
  const counts = (doc?.annotations || []).filter(a => a.type === 'count');
  const byCat = new Map();
  for (const a of counts) {
    const k = a.categoryId || '(geen)';
    byCat.set(k, (byCat.get(k) || 0) + 1);
  }
  const rows = countCategories().map(c => ({ ...c, count: byCat.get(c.id) || 0 }));
  if (byCat.has('(geen)')) {
    rows.push({ id: '(geen)', name: word('noCategory', '(no category)'), color: '#888888', markerStyle: 'dot', count: byCat.get('(geen)') });
  }
  return rows;
});

export const countTotal = lazyMemo(() => countTallies().reduce((s, r) => s + r.count, 0));

/** CSV lines of the tally: kind, category, count, unit (in the current language). */
export function countCsvRows() {
  const kind = word('count', 'Count');
  const unit = word('pieces', 'pcs');
  return countTallies().filter(r => r.count > 0).map(r => `${kind},"${r.name}",${r.count},${unit},`);
}

/** Add a category with a fixed id unless it exists (construction symbol counts). */
export function ensureCountCategory(category) {
  if (!category?.id || categories().some(c => c.id === category.id)) return;
  setCategories([...categories(), { markerStyle: 'dot', ...category }]);
}
