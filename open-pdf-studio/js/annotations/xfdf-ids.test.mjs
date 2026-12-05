// Markup ids through XFDF (durable-markup-id.js): the export names each
// markup by its id, an import into another drawing keeps those ids, and a
// repeat import into the same drawing adds nothing twice. Node has no
// DOMParser: a small reader for the XML the export writes stands in.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('./factory.js');
const { exportToXFDF, importFromXFDF } = await import('./xfdf.js');
const { validDurableMarkupId } = await import('./durable-markup-id.js');

const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Elements, attributes and text: enough of the DOM for xfdf.js. */
class El {
  constructor(name, attrs, parent) {
    this.localName = name; this.tagName = name; this.attrs = attrs; this.children = []; this.parent = parent; this.text = '';
  }
  getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  *descendants() { for (const c of this.children) { yield c; yield* c.descendants(); } }
  querySelectorAll(selector) {
    const tests = selector.split(',').map((s) => s.trim()).map((s) => {
      const m = /^([a-z]+)(?:\[([a-z-]+)\])?$/u.exec(s);
      return (el) => el.localName === m[1] && (!m[2] || el.getAttribute(m[2]) !== null);
    });
    return [...this.descendants()].filter((el) => tests.some((t) => t(el)));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function parseXml(xml) {
  const root = new El('#document', {}, null);
  let at = root;
  const tokens = xml.replace(/<\?xml[^>]*\?>/u, '').matchAll(/<(\/?)([a-z]+)((?:\s+[a-z:-]+="[^"]*")*)\s*(\/?)>|([^<]+)/gu);
  for (const [, close, name, attrText, selfClose, text] of tokens) {
    if (text !== undefined) { at.text += unescape(text); continue; }
    if (close) { at = at.parent; continue; }
    const attrs = {};
    for (const [, k, v] of (attrText || '').matchAll(/([a-z:-]+)="([^"]*)"/gu)) {
      assert.ok(!Object.hasOwn(attrs, k), `<${name}> writes ${k} once`);
      attrs[k] = unescape(v);
    }
    const el = new El(name, attrs, at);
    at.children.push(el);
    if (!selfClose) at = el;
  }
  return root;
}
globalThis.DOMParser = class { parseFromString(xml) { return parseXml(xml); } };

function openDrawing(annotations = []) {
  state.documents = [{ id: `xfdf-${Math.random()}`, filePath: 'C:/ids/a.pdf', fileName: 'a.pdf', pdfDoc: {}, currentPage: 1,
    annotations, selectedAnnotations: [], viewMode: 'single', undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

const base = { author: 'Site engineer', color: '#2563EB', strokeColor: '#2563EB' };
const pts = (...xy) => xy.map(([x, y]) => ({ x, y }));
/** Every kind XFDF carries, on pages 1 and 2. */
const markups = () => [
  createAnnotation({ ...base, page: 1, type: 'box', x: 10, y: 10, width: 40, height: 20, subject: 'box' }),
  createAnnotation({ ...base, page: 1, type: 'circle', x: 60, y: 10, width: 40, height: 20, subject: 'circle' }),
  createAnnotation({ ...base, page: 1, type: 'line', startX: 10, startY: 50, endX: 90, endY: 50, subject: 'line' }),
  createAnnotation({ ...base, page: 2, type: 'arrow', startX: 10, startY: 70, endX: 90, endY: 70, endHead: 'open', subject: 'arrow' }),
  createAnnotation({ ...base, page: 2, type: 'draw', path: [{ x: 1, y: 2 }, { x: 3, y: 4 }], subject: 'draw' }),
  createAnnotation({ ...base, page: 2, type: 'textbox', x: 10, y: 90, width: 80, height: 20, text: 'Text', subject: 'textbox',
    leaders: [{ id: 'l1', kneeX: 5, kneeY: 5, tipX: 1, tipY: 1, endStyle: 'arrow' }] }),
  createAnnotation({ ...base, page: 2, type: 'comment', x: 10, y: 120, width: 24, height: 24, text: 'Note', subject: 'note' }),
  createAnnotation({ ...base, page: 2, type: 'stamp', x: 10, y: 150, width: 60, height: 20, stampName: 'Approved', subject: 'stamp' }),
  createAnnotation({ ...base, page: 2, type: 'textHighlight', x: 10, y: 180, width: 60, height: 10, subject: 'highlight' }),
  createAnnotation({ ...base, page: 1, type: 'cloud', x: 100, y: 10, width: 60, height: 30, subject: 'cloud' }),
  createAnnotation({ ...base, page: 1, type: 'measureDistance', startX: 10, startY: 200, endX: 210, endY: 200, subject: 'length' }),
  createAnnotation({ ...base, page: 1, type: 'measureArea', points: pts([0, 0], [50, 0], [50, 40]), subject: 'area' }),
  createAnnotation({ ...base, page: 1, type: 'measurePerimeter', points: pts([0, 60], [50, 60], [50, 90]), subject: 'perimeter' }),
  createAnnotation({ ...base, page: 2, type: 'polyline', points: pts([5, 5], [25, 15], [45, 5]), subject: 'polyline' }),
  createAnnotation({ ...base, page: 2, type: 'polygon', points: pts([5, 30], [25, 50], [45, 30]), subject: 'polygon' }),
  createAnnotation({ ...base, page: 2, type: 'cloudPolyline', points: pts([60, 30], [90, 30], [90, 60]), subject: 'cloudPolyline' }),
  createAnnotation({ ...base, page: 2, type: 'filledArea', points: pts([60, 70], [90, 70], [90, 99]), fillColor: '#00AA00', subject: 'filledArea' }),
];

test('an XFDF export names every markup by its id; an import into another drawing keeps the ids, pages and types', () => {
  const source = markups();
  openDrawing(source);
  const xml = exportToXFDF();
  for (const m of source) assert.ok(xml.includes(`name="${m.id}"`), `${m.subject}: named by its id`);
  const target = openDrawing([]);
  importFromXFDF(xml);
  assert.equal(target.annotations.length, source.length);
  for (const m of source) {
    const back = target.annotations.find((a) => a.subject === m.subject);
    assert.equal(back?.id, m.id, `${m.subject}: id kept`);
    assert.equal(back?.page, m.page, `${m.subject}: on its page`);
    assert.equal(back?.type, m.type, `${m.subject}: its own type`);
    if (m.points) assert.equal(JSON.stringify(back.points), JSON.stringify(m.points), `${m.subject}: its points`);
  }
  assert.equal(target.annotations.find((a) => a.subject === 'textbox').leaders.length, 1, 'the leader found its text box');
  for (const name of ['length', 'area', 'perimeter']) {
    assert.ok(target.annotations.find((a) => a.subject === name).measureText, `${name}: measured where it landed`);
  }
});

test('a repeat import adds nothing twice: matched by id, else by a single /NM', () => {
  const count = markups().length;
  const drawing = openDrawing(markups());
  const xml = exportToXFDF();
  importFromXFDF(xml);
  assert.equal(drawing.annotations.length, count, 'the same import again: no copies');
  // An XFDF another program wrote from this PDF names markups by their /NM.
  const other = createAnnotation({ ...base, page: 1, type: 'box', x: 5, y: 5, width: 5, height: 5, subject: 'theirs', nm: 'ABCDEFGHIJKLMNOP' });
  drawing.annotations.push(other);
  importFromXFDF(`<?xml version="1.0"?><xfdf><annots><square page="0" rect="5,5,10,10" name="ABCDEFGHIJKLMNOP"><contents>theirs</contents></square></annots></xfdf>`);
  assert.equal(drawing.annotations.length, count + 1, 'found by its /NM');
  assert.equal(drawing.annotations.filter((a) => a.subject === 'theirs').length, 1);
});

test('two elements with one name, or a name that is no id: each gets its own valid id', () => {
  const drawing = openDrawing([]);
  importFromXFDF(`<?xml version="1.0"?><xfdf><annots>
    <square page="0" rect="0,0,10,10" name="same-1"><contents>a</contents></square>
    <square page="0" rect="0,0,20,20" name="same-1"><contents>b</contents></square>
    <square page="1" rect="0,0,30,30" name="{0A1B}"><contents>c</contents></square>
  </annots></xfdf>`);
  const ids = drawing.annotations.map((a) => a.id);
  assert.equal(ids.length, 3);
  assert.equal(ids[0], 'same-1', 'the first keeps the name');
  assert.equal(new Set(ids).size, 3, 'all unique');
  assert.ok(ids.every(validDurableMarkupId));
  assert.deepEqual(drawing.annotations.map((a) => a.page), [1, 1, 2], 'XFDF counts pages from 0');
});
