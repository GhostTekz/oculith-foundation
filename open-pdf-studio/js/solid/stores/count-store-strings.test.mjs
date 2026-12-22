// The count store's own words (a new category's name, the tally row for
// counts with no category, the tally CSV's kind and unit) are English source
// strings; the Dutch words are in the Dutch bundle only.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { state } = await import('../../core/state.js');
const { addCountCategory, countCategories, countCsvRows, countTallies, removeCountCategory } = await import('./countStore.js');
const { default: i18next } = await import('../../i18n/config.js');

const localeFile = (language) => new URL(`../../i18n/locales/${language}/common.json`, import.meta.url);
const bundle = (language) => JSON.parse(readFileSync(localeFile(language), 'utf8'));

function open(annotations) {
  state.documents = [{ id: `count-strings-${Math.random()}`, filePath: null, pdfDoc: {}, annotations, pageRotations: {}, textEdits: [] }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}
const count = (categoryId, n) => ({ id: `c${n}`, type: 'count', page: 1, x: n, y: n, number: n, ...(categoryId ? { categoryId } : {}) });

test('the store holds no Dutch word of its own; the bundles hold both languages', () => {
  const source = readFileSync(new URL('./countStore.js', import.meta.url), 'utf8');
  for (const word of ["'Categorie'", '(geen categorie)', 'Telling', 'stuks']) assert.equal(source.includes(word), false, word);
  const en = bundle('en').tally;
  const nl = bundle('nl').tally;
  assert.deepEqual([en.newCategory, en.noCategory, en.count, en.pieces], ['Category', '(no category)', 'Count', 'pcs']);
  assert.deepEqual([nl.newCategory, nl.noCategory, nl.count, nl.pieces], ['Categorie', '(geen categorie)', 'Telling', 'stuks']);
});

test('English by default (the fallback), Dutch from the Dutch bundle, English for a language without the words', async () => {
  open([count('doors', 1), count('doors', 2), count('', 3)]);
  // Without a catalog (the stand-in under node tests): the English source strings.
  const id = addCountCategory('');
  assert.equal(countCategories().find((c) => c.id === id).name, 'Category');
  assert.equal(countTallies().at(-1).name, '(no category)');
  assert.deepEqual(countCsvRows().filter((r) => /no category/.test(r)), ['Count,"(no category)",1,pcs,']);
  assert.ok(removeCountCategory(id));

  // With the real catalog and bundles: Dutch in Dutch, English where a language has no entry.
  const { default: real } = await import('i18next');
  const catalog = real.createInstance();
  await catalog.init({ lng: 'nl', fallbackLng: 'en', ns: ['common'], defaultNS: 'common', showSupportNotice: false,
    resources: Object.fromEntries(['en', 'nl', 'de'].map((l) => [l, { common: bundle(l) }])) });
  const standIn = i18next.t;
  i18next.t = (key, options) => catalog.t(key, options);
  try {
    const nlId = addCountCategory('');
    assert.equal(countCategories().find((c) => c.id === nlId).name, 'Categorie');
    assert.equal(countTallies().at(-1).name, '(geen categorie)');
    assert.ok(countCsvRows().includes('Telling,"(geen categorie)",1,stuks,'));
    assert.ok(removeCountCategory(nlId));
    // A name the user gives is kept as given, in any language.
    const named = addCountCategory('Panel boards');
    assert.equal(countCategories().find((c) => c.id === named).name, 'Panel boards');
    assert.ok(removeCountCategory(named));
    await catalog.changeLanguage('de');
    assert.equal(countTallies().at(-1).name, '(no category)');
    assert.ok(countCsvRows().includes('Count,"(no category)",1,pcs,'));
    await catalog.changeLanguage('en');
    assert.equal(countTallies().at(-1).name, '(no category)');
  } finally {
    i18next.t = standIn;
  }
  // The tally row's id is internal and unchanged; the counts are the same in every language.
  assert.equal(countTallies().at(-1).id, '(geen)');
  assert.equal(countTallies().at(-1).count, 1);
});
