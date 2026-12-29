// A search through a set of several hundred sheets: the first hit is given
// at once, a slow, hanging, unreadable or empty sheet does not hold up the
// others and is named, what was read stays for the next search, and the
// marks and hits come from the text as it is drawn.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url, { data: { stubs: ['/js/pdf/loader.js'] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { executeProgressiveSearch, performSearch } = await import('./find-controller.js');
const { buildPageText } = await import('./page-text.js');
const { resultHighlightBoxes } = await import('./match-rect.js');
console.warn = () => {};

const item = (str, x = 20, y = 700, width = str.length * 6) => ({ str, transform: [10, 0, 0, 10, x, y], width, height: 10 });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// `special`: page -> function giving its items (a promise that hangs or fails).
class Sheets {
  constructor(numPages, special = {}) { this.numPages = numPages; this.special = special; this.reads = []; this.atOnce = 0; this.most = 0; }
  async getPage(n) {
    return { view: [0, 0, 600, 800], getTextContent: async () => {
      this.reads.push(n);
      this.most = Math.max(this.most, ++this.atOnce);
      try {
        await pause(0);
        const items = this.special[n] ? await this.special[n]() : [item(`SHEET ${n} FEEDER`)];
        return { items };
      } finally { this.atOnce--; }
    } };
  }
}

let ids = 0;
function open(pdfDoc, extra = {}) {
  state.documents = [{ id: `progressive-${++ids}`, pdfDoc, currentPage: 1, textEdits: [], annotations: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.search.sources = { tekst: true, annotaties: true };
  return state.documents[0];
}

const FAST = { slowMs: 30, giveUpMs: 80, publishMs: 0 };
function search(query, options = FAST) {
  state.search.query = query;
  const updates = [];
  let cancel;
  const done = new Promise((resolve) => {
    cancel = executeProgressiveSearch((u) => { updates.push(u); if (u.done) resolve(u); }, options);
  });
  return { updates, done, cancel };
}

test('551 sheets: the first hit comes at once, the rest follows in page order', async () => {
  const pdf = new Sheets(551, { 3: async () => [item('HAC-1 DETAIL')], 540: async () => [item('SEE HAC')] });
  open(pdf);
  const run = search('HAC');
  const last = await run.done;
  const jump = run.updates.find((u) => u.first);
  assert.equal(jump.first.pageNum, 3);
  assert.ok(jump.searched < 20, `the hit on sheet 3 was given after ${jump.searched} sheets`);
  assert.equal(jump.done, false);
  assert.deepEqual(last.results.map((r) => [r.pageNum, r.index]), [[3, 0], [540, 1]]);
  assert.deepEqual([last.searched, last.total, last.unread], [551, 551, []]);
  assert.ok(pdf.most > 1 && pdf.most <= 3, `${pdf.most} sheets read at once`);
});

test('the search starts at the sheet on screen and goes on from the front of the set', async () => {
  const hit = async () => [item('HAC')];
  open(new Sheets(60, { 5: hit, 48: hit }), { currentPage: 40 });
  const last = await search('HAC').done;
  assert.equal(last.first.pageNum, 48);
  assert.deepEqual(last.results.map((r) => r.pageNum), [5, 48], 'listed in page order');
});

test('a slow sheet does not hold up the others, and its hits join', async () => {
  let release;
  const slow = new Promise((r) => { release = r; });
  open(new Sheets(200, { 2: async () => { await slow; return [item('HAC ON A DENSE SHEET')]; }, 90: async () => [item('HAC')] }));
  const run = search('HAC', { ...FAST, giveUpMs: 5000 });
  while (!run.updates.some((u) => u.searched === 199)) await pause(5);
  assert.equal(run.updates.find((u) => u.first).first.pageNum, 90, 'gone to while sheet 2 is still read');
  release();
  const last = await run.done;
  assert.deepEqual(last.results.map((r) => r.pageNum), [2, 90]);
  assert.equal(last.first.pageNum, 90, 'the hit gone to stays the one gone to');
  assert.deepEqual(last.unread, []);
});

test('a sheet that hangs, one that cannot be read and one without text are named', async () => {
  open(new Sheets(40, {
    4: () => new Promise(() => {}),
    7: async () => { throw new Error('bad stream'); },
    9: async () => [],
    11: async () => [item('  ')],
    30: async () => [item('HAC')],
  }));
  const last = await search('HAC').done;
  assert.deepEqual(last.unread, [
    { page: 4, reason: 'failed' }, { page: 7, reason: 'failed' }, { page: 9, reason: 'empty' }, { page: 11, reason: 'empty' },
  ]);
  assert.deepEqual(last.results.map((r) => r.pageNum), [30]);
  assert.equal(last.searched, 40);
});

test('text read by a search that was cut off is not read again', async () => {
  const pdf = new Sheets(120);
  open(pdf);
  const cut = search('F');
  while (!cut.updates.some((u) => u.searched >= 50)) await pause(0);
  cut.cancel();
  const after = cut.updates.length;
  const last = await search('FEEDER').done;
  assert.equal(last.results.length, 120);
  assert.equal(new Set(pdf.reads).size, pdf.reads.length, 'every sheet once');
  await search('SHEET 7').done;
  assert.equal(pdf.reads.length, 120);
  assert.equal(cut.updates.length, after, 'the search cut off says nothing more');
});

test('markups are searched after the text, with the sheets they are on', async () => {
  const doc = open(new Sheets(12, { 2: async () => [item('HAC')] }), {
    _annotationPagesReady: new Set([1, 2, 3]),
    annotations: [
      { id: 'a', type: 'textbox', page: 3, x: 5, y: 5, text: 'check the HAC here' },
      { id: 'b', type: 'textbox', page: 11, x: 5, y: 5, text: 'HAC' },
    ],
  });
  assert.ok(doc);
  const run = search('HAC');
  const last = await run.done;
  assert.deepEqual(last.results.map((r) => [r.pageNum, r.bron]), [[2, 'text'], [3, 'annotation'], [11, 'annotation']]);
  assert.deepEqual(last.markups, { read: 9, total: 9 });
  assert.deepEqual(last.results[1].context, { before: 'check the ', match: 'HAC', after: ' here' });
});

test('letters of separate texts are not one word', async () => {
  const pages = {
    1: [item('EACH', 300), item('AC', 100)], // the next cell to the left, on the same line
    2: [item('EACH', 300), item('AC', 324, 706)], // where the first ends, but off its line
    3: [item('EACH', 300), { ...item('AC', 324), transform: [0, 10, -10, 0, 324, 700] }], // turned
    4: [item('H', 300, 700, 6), item('AC', 306)], // one word in two runs
    5: [item('THE SHACKLE')],
  };
  open(new Sheets(5, Object.fromEntries(Object.entries(pages).map(([n, items]) => [n, async () => items]))));
  assert.deepEqual((await performSearch('HAC')).map((r) => r.pageNum), [4, 5]);
  assert.deepEqual((await performSearch('HAC', { wholeWord: true })).map((r) => r.pageNum), [4]);
});

test('a mark in a long line is placed by the letters as drawn, not by an estimate', () => {
  // Narrow letters before the word, wide ones after it.
  const str = 'ill HAC CHECK WWW';
  const widths = [...str].map((c) => (/[il ]/.test(c) ? 2 : 9));
  const charX = widths.map((_, i) => widths.slice(0, i).reduce((a, b) => a + b, 0));
  const width = widths.reduce((a, b) => a + b, 0);
  const view = [0, 0, 600, 800];
  const box = (extra) => {
    const page = buildPageText(1, view, [{ ...item(str, 100, 700, width), ...extra }]);
    const start = page.text.indexOf('HAC');
    return resultHighlightBoxes({ startPos: start, endPos: start + 3, items: page.itemsBetween(start, start + 3) }, view)[0];
  };
  const exact = box({ charX });
  assert.ok(Math.abs(exact.x - (100 + 8)) < 0.01 && Math.abs(exact.w - 27) < 0.01, JSON.stringify(exact));
  assert.ok(box({}).x - exact.x > 9, 'the estimate alone is more than a letter off');
});

test('the words around a hit are those of its own line', () => {
  const page = buildPageText(1, [0, 0, 600, 800], [
    item('GENERAL NOTES', 20, 740), item('PROVIDE A', 20, 700), item('HAC-1', 80, 700), item('PER DETAIL', 116, 700), item('SCALE', 500, 700),
  ]);
  const at = page.text.indexOf('HAC');
  assert.deepEqual(page.around(at, at + 3), { before: 'PROVIDE A ', match: 'HAC', after: '-1 PER DETAIL' });
});
