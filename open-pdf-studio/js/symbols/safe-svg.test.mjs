import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safeSvg } from './safe-svg.js';
import { NL_CATEGORIES } from '../solid/data/nlSymbolLibrary.js';

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';

test('the app\'s own symbols look the same', () => {
  const svgs = NL_CATEGORIES.flatMap((c) => c.symbols).map((s) => s.svg).filter((s) => typeof s === 'string');
  assert.ok(svgs.length > 20);
  const flat = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\s*\/>/g, '/>').replace(/'/g, '"').replace(/\s+/g, ' ').replace(/ >/g, '>');
  for (const svg of svgs) assert.equal(flat(safeSvg(svg)), flat(svg));
});

test('nothing in a symbol file can run in the page', () => {
  const hostile = [
    '<svg viewBox="0 0 64 64"><image href="x" onerror="run()"/></svg>',
    '<svg onload="run()"><path d="M0 0"/></svg>',
    '<svg\nONLOAD=run()><path d="M0 0"/></svg>',
    '<svg></svg><img src=x onerror="run()">',
    '<svg><script>run()</script><path d="M0 0"/></svg>',
    '<svg><script>run()',
    '<svg><foreignObject><iframe src="https://example.com"></iframe></foreignObject></svg>',
    '<svg><a href="javascript:run()"><text>x</text></a></svg>',
    '<svg><use href="https://example.com/x.svg#a"/></svg>',
    '<svg><image href="data:image/svg+xml,<svg onload=run()>"/></svg>',
    '<svg><set attributeName="onmouseover" to="run()"/></svg>',
    '<svg><path d="M0 0" title="a>b" onclick="run()"/></svg>',
    '<svg><title><img src=x onerror="run()"></title></svg>',
    '<svg><text>&lt;img src=x onerror=run()&gt;</text></svg>',
    '<svg><path fill="url(https://example.com/a)" style="background:u\\72l(//example.com)"/></svg>',
    '<svg><!-- --><path d="M0 0"/><!-- <img onerror="run()"> </svg>',
  ];
  for (const svg of hostile) {
    const safe = safeSvg(svg);
    const tags = safe.match(/<[^>]*>/g) || [];
    for (const tag of tags) assert.doesNotMatch(tag, /\son|<\/?(?:script|img|iframe|foreignObject|a|set)\b|https?:|javascript:|\/\/example/i, `${svg} gave ${safe}`);
    assert.equal((safe.match(/</g) || []).length, tags.length, 'every tag is whole');
  }
  assert.equal(safeSvg('<img src=x onerror="run()">'), '');
  assert.equal(safeSvg(null), '');
});

test('a drawing keeps its own pictures, gradients and text', () => {
  const svg = `<svg viewBox="0 0 64 64"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect fill="url(#g)" style="opacity:0.5"/><image href="${PIXEL}"/><use xlink:href="#g"/><text>A &amp; B</text></svg>`;
  assert.equal(safeSvg(svg), svg);
});

test('a drawing with its own style sheet is shown as a picture, where nothing runs', () => {
  const svg = '<svg viewBox="0 0 10 20"><style>.a{fill:red}</style><path class="a" onclick="run()" d="M0 0"/></svg>';
  const safe = safeSvg(svg);
  assert.match(safe, /^<svg [^>]*viewBox="0 0 10 20"><image x="0" y="0" width="10" height="20" href="data:image\/svg\+xml,[^"<>]*"\/><\/svg>$/);
});

test('every place that puts a symbol in the page goes through it', () => {
  for (const [file, count] of [['SymbolPalette.jsx', 3], ['dialogs/SysteemPaneelComponentDialog.jsx', 1], ['symbol-edit/SymbolTypeEditor.jsx', 1]]) {
    const source = readFileSync(new URL(`../solid/components/${file}`, import.meta.url), 'utf8');
    assert.equal((source.match(/safeSvg(?:Cached)?\(/g) || []).length, count, file);
    assert.doesNotMatch(source, /innerHTML=\{(?:sym\.svg|colorizeSvg|staticMarkup)/);
  }
});
