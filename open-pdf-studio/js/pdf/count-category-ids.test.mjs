// The starting count categories have English ids; a count saved with one of
// the earlier Dutch ids still opens into the same category, keeps its
// number, and keeps its spelling in the file (annotations/count-category-ids.js).
// The fixture is written the way a build from before the change wrote it:
// the ids are put into the PDF with pdf-lib, not through the code under test.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { decodePdfTextObject } = await import('./saver/pdf-text.js');
const { tallyRows } = await import('../quantities/count-tally.js');
const { LEGACY_COUNT_CATEGORY_IDS, countCategoryId, storedCountCategoryId } =
  await import('../annotations/count-category-ids.js');
const { countCategories, activeCountCategory, activeCountCategoryId, setActiveCountCategory, nextCountNumber,
  countTallies } = await import('../solid/stores/countStore.js');
const { default: i18next } = await import('../i18n/config.js');

const DUTCH = ['Deuren', 'Ramen', 'Stopcontacten'];
const localeFile = (language) => new URL(`../i18n/locales/${language}/common.json`, import.meta.url);
const bundle = (language) => JSON.parse(readFileSync(localeFile(language), 'utf8'));

function open(annotations) {
  state.documents = [{ id: `count-ids-${Math.random()}`, filePath: 'C:/count/input.pdf', pdfDoc: {},
    annotations, pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

async function save(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  open(annotations);
  assert.equal(await savePDF('C:/count/output.pdf', { zonderHandtekeningVraag: true }), true);
  assert.ok(saved, 'the saver wrote PDF bytes');
  return saved;
}

/** [stored category id, number] of every count in the file, by number then id. */
async function storedCounts(bytes) {
  const doc = await PDFDocument.load(bytes);
  const context = doc.context;
  const array = context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots')));
  return (array ? array.asArray() : []).map(ref => context.lookup(ref))
    .filter(dict => decodePdfTextObject(dict.get(PDFName.of('OPS_Subtype'))) === 'count')
    .map(dict => [decodePdfTextObject(dict.get(PDFName.of('OPS_CountCategory'))),
      dict.get(PDFName.of('OPS_CountNumber')).asNumber()])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const annotation of await page.getAnnotations()) {
      const model = await convertPdfAnnotation(annotation, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (model?.type === 'count') models.push(model);
    }
    return models;
  } finally {
    await task.destroy();
  }
}

// What the earlier builds stored: 3 doors, 2 windows, 4 receptacles, and one
// count in a category of the user's own.
const OLD = [['deuren', 1], ['deuren', 2], ['deuren', 3], ['ramen', 1], ['ramen', 2],
  ['stopcontacten', 1], ['stopcontacten', 2], ['stopcontacten', 3], ['stopcontacten', 4], ['panels-x1', 7]];

/** A PDF whose counts carry the ids of OLD, set in the file itself. */
async function oldFixture() {
  const source = await PDFDocument.create();
  source.addPage([595, 842]);
  const placeholders = OLD.map(([, number], i) => createAnnotation({ type: 'count', page: 1, x: 40 + i * 30, y: 100,
    categoryId: `placeholder-${i}`, number, markerStyle: 'dot', color: '#e11d48', opacity: 1 }));
  const doc = await PDFDocument.load(await save(await source.save(), placeholders));
  const context = doc.context;
  for (const ref of context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots'))).asArray()) {
    const dict = context.lookup(ref);
    const placeholder = decodePdfTextObject(dict.get(PDFName.of('OPS_CountCategory')));
    const index = Number(/^placeholder-(\d+)$/u.exec(placeholder)?.[1]);
    dict.set(PDFName.of('OPS_CountCategory'), PDFString.of(OLD[index][0]));
  }
  return doc.save();
}

const tally = (annotations) => Object.fromEntries(
  tallyRows(annotations, { categories: countCategories() }).map(row => [row.id, row.count]));
const numbers = (annotations, id) => annotations.filter(a => a.categoryId === id).map(a => a.number).sort((a, b) => a - b);

test('the id mapping: three earlier ids, nothing else is touched', () => {
  assert.deepEqual({ ...LEGACY_COUNT_CATEGORY_IDS }, { deuren: 'doors', ramen: 'windows', stopcontacten: 'receptacles' });
  assert.equal(countCategoryId('deuren'), 'doors');
  for (const id of ['doors', 'Deuren', 'deuren-a1b2', 'preset-doors-1x', '', null, undefined, 'toString', 'constructor']) {
    assert.equal(countCategoryId(id), id);
  }
  assert.equal(storedCountCategoryId({ categoryId: 'doors', categoryIdAsRead: 'deuren' }), 'deuren');
  assert.equal(storedCountCategoryId({ categoryId: 'doors' }), 'doors');
  // Moved to another category since it was read: its new id is written.
  assert.equal(storedCountCategoryId({ categoryId: 'windows', categoryIdAsRead: 'deuren' }), 'windows');
  assert.equal(storedCountCategoryId({ categoryId: null, categoryIdAsRead: 'deuren' }), '');
  assert.equal(storedCountCategoryId({}), '');
  // Only counts are adopted by the factory.
  assert.equal(createAnnotation({ type: 'rectangle', page: 1, x: 0, y: 0, width: 5, height: 5, categoryId: 'deuren' })
    .categoryId, 'deuren');
});

test('the starting categories have English ids and the names of the language', async () => {
  assert.deepEqual(countCategories().map(c => c.id), ['doors', 'windows', 'receptacles']);
  assert.equal(activeCountCategoryId(), 'doors');
  // The catalog: English and Dutch entries; the Dutch words are in the Dutch file only.
  assert.deepEqual(bundle('en').countCategories, { doors: 'Doors', windows: 'Windows', receptacles: 'Receptacles' });
  assert.deepEqual(bundle('nl').countCategories, { doors: 'Deuren', windows: 'Ramen', receptacles: 'Stopcontacten' });
  const locales = new URL('../i18n/locales/', import.meta.url);
  for (const language of readdirSync(locales)) {
    if (language === 'nl' || !existsSync(localeFile(language))) continue;
    const values = Object.values(bundle(language).countCategories || {});
    for (const word of DUTCH) assert.equal(values.includes(word), false, `${word} is not in ${language}`);
  }
  assert.equal(/Deuren|Ramen|Stopcontacten/u.test(
    readFileSync(new URL('../solid/stores/countStore.js', import.meta.url), 'utf8')), false,
  'the store holds no Dutch category name');

  // The store asks the catalog (i18n/config.js, a stand-in under node tests)
  // for common:countCategories.<id>. Answer it with the real i18next and the
  // real bundle files: English is the fallback, as in the app.
  const { default: real } = await import('i18next');
  const catalog = real.createInstance();
  await catalog.init({ lng: 'en', fallbackLng: 'en', ns: ['common'], defaultNS: 'common', showSupportNotice: false,
    resources: Object.fromEntries(['en', 'nl', 'de'].map(l => [l, { common: bundle(l) }])) });
  const standIn = i18next.t;
  i18next.t = (key, options) => catalog.t(key, options);
  try {
    assert.deepEqual(countCategories().map(c => c.name), ['Doors', 'Windows', 'Receptacles']);
    assert.equal(activeCountCategory().name, 'Doors');
    await catalog.changeLanguage('nl');
    assert.deepEqual(countCategories().map(c => c.name), DUTCH);
    assert.deepEqual(countCategories().map(c => c.id), ['doors', 'windows', 'receptacles'], 'the ids do not follow the language');
    assert.deepEqual(countTallies().map(row => row.name), DUTCH);
    // A language without an entry shows the English source, not Dutch.
    await catalog.changeLanguage('de');
    assert.deepEqual(countCategories().map(c => c.name), ['Doors', 'Windows', 'Receptacles']);
    await catalog.changeLanguage('en');
    for (const c of countCategories()) assert.equal(DUTCH.includes(c.name), false);
  } finally {
    i18next.t = standIn;
  }
  // An id from an earlier session or script selects today's category.
  setActiveCountCategory('ramen');
  assert.equal(activeCountCategory().id, 'windows');
  setActiveCountCategory('doors');
});

test('a file saved with the earlier ids opens into the same categories with the same counts', async () => {
  const fixture = await oldFixture();
  assert.deepEqual(await storedCounts(fixture), [...OLD].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]));

  const opened = await reopen(fixture);
  assert.equal(opened.length, OLD.length);
  open(opened);
  assert.deepEqual(tally(opened), { doors: 3, windows: 2, receptacles: 4, 'panels-x1': 1 });
  assert.deepEqual(numbers(opened, 'doors'), [1, 2, 3]);
  assert.deepEqual(numbers(opened, 'windows'), [1, 2]);
  assert.deepEqual(numbers(opened, 'receptacles'), [1, 2, 3, 4]);
  assert.deepEqual(numbers(opened, 'panels-x1'), [7]);
  assert.deepEqual(Object.fromEntries(countTallies().map(row => [row.id, row.count])),
    { doors: 3, windows: 2, receptacles: 4 });
  // Numbering continues after the counts of the earlier id.
  assert.equal(nextCountNumber('doors'), 4);
  assert.equal(nextCountNumber('receptacles'), 5);

  // One new door, then save: the counts that were there keep the id they
  // had in the file, the new one gets today's id, no number moves.
  const added = createAnnotation({ type: 'count', page: 1, x: 400, y: 300, categoryId: activeCountCategory().id,
    number: nextCountNumber('doors'), markerStyle: 'dot', color: '#e11d48', opacity: 1 });
  assert.equal(added.categoryId, 'doors');
  const saved = await save(fixture, [...opened, added]);
  assert.deepEqual(await storedCounts(saved),
    [...OLD, ['doors', 4]].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]));

  const again = await reopen(saved);
  assert.deepEqual(tally(again), { doors: 4, windows: 2, receptacles: 4, 'panels-x1': 1 });
  assert.deepEqual(numbers(again, 'doors'), [1, 2, 3, 4]);
  assert.deepEqual(numbers(again, 'windows'), [1, 2]);
  assert.deepEqual(numbers(again, 'receptacles'), [1, 2, 3, 4]);
  // A second save and reopen: still the same file ids and the same counts.
  const twice = await save(saved, again);
  assert.deepEqual(await storedCounts(twice), await storedCounts(saved));
  assert.deepEqual(tally(await reopen(twice)), tally(again));

  // What a build from before this change shows for the saved file: it knows
  // the Dutch ids only. The counts it wrote are in their categories with
  // the same totals; the one new count is listed in a row of its own.
  const before = [{ id: 'deuren', name: 'Deuren' }, { id: 'ramen', name: 'Ramen' },
    { id: 'stopcontacten', name: 'Stopcontacten' }];
  const asStored = (await storedCounts(saved)).map(([categoryId, number]) => ({ type: 'count', page: 1, categoryId, number }));
  assert.deepEqual(tallyRows(asStored, { categories: before }).map(row => [row.id, row.name, row.count])
    .sort((x, y) => x[0].localeCompare(y[0])),
  [['deuren', 'Deuren', 3], ['doors', 'Count', 1], ['panels-x1', 'Count', 1], ['ramen', 'Ramen', 2],
    ['stopcontacten', 'Stopcontacten', 4]]);
});

test('XFDF: a count with an earlier id is imported into today\'s category and exported with the id it had', async () => {
  const { installXmlParser } = await import('../annotations/xfdf-dom.testhulp.mjs');
  installXmlParser();
  const { exportToXFDF, importFromXFDF } = await import('../annotations/xfdf.js');
  const drawing = (annotations) => {
    state.documents = [{ id: `count-ids-xfdf-${Math.random()}`, filePath: 'C:/count/a.pdf', fileName: 'a.pdf',
      pdfDoc: { numPages: 1 }, currentPage: 1, annotations, selectedAnnotations: [], viewMode: 'single',
      undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
    state.activeDocumentIndex = 0;
    return state.documents[0];
  };
  // The XFDF of an earlier build: today's export with the old id put in the text.
  drawing([createAnnotation({ type: 'count', page: 1, x: 50, y: 60, categoryId: 'windows', number: 2,
    markerStyle: 'dot', color: '#2563eb', strokeColor: '#2563eb' })]);
  const current = exportToXFDF();
  assert.match(current, /opscountcategory="windows"/u);
  const earlier = current.replace('opscountcategory="windows"', 'opscountcategory="ramen"');
  const doc = drawing([]);
  assert.equal(importFromXFDF(earlier).added, 1);
  const [count] = doc.annotations;
  assert.equal(count.categoryId, 'windows');
  assert.equal(count.number, 2);
  assert.match(exportToXFDF(), /opscountcategory="ramen"/u);
});
