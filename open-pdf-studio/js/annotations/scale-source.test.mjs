// A measurement names the scale it was taken at: region, viewport, bar,
// page, legacy or uncalibrated (scale-source.js). The value is not touched
// (scale-identity.test.mjs compares every value bit for bit).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { state } = await import('../core/state.js');
const {
  calculateDistance, getMeasureScale, getMeasureScaleIn, getMeasureScaleSource, getMeasureScaleSourceIn,
  measurementScaleOf, measurementScaleSourceOf, measurementScaleSourceWord,
} = await import('./measurement.js');
const { invalidateScaleRegionCache } = await import('./scale-region.js');
const { schaalMetBronUitBronnen, schaalOpPunt, verzamelSchaalBronnen } = await import('./schaal-op-punt.js');
const { pageScaleSource, pageScaleStatus } = await import('./scale-entry.js');
const { SCALE_SOURCE, SCALE_SOURCE_LEVELS, scaleSourceKey, scaleSourceWord, scaleSourceIsOnSheet } = await import('./scale-source.js');
const { scaleChip } = await import('../ui/chrome/scale-chip.js');

const PPU = (n) => 72 / (25.4 * n);
const catalog = (lang, ns) => JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/${ns}.json`, import.meta.url), 'utf8'));
const EN = catalog('en', 'common').scaleSource;
const NL = catalog('nl', 'common').scaleSource;
// A translator over the English catalog, as the app's `t` for namespace common.
const t = (key, opts = {}) => key.split('.').reduce((o, k) => o?.[k], catalog('en', 'common')) ?? opts.defaultValue;

const length = (id, x1, y1, x2, y2, more = {}) => ({ id, type: 'measureDistance', page: 1, startX: x1, startY: y1, endX: x2, endY: y2, ...more });

function open(doc, preference = null) {
  doc.id = `source-${Math.random()}`;
  doc.currentPage = doc.currentPage || 1;
  state.documents = [doc, { id: 'other', currentPage: 1, annotations: [] }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = preference;
  invalidateScaleRegionCache();
  return doc;
}

const VIEWPORT = { type: 'viewport', page: 1, x: 300, y: 100, width: 150, height: 150, pixelsPerUnit: PPU(50), unit: 'mm' };
const BAR = { type: 'scaleBar', page: 1, pixelsPerUnit: PPU(200), unit: 'mm' };
const inViewport = length('in-viewport', 320, 120, 420, 220);
const besideIt = length('beside', 500, 400, 600, 450);

test('a length from a viewport, from a bar and from the old global preference each say which', () => {
  // One constructed page: a viewport drawn on it and a scale bar beside it.
  open({ annotations: [VIEWPORT, BAR, inViewport, besideIt] });
  assert.equal(measurementScaleSourceWord(inViewport, t), 'viewport');
  assert.equal(measurementScaleSourceWord(besideIt, t), 'bar');
  // The lengths themselves are the viewport's and the bar's.
  assert.equal(calculateDistance(320, 120, 420, 220, 1).value, Math.hypot(100, 100) / PPU(50));
  assert.equal(calculateDistance(500, 400, 600, 450, 1).value, Math.hypot(100, 50) / PPU(200));

  // The same page with nothing on it and an old global preference: it
  // still counts as calibrated, and it is named legacy.
  open({ annotations: [inViewport, besideIt] }, { pixelsPerUnit: PPU(500), unit: 'mm' });
  assert.equal(getMeasureScale(1, 550, 425).calibrated, true);
  assert.equal(measurementScaleSourceWord(besideIt, t), 'legacy');
  assert.equal(measurementScaleSourceWord(inViewport, t), 'legacy');
  assert.equal(calculateDistance(500, 400, 600, 450, 1).value, Math.hypot(100, 50) / PPU(500));
});

test('each of the nine levels has a tag of its own and a word', () => {
  const region = { type: 'scaleRegion', id: 'r1', page: 1, x: 100, y: 100, width: 150, height: 150, scaleString: '1:25', units: 'mm' };
  const barElsewhere = { type: 'scaleBar', page: 3, pixelsPerUnit: PPU(250), unit: 'mm' };
  const pdfViewports = { 1: [{ x: 500, y: 100, width: 200, height: 200, pixelsPerUnit: PPU(20), unit: 'mm' }] };
  const pageScales = { 1: { pixelsPerUnit: PPU(100), unit: 'mm', method: 'ratio' } };
  const measureScale = { pixelsPerUnit: PPU(75), unit: 'mm' };
  const preference = { pixelsPerUnit: PPU(500), unit: 'mm' };
  const cases = [
    ['scaleRegion', 'region', { annotations: [region, VIEWPORT, BAR, barElsewhere], pdfViewports, pageScales, measureScale }, [150, 150]],
    ['viewport', 'viewport', { annotations: [region, VIEWPORT, BAR, barElsewhere], pdfViewports, pageScales, measureScale }, [350, 150]],
    ['scaleBar', 'bar', { annotations: [region, VIEWPORT, BAR, barElsewhere], pdfViewports, pageScales, measureScale }, [600, 150]],
    ['pdfViewport', 'viewport (from the file)', { annotations: [region, VIEWPORT, barElsewhere], pdfViewports, pageScales, measureScale }, [600, 150]],
    ['page', 'page', { annotations: [region, VIEWPORT, barElsewhere], pdfViewports, pageScales, measureScale }, [50, 500]],
    ['document', 'legacy (this document)', { annotations: [region, VIEWPORT, barElsewhere], pdfViewports, measureScale }, [50, 500]],
    ['scaleBarElsewhere', 'bar (another page)', { annotations: [region, VIEWPORT, barElsewhere], pdfViewports }, [50, 500]],
    ['preference', 'legacy', { annotations: [region, VIEWPORT], pdfViewports }, [50, 500]],
    ['none', 'uncalibrated', { annotations: [region, VIEWPORT], pdfViewports }, [50, 500], null],
    // A page whose scale the user cleared stops the order: no fallback.
    ['none', 'uncalibrated', { annotations: [barElsewhere], pageScales: { 1: null }, measureScale }, [50, 500]],
  ];
  const seen = new Set();
  for (const [level, word, doc, [x, y], pref = preference] of cases) {
    open(doc, pref);
    assert.equal(getMeasureScaleSource(1, x, y), level, `${level} (active tab)`);
    assert.equal(getMeasureScaleSourceIn(doc, 1, x, y), level);
    assert.equal(scaleSourceWord(level, t), word);
    const ann = length('m', x - 5, y - 5, x + 5, y + 5);
    assert.equal(measurementScaleSourceOf(ann), level);
    // In a background tab the same level answers.
    state.activeDocumentIndex = 1;
    invalidateScaleRegionCache();
    assert.equal(getMeasureScaleSourceIn(doc, 1, x, y), level, `${level} (background tab)`);
    assert.equal(measurementScaleSourceOf(ann, doc), level);
    state.activeDocumentIndex = 0;
    invalidateScaleRegionCache();
    seen.add(level);
  }
  assert.deepEqual([...seen], SCALE_SOURCE_LEVELS.filter((l) => l !== 'markup'));
  assert.equal(new Set(SCALE_SOURCE_LEVELS.map((l) => scaleSourceWord(l))).size, SCALE_SOURCE_LEVELS.length, 'no two levels share a word');
});

test('a scale that is not on this page does not read as if it were', () => {
  for (const level of ['scaleBarElsewhere', 'document', 'preference', 'none']) {
    assert.equal(scaleSourceIsOnSheet(level), false, level);
    assert.notEqual(scaleSourceWord(level), 'bar');
    assert.notEqual(scaleSourceWord(level), 'page');
  }
  assert.match(scaleSourceWord('scaleBarElsewhere'), /another page/u);
  assert.match(scaleSourceWord('document'), /^legacy/u);
  assert.equal(scaleSourceWord('preference'), 'legacy');
  // Both scale-bar levels still return the one older tag; the level tells them apart.
  const elsewhere = { annotations: [{ type: 'scaleBar', page: 3, pixelsPerUnit: 2, unit: 'mm' }] };
  const here = { annotations: [{ type: 'scaleBar', page: 1, pixelsPerUnit: 2, unit: 'mm' }] };
  const a = schaalMetBronUitBronnen(verzamelSchaalBronnen(elsewhere), elsewhere, 1, 5, 5);
  const b = schaalMetBronUitBronnen(verzamelSchaalBronnen(here), here, 1, 5, 5);
  assert.deepEqual(a.scale, b.scale);
  assert.deepEqual([a.level, b.level], ['scaleBarElsewhere', 'scaleBar']);
});

test('naming the level adds nothing to a scale and changes no tag', () => {
  open({ annotations: [VIEWPORT, BAR] });
  assert.deepEqual(getMeasureScale(1, 350, 150), { pixelsPerUnit: PPU(50), unit: 'mm', method: 'viewport', calibrated: true });
  assert.deepEqual(getMeasureScale(1, 600, 150), { pixelsPerUnit: PPU(200), unit: 'mm', method: 'scaleBar', calibrated: true });
  const elsewhere = open({ annotations: [{ type: 'scaleBar', page: 3, pixelsPerUnit: PPU(200), unit: 'mm' }] });
  assert.deepEqual(schaalOpPunt(elsewhere, 1, 5, 5), { pixelsPerUnit: PPU(200), unit: 'mm', method: 'scaleBar' });
  open({ annotations: [] }, { pixelsPerUnit: 3 });
  assert.deepEqual(getMeasureScale(1, 5, 5), { pixelsPerUnit: 3, unit: 'mm', calibrated: true });
  assert.deepEqual(getMeasureScaleIn(state.documents[0], 1, 5, 5), { pixelsPerUnit: 3, unit: 'mm', calibrated: true });
  open({ annotations: [] });
  assert.deepEqual(getMeasureScale(1, 5, 5), { pixelsPerUnit: 1, unit: 'pt', calibrated: false });
  assert.deepEqual(Object.keys(measurementScaleOf(length('m', 0, 0, 10, 0))), ['scale', 'crossing', 'ambiguous', 'options', 'chosen']);
});

test('a markup with a scale of its own, a crossing one, and one that is no measurement', () => {
  const region = { type: 'scaleRegion', id: 'r1', page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm' };
  open({ annotations: [region], pageScales: { 1: { pixelsPerUnit: PPU(100), unit: 'mm', method: 'ratio' } } });
  assert.equal(measurementScaleSourceWord(length('own', 0, 0, 10, 0, { measureScale: 2, measureUnit: 'mm' }), t), 'markup');
  assert.equal(measurementScaleSourceOf({ type: 'measureArea', page: 1, extMeasure: {}, points: [] }), 'markup');
  // From inside the detail onto the plan: the reference point's scale until one is chosen.
  const crossing = length('x', 150, 150, 330, 150);
  assert.equal(measurementScaleOf(crossing).ambiguous, true);
  assert.equal(measurementScaleSourceOf(crossing), 'scaleRegion');
  const chosen = { ...crossing, measureScaleChoice: { source: 'page', ppm: PPU(100) * 1000 } };
  assert.equal(measurementScaleOf(chosen).ambiguous, false);
  assert.equal(measurementScaleSourceOf(chosen), 'page');
  assert.equal(measurementScaleSourceOf({ type: 'line', page: 1 }), null);
  assert.equal(measurementScaleSourceWord({ type: 'line', page: 1 }, t), '');
  // An area and a perimeter name theirs too.
  const pts = [{ x: 400, y: 400 }, { x: 500, y: 400 }, { x: 500, y: 500 }];
  assert.equal(measurementScaleSourceWord({ type: 'measureArea', page: 1, points: pts }, t), 'page');
  assert.equal(measurementScaleSourceWord({ type: 'measurePerimeter', page: 1, points: pts }, t), 'page');
});

test('with no point given: the one bar of the document, the page, the document, the preference', () => {
  open({ annotations: [{ type: 'scaleBar', page: 1, pixelsPerUnit: 2, unit: 'mm' }] });
  assert.equal(getMeasureScaleSource(), 'scaleBar');
  assert.equal(getMeasureScaleSource(2), 'scaleBarElsewhere');
  open({ annotations: [], pageScales: { 1: { pixelsPerUnit: 2, unit: 'mm' } }, measureScale: { pixelsPerUnit: 3, unit: 'mm' } });
  assert.equal(getMeasureScaleSource(1), 'page');
  assert.equal(getMeasureScaleSource(2), 'document');
  open({ annotations: [] }, { pixelsPerUnit: 3, unit: 'mm' });
  assert.equal(getMeasureScaleSource(), 'preference');
  open({ annotations: [] });
  assert.equal(getMeasureScaleSource(), 'none');
});

test('the status chip names the source, and says so in its text when the scale is not this sheet\'s', () => {
  const tStatus = (key, opts = {}) => {
    const text = catalog('en', 'statusbar')[key] ?? key;
    return String(text).replace(/\{\{(\w+)\}\}/gu, (_m, k) => String(opts[k] ?? ''));
  };
  const chipOf = (doc, preference = null) => {
    const status = pageScaleStatus(doc, 1, preference);
    const level = pageScaleSource(doc, 1, preference);
    return { level, chip: scaleChip(status, tStatus, '', { level, word: scaleSourceWord(level, t) }), plain: scaleChip(status, tStatus) };
  };
  const page = chipOf({ annotations: [], pageScales: { 1: { pixelsPerUnit: PPU(100), unit: 'mm', method: 'ratio' } } });
  assert.equal(page.level, 'page');
  assert.equal(page.chip.text, '1:100');
  assert.match(page.chip.title, /Scale source: page\.$/u);
  const bar = chipOf({ annotations: [{ type: 'scaleBar', page: 1, pixelsPerUnit: PPU(100), unit: 'mm' }] });
  assert.equal(bar.chip.text, '1:100');
  assert.match(bar.chip.title, /Scale source: bar\.$/u);
  const elsewhere = chipOf({ annotations: [{ type: 'scaleBar', page: 3, pixelsPerUnit: PPU(100), unit: 'mm' }] });
  assert.equal(elsewhere.chip.text, '1:100 · bar (another page)');
  const doc = chipOf({ annotations: [], measureScale: { pixelsPerUnit: PPU(100), unit: 'mm' } });
  assert.equal(doc.chip.text, '1:100 · legacy (this document)');
  const legacy = chipOf({ annotations: [] }, { pixelsPerUnit: PPU(100), unit: 'mm' });
  assert.equal(legacy.level, 'preference');
  assert.equal(legacy.chip.text, '1:100 · legacy');
  assert.equal(legacy.chip.tone, 'ok', 'still counts as a set scale');
  assert.match(legacy.chip.title, /Scale source: legacy\.$/u);
  const none = chipOf({ annotations: [] });
  assert.equal(none.chip.text, 'Scale not set');
  assert.match(none.chip.title, /Scale source: uncalibrated\.$/u);
  // Without a source the chip is what it was.
  assert.equal(legacy.plain.text, '1:100');
  assert.doesNotMatch(legacy.plain.title, /Scale source/u);
  assert.equal(pageScaleSource(null, 1), null);
});

test('every word is in the catalog, in English and in Dutch', () => {
  for (const level of SCALE_SOURCE_LEVELS) {
    assert.equal(scaleSourceKey(level), `scaleSource.${level}`);
    assert.equal(EN[level], scaleSourceWord(level), `en ${level}`);
    assert.ok(typeof NL[level] === 'string' && NL[level], `nl ${level}`);
  }
  assert.deepEqual(Object.keys(EN), SCALE_SOURCE_LEVELS);
  assert.deepEqual(Object.keys(NL), SCALE_SOURCE_LEVELS);
  assert.deepEqual(Object.values(SCALE_SOURCE).sort(), [...SCALE_SOURCE_LEVELS].sort());
  assert.equal(scaleSourceWord('nonsense'), '');
  assert.equal(scaleSourceWord(null), '');
  for (const lang of ['en', 'nl']) {
    assert.match(catalog(lang, 'properties').measurement.scaleSource, /\{\{source\}\}/u);
    assert.match(catalog(lang, 'statusbar').scaleSourceTitle, /\{\{source\}\}/u);
    assert.match(catalog(lang, 'statusbar').scaleWithSource, /\{\{scale\}\}.*\{\{source\}\}/u);
  }
});
