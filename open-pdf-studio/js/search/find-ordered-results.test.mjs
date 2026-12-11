// Find over page text and markup comments: the ordered results of a fixed
// two-page document, by source, page, markup id or text item, offsets and
// text. The markups are searched from the document's raw markup array.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { performSearch } = await import('./find-controller.js');

// Page text as PDF.js items: [text, x, y] in user space (y up).
const PAGES = {
  1: [['Valve V-7 opens', 20, 700], ['the valve list', 20, 650]],
  2: [['no match here', 20, 700], ['VALVE', 20, 600], ['V-7', 80, 600]],
};
class FakePdf {
  constructor() { this.numPages = 2; }
  async getPage(n) {
    const items = PAGES[n];
    return { view: [0, 0, 600, 800], async getTextContent() {
      return { items: items.map(([str, x, y]) => ({ str, transform: [10, 0, 0, 10, x, y], width: 50, height: 10 })) };
    } };
  }
}
const markup = (id, page, type, field, value, x, y) => ({ id, page, type, x, y, width: 80, height: 20, [field]: value });

function open(id) {
  state.documents = [{
    id, pdfDoc: new FakePdf(), currentPage: 1, textEdits: [],
    annotations: [
      markup('m-2b', 2, 'textbox', 'text', 'Check valve clearance', 40, 300),
      markup('m-1a', 1, 'callout', 'text', 'valve to valve', 300, 120),
      markup('m-2a', 2, 'stamp', 'stampText', 'REVIEWED', 40, 100),
      markup('m-1b', 1, 'box', 'text', 'valve', 40, 40), // a box's text is not searched
    ],
  }];
  state.activeDocumentIndex = 0;
  state.search.sources = { tekst: true, annotaties: true };
}

const key = (r) => [r.bron, r.pageNum, r.annotationId ?? (r.items || []).map((i) => i.itemIndex).join('+'), r.startPos, r.endPos, r.matchText].join('|');

test('ordered results across page text and markups, with repeated text', async () => {
  open('find-order');
  const got = (await performSearch('valve')).map(key);
  assert.deepEqual(got, [
    'text|1|0|0|5|Valve',
    'annotation|1|m-1a|0|5|valve',
    'annotation|1|m-1a|9|14|valve',
    'text|1|1|20|25|valve', // the line end between the items reads as a space: 15 + 1 + 4
    'text|2|1|14|19|VALVE',
    'annotation|2|m-2b|6|11|valve',
  ]);
});

test('match case, whole word, a markup-only hit and no hits', async () => {
  open('find-order-2');
  assert.deepEqual((await performSearch('VALVE', { matchCase: true })).map(key), ['text|2|1|14|19|VALVE']);
  assert.deepEqual((await performSearch('reviewed')).map(key), ['annotation|2|m-2a|0|8|REVIEWED']);
  assert.deepEqual((await performSearch('val', { wholeWord: true })).map(key), []);
  assert.deepEqual((await performSearch('zzqx')).map(key), []);
});
