// Find over phrases that PDF.js returns as separate text items. The items are
// PDF.js 6.3 getTextContent output for a two-page fixture: on page 1 every
// run sits in its own form XObject (as CAD exports write text entities), so
// PDF.js gives neither a space item nor a line end between them; page 2 has
// the same phrases in one content stream, where PDF.js marks spaces and line
// ends itself. A word split into runs must still be found without a space.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { performSearch } = await import('./find-controller.js');
const { resultHighlightBoxes, matchBoxInPageFrame } = await import('./match-rect.js');

// [str, transform, width, height, font, hasEOL]
const PAGES = {
  1: [
    ['PANEL', [12, 0, 0, 12, 100, 700], 39.348, 12, 'f1'],
    ['LP-7', [12, 0, 0, 12, 142.684, 700], 25.344, 12, 'f1'], // one word space after PANEL
    ['FEED', [12, 0, 0, 12, 100, 650], 32.004, 12, 'f1'],
    ['ER', [12, 0, 0, 12, 132.004, 650], 16.668, 12, 'f2'], // same word, bold, no gap
    ['MAIN', [12, 0, 0, 12, 100, 600], 30, 12, 'f1'],
    ['SWITCHBOARD', [12, 0, 0, 12, 100, 586], 90, 12, 'f1'], // next line
    ['RISER', [0, 12, -12, 0, 600, 300], 36.672, 12, 'f1'], // rotated 90 degrees
    ['R-2', [0, 12, -12, 0, 600, 340.008], 19.332, 12, 'f1'],
    ['TRAY', [10.3923, 6, -6, 10.3923, 800, 300], 32.004, 12, 'f1'], // rotated 30 degrees
    ['T-12', [10.3923, 6, -6, 10.3923, 830.6053, 317.67], 24.672, 12, 'f1'],
    ['UPS', [12, 0, 0, 12, 100, 500], 24.672, 12, 'f1'],
    ['A1', [12, 0, 0, 12, 400, 500], 14.676, 12, 'f1'], // far along the same line
    ['TRANS', [12, 0, 0, 12, 100, 450], 40.668, 12, 'f1'],
    ['FORMER', [12, 0, 0, 12, 141.268, 450], 51.996, 12, 'f1'], // kerning: +0.05 em
    ['GENER', [12, 0, 0, 12, 100, 420], 42.672, 12, 'f1'],
    ['ATOR', [12, 0, 0, 12, 142.072, 420], 33.336, 12, 'f1'], // kerning: -0.05 em
  ],
  2: [
    ['PANEL LP-7', [12, 0, 0, 12, 100, 700], 68.028, 12, 'f1', true],
    ['FEED', [12, 0, 0, 12, 100, 650], 32.004, 12, 'f1'],
    ['ER', [12, 0, 0, 12, 132.004, 650], 16.668, 12, 'f2'],
    ['', [12, 0, 0, 12, 100, 600], 0, 0, 'f1', true],
    ['MAIN', [12, 0, 0, 12, 100, 600], 30, 12, 'f1', true],
    ['SWITCHBOARD', [12, 0, 0, 12, 100, 586], 90, 12, 'f1', true],
    ['FEEDER LP-', [12, 0, 0, 12, 100, 550], 70.68, 12, 'f1', true],
    ['7A', [12, 0, 0, 12, 100, 536], 14.676, 12, 'f1'],
  ],
};
const STYLE = { fontFamily: 'sans-serif', ascent: 0.718, descent: -0.207, vertical: false };

class FixturePdf {
  constructor() { this.numPages = 2; }
  async getPage(n) {
    return { view: [0, 0, 1224, 792], async getTextContent() {
      return {
        items: PAGES[n].map(([str, transform, width, height, font, hasEOL = false]) => (
          { str, dir: 'ltr', transform, width, height, fontName: `g_d0_${font}`, hasEOL })),
        styles: { g_d0_f1: STYLE, g_d0_f2: STYLE },
      };
    } };
  }
}

state.documents = [{ id: 'find-split', pdfDoc: new FixturePdf(), currentPage: 1, textEdits: [], annotations: [] }];
state.activeDocumentIndex = 0;
state.search.sources = { tekst: true, annotaties: false };

// Each result as page, matched text and, per text item, the item and the
// characters of it the highlight covers (as find-bar.js computes them).
const find = async (query) => (await performSearch(query)).map((r) => [r.pageNum, r.matchText,
  r.items.map((i) => `${i.itemIndex}:${Math.max(0, r.startPos - i.startPos)}-${Math.min(i.str.length, r.endPos - i.startPos)}`).join(' ')]);

test('a phrase over two items on one line is found once, over both items', async () => {
  assert.deepEqual(await find('PANEL LP-7'), [[1, 'PANEL LP-7', '0:0-5 1:0-4'], [2, 'PANEL LP-7', '0:0-10']]);
  assert.deepEqual(await find('UPS A1'), [[1, 'UPS A1', '10:0-3 11:0-2']]);
  assert.deepEqual(await find('el lp'), [[1, 'EL LP', '0:3-5 1:0-2'], [2, 'EL LP', '0:3-8']]);
});

test('rotated text: the gap is read along the baseline', async () => {
  assert.deepEqual(await find('RISER R-2'), [[1, 'RISER R-2', '6:0-5 7:0-3']]);
  assert.deepEqual(await find('TRAY T-12'), [[1, 'TRAY T-12', '8:0-4 9:0-4']]);
});

test('a word in several runs is still found without a space', async () => {
  assert.deepEqual(await find('FEEDER'), [[1, 'FEEDER', '2:0-4 3:0-2'], [2, 'FEEDER', '1:0-4 2:0-2'], [2, 'FEEDER', '6:0-6']]);
  assert.deepEqual(await find('TRANSFORMER'), [[1, 'TRANSFORMER', '12:0-5 13:0-6']]);
  assert.deepEqual(await find('GENERATOR'), [[1, 'GENERATOR', '14:0-5 15:0-4']]);
  assert.deepEqual(await find('TRANS FORMER'), []);
  assert.deepEqual(await find('FEED ER'), []);
});

test('line ends read as PDF.js find reads them', async () => {
  // A line end is a space, with hasEOL (page 2) or a new baseline (page 1).
  assert.deepEqual(await find('MAIN SWITCHBOARD'), [[1, 'MAIN SWITCHBOARD', '4:0-4 5:0-11'], [2, 'MAIN SWITCHBOARD', '4:0-4 5:0-11']]);
  // After a dash the next line continues the word.
  assert.deepEqual(await find('LP-7A'), [[2, 'LP-7A', '6:7-10 7:0-2']]);
  // Runs on different lines or far apart no longer run together.
  assert.deepEqual(await find('PANELLP-7'), []);
  assert.deepEqual(await find('UPSA1'), []);
  assert.deepEqual(await find('SWITCHBOARDFEEDER'), []);
});

test('a highlight comes from the item it covers, not from where the item sits in the page text', async () => {
  // The separators between items move a hit's page-text offsets; the
  // highlight must stay where the matched characters are in their own item.
  const VIEW = [0, 0, 1224, 792];
  let moved = 0;
  for (const query of ['LP-7', 'SWITCHBOARD', 'ER', 'R-2', 'T-12', 'A1', 'FORMER', 'ATOR', '7A']) {
    const results = (await performSearch(query)).filter((r) => r.items.length === 1);
    assert.ok(results.length > 0, query);
    for (const r of results) {
      const item = r.items[0];
      const [str, transform, width, height] = PAGES[r.pageNum][item.itemIndex];
      const at = str.toLowerCase().indexOf(query.toLowerCase());
      assert.ok(at >= 0, `${query} in ${str}`);
      const expected = matchBoxInPageFrame(transform, width, height,
        at / str.length, (at + query.length) / str.length, VIEW);
      assert.deepEqual(resultHighlightBoxes(r, VIEW), [expected], `${query} on page ${r.pageNum}`);
      if (r.startPos !== at) moved++;
    }
  }
  assert.ok(moved > 0, 'some hits sit after other items in the page text');
});
