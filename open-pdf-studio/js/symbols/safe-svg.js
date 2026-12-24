// A symbol's SVG as it may be put in the page's markup (innerHTML).
//
// A symbol's drawing can come from a file someone else made: an .svg added
// to a symbol group, or an imported symbol group or catalogue. In the page's
// own markup its event handlers (onload, an image's onerror) would run as
// the app. Drawn through an <img> they do not, so only the previews that go
// through innerHTML need this.
//
// The text is read tag by tag and written again from what was read: only
// drawing elements, no handlers, no scripts or style sheets, and pictures
// and references only from within the symbol itself. Pure: no DOM.

const ELEMENTS = new Set(['svg', 'g', 'defs', 'symbol', 'use', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse',
  'text', 'tspan', 'image', 'title', 'desc', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'stop']);
const TAG = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[?!][^>]*(?:>|$)|<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const OWN_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]*$/i;

const escapeText = (text) => text.replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeValue = (text) => escapeText(text).replace(/"/g, '&quot;');

// Whether a value may stay: a reference (url(...)) only to a part of the
// symbol itself, and no escapes that would hide one.
function valueAllowed(name, value) {
  if (name === 'href' || name === 'xlink:href') return value.startsWith('#') || OWN_PICTURE.test(value);
  if (name === 'src') return false;
  if (/url\s*\(\s*(?!["']?#)/i.test(value)) return false;
  return !(name === 'style' ? /[\\&@]/ : /&#[^;]*;.*\(/s).test(value);
}

function attributes(text) {
  let out = '';
  for (const [, name, double, single] of text.matchAll(ATTRIBUTE)) {
    const value = double ?? single;
    const lower = name.toLowerCase();
    if (!lower.startsWith('on') && valueAllowed(lower, value)) out += ` ${name}="${escapeValue(value)}"`;
  }
  return out;
}

// A drawing that carries its own style sheet, as a picture: the sheet would
// change the app's own page, and without it the drawing loses its colours.
const asPicture = (text) => {
  const viewBox = /<svg\b[^>]*\sviewBox\s*=\s*["']([-\d.\se,+]+)["']/i.exec(text)?.[1] || '0 0 64 64';
  const [x, y, width, height] = viewBox.trim().split(/[\s,]+/);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}"><image x="${x}" y="${y}" width="${width}" height="${height}" href="data:image/svg+xml,${encodeURIComponent(text)}"/></svg>`;
};

/** The drawing in `svg` without anything that could run or be fetched; '' when it holds no svg element. */
export function safeSvg(svg) {
  const text = String(svg ?? '');
  if (/<style\b/i.test(text)) return asPicture(text);
  let out = '';
  const open = [];
  // Inside an element left out (a script, a style sheet): its depth.
  let skipped = [];
  let at = 0;
  const words = (part) => { if (open.length && !skipped.length) out += escapeText(part); };
  for (const m of text.matchAll(TAG)) {
    words(text.slice(at, m.index));
    at = m.index + m[0].length;
    const [, closing, name, rest] = m;
    if (!name) continue;
    const empty = !closing && /\/\s*$/.test(rest);
    if (skipped.length) {
      if (closing) { const i = skipped.lastIndexOf(name); if (i >= 0) skipped = skipped.slice(0, i); } else if (!empty) skipped.push(name);
      continue;
    }
    if (closing) {
      const i = open.lastIndexOf(name);
      if (i >= 0) while (open.length > i) out += `</${open.pop()}>`;
    } else if (!ELEMENTS.has(name) || (!open.length && name !== 'svg')) {
      if (!empty) skipped.push(name);
    } else {
      out += `<${name}${attributes(rest)}${empty ? '/' : ''}>`;
      if (!empty) open.push(name);
    }
  }
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

const seen = new Map();
/** safeSvg, remembered: a palette asks for the same few hundred drawings at every redraw. */
export function safeSvgCached(svg) {
  if (typeof svg !== 'string') return safeSvg(svg);
  let safe = seen.get(svg);
  if (safe === undefined) {
    safe = safeSvg(svg);
    if (seen.size >= 2000) seen.clear();
    seen.set(svg, safe);
  }
  return safe;
}
