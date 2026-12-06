// Node has no DOMParser: a small reader for the XML that xfdf.js writes
// stands in for the tests that import an XFDF (elements, attributes, text).
import assert from 'node:assert/strict';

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

/** The document of `xml`: every attribute is written once per element. */
export function parseXml(xml) {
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

/** Puts the stand-in DOMParser in place. */
export function installXmlParser() {
  globalThis.DOMParser = class { parseFromString(xml) { return parseXml(xml); } };
}

/** The markup elements of an XFDF text: [{ tag, name, page (from 1), el }]. */
export function xfdfElements(xml) {
  const annots = parseXml(xml).querySelector('annots');
  return annots.children.map((el) => ({ tag: el.localName, name: el.getAttribute('name'),
    page: Number(el.getAttribute('page')) + 1, el }));
}
