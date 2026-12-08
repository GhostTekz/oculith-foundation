// The oldest Android System WebView the app starts on (scripts/webview-floor.mjs):
// the list of newer features finds what it names, the installed PDF.js and
// our own sources use none of them without a definition or a stated reason,
// and the floor is the same number in the app, the list and the bundler.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  BUILD_TARGET, NEWER_FEATURES, WEBVIEW_FLOOR, cssProper, findNewerFeatures, floorProblems, inOrder, newerSyntax, webviewFloor,
} from './webview-floor.mjs';
import { STANDARD_ADDITIONS } from '../js/core/standard-additions.js';

const app = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFile(path.join(app, file), 'utf8');
const DEFINED = STANDARD_ADDITIONS.map((entry) => entry.name);
const PDFJS_FILES = ['node_modules/pdfjs-dist/legacy/build/pdf.mjs', 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'];

// One use of each listed feature, as a dependency or our own code would write it.
const SAMPLES = {
  'Promise.withResolvers': 'const { promise, resolve } = Promise.withResolvers();',
  'ArrayBuffer.prototype.transferToFixedLength': 'return buffer.transferToFixedLength(offset);',
  'AbortSignal.any': 'const signal = AbortSignal.any([a, b]);',
  'AbortSignal.timeout': 'fetch(url, { signal: AbortSignal.timeout(500) });',
  'Promise.try': 'await Promise.try(run);',
  'Array.fromAsync': 'const all = await Array.fromAsync(stream);',
  'Object.groupBy, Map.groupBy': 'const bySheet = Object.groupBy(markups, (m) => m.page);',
  'Array.prototype.toSorted, toReversed, toSpliced': 'const ordered = rows.toSorted(byName);',
  'Array.prototype.with': 'const next = points.with(2, moved);',
  'String.prototype.isWellFormed, toWellFormed': 'if (!name.isWellFormed()) name = name.toWellFormed();',
  'a resizable ArrayBuffer': 'const buffer = new ArrayBuffer(16, { maxByteLength: 1024 });',
  'the Set methods (isSubsetOf, isSupersetOf, isDisjointFrom, symmetricDifference)': 'if (seen.isSubsetOf(wanted)) done();',
  'Set.prototype.union, intersection, difference': 'const both = this.shown.union(hidden);',
  'Map.prototype.getOrInsert, getOrInsertComputed': 'const list = byPage.getOrInsertComputed(page, () => []);',
  'Math.sumPrecise': 'const total = Math.sumPrecise(lengths);',
  'Uint8Array base64 and hex': 'const text = bytes.toBase64();',
  'JSON.rawJSON, JSON.isRawJSON': 'const big = JSON.rawJSON("12345678901234567890");',
  'URL.parse': 'const url = URL.parse(text);',
  'URL.canParse': 'if (URL.canParse(text)) open(text);',
  'Iterator.from, Iterator.concat': 'const it = Iterator.from(source);',
  'Intl.DurationFormat': 'new Intl.DurationFormat("en").format(d);',
  'Intl.Locale getters (getTextInfo, getWeekInfo ...)': 'const dir = locale.getTextInfo().direction;',
  'RegExp.escape': 'const re = new RegExp(RegExp.escape(term));',
  'Error.isError': 'if (Error.isError(reason)) throw reason;',
  'Float16Array, Math.f16round': 'const coords = new Float16Array(buffer);',
  'WebGPU (navigator.gpu)': 'const adapter = await navigator.gpu.requestAdapter();',
  'the HTML Sanitizer': 'el.setHTML(text, { sanitizer: new Sanitizer() });',
  'explicit resource management (DisposableStack, Symbol.dispose)': 'handle[Symbol.dispose]();',
  'Temporal': 'const now = Temporal.Now.instant();',
  'regular expression modifiers': 'const re = /(?i:abc)def/;',
  'color-mix() in a style written by the program': "row.style.background = 'color-mix(in srgb, red 20%, transparent)';",
  'color-mix()': '.row.selected { background: color-mix(in srgb, var(--accent) 16%, transparent); }',
  'safe alignment': '.bar { justify-content: safe center; }',
  'CSS nesting': '.card { color: red; &:hover { color: blue; } }',
  'text-wrap': 'h1 { text-wrap: balance; }',
  'lab(), lch(), oklab(), oklch(), color()': '.a { color: oklch(70% 0.1 200); }',
  'relative colours': '.a { color: rgb(from var(--c) r g b / 50%); }',
  'light-dark()': '.a { color: light-dark(#000, #fff); }',
  'CSS math functions (round, mod, rem, sin ...)': '.a { width: round(up, 10.5px, 1px); }',
  '@starting-style': '@starting-style { .a { opacity: 0; } }',
  '@scope': '@scope (.card) { img { border: 1px solid; } }',
  'subgrid': '.a { grid-template-columns: subgrid; }',
  'anchor positioning': '.tip { position-anchor: --btn; }',
  'scroll-driven animations': '.a { animation-timeline: scroll(); }',
  'view transitions': '.a { view-transition-name: sheet; }',
  'field-sizing, interpolate-size': 'textarea { field-sizing: content; }',
  'the popover pseudo-class': '.menu:popover-open { display: block; }',
  ':user-valid, :user-invalid': 'input:user-invalid { outline: 1px solid red; }',
};

test('the list names features newer than the floor, each with a use it finds', () => {
  const ids = NEWER_FEATURES.map((feature) => feature.id);
  assert.equal(new Set(ids).size, ids.length, 'no feature is listed twice');
  assert.deepEqual(Object.keys(SAMPLES).sort(), [...ids].sort(), 'one sample for every listed feature');
  for (const feature of NEWER_FEATURES) {
    assert.ok(feature.since > WEBVIEW_FLOOR, `${feature.id}: ${feature.since} is not newer than the floor`);
    assert.ok(feature.pattern.global, `${feature.id}: the pattern finds every use`);
    const found = findNewerFeatures(SAMPLES[feature.id], feature.kind).map((hit) => hit.feature.id);
    assert.ok(found.includes(feature.id), `${feature.id}: its sample is found`);
    for (const entry of feature.allow || []) assert.ok(entry.in instanceof RegExp && entry.why.length > 20, `${feature.id}: an allowed place says why`);
  }
});

test('what is not a use is not found', () => {
  const none = (text, kind) => assert.deepEqual(findNewerFeatures(text, kind).map((hit) => hit.feature.id), [], text);
  none('lines.push({ text, ...union(list), ocr: false });', 'js');
  none('const t = Promise.resolve(); const u = Promise.all([t]); const w = withResolvers;', 'js');
  none('const order = rows.slice().sort(byName).reverse(); const last = rows.findLast(Boolean); const c = structuredClone(a);', 'js');
  none('port.postMessage(data, { transfer: [buffer] }); if (Object.hasOwn(a, "b")) a.at(-1);', 'js');
  none('.a { color: rgb(0 0 0 / 50%); width: calc(100% - 2rem); height: 100dvh; background: url("a&b.svg"); }', 'css');
  none('.a:has(.b) { margin: 0 } @container (min-width: 400px) { .a { gap: 4px } } /* color-mix( &:hover text-wrap: */', 'css');
  none('.a::after { content: "& more"; } .b { background: url(data:image/svg+xml,%3Csvg%3E&%3C/svg%3E); }', 'css');
  none('.a { transition: transform 0.2s; transform: translate(10px) rotate(3deg); filter: blur(2px); margin: 1rem; }', 'css');
});

test('CSS is read without its comments, strings and url()', () => {
  assert.equal(cssProper('a{b:url( "x&y" )}/* & */c::after{content:\'&{\'}').replace(/\s+/g, ''), 'a{b:url()}c::after{content:""}');
});

test('a use is in order when it is defined or its place is allowed, and not otherwise', () => {
  const byId = (id) => NEWER_FEATURES.find((feature) => feature.id === id);
  assert.match(inOrder(byId('Promise.withResolvers'), ['assets/anything.js'], DEFINED), /^defined: /);
  assert.equal(inOrder(byId('Promise.withResolvers'), ['assets/anything.js'], []), null, 'not without its definition');
  assert.match(inOrder(byId('Promise.try'), ['assets/pdf.worker-DTrjDNvb.js'], DEFINED), /^allowed: PDF\.js/);
  assert.match(inOrder(byId('Promise.try'), ['assets/pdf-Dx.js', '/app/node_modules/pdfjs-dist/legacy/build/pdf.mjs'], DEFINED), /^allowed: /);
  assert.match(inOrder(byId('Promise.try'), ['assets\\pdf-Dx.js', 'C:\\app\\node_modules\\pdfjs-dist\\legacy\\build\\pdf.mjs'], DEFINED), /^allowed: /);
  assert.equal(inOrder(byId('Promise.try'), ['assets/main-Dx.js', '/app/js/main.js'], DEFINED), null, 'PDF.js\'s own definition does not cover our code');
  assert.equal(inOrder(byId('Array.fromAsync'), ['assets/pdf.worker-DTrjDNvb.js'], DEFINED), null);

  const lines = floorProblems('const all = await Array.fromAsync(pages); const s = rows.toSorted();', 'js', ['assets/main-Dx.js', '/app/js/main.js'], DEFINED);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^assets\/main-Dx\.js: Array\.fromAsync \(Chrome 121\) is used 1 time and the app starts on WebView 109: … .*Array\.fromAsync\(pages\)/);
  assert.deepEqual(floorProblems('const p = Promise.withResolvers(); b.transferToFixedLength(4); AbortSignal.any([s]);', 'js', ['assets/x.js'], DEFINED), []);
  assert.deepEqual(floorProblems('.a { text-wrap: balance } .b { color: color-mix(in srgb, red, blue) }', 'css', ['assets/index-Dx.css'], DEFINED)
    .map((line) => line.split(' (Chrome')[0]), ['assets/index-Dx.css: text-wrap']);
});

test('every definition the list relies on exists, and every definition is on the list', () => {
  for (const feature of NEWER_FEATURES) {
    if (feature.defined) assert.ok(DEFINED.includes(feature.defined), `${feature.id} names a definition that is not in standard-additions.js`);
  }
  // transfer and detached come with transferToFixedLength (one family, no use of their own to look for).
  const listed = new Set(NEWER_FEATURES.map((feature) => feature.defined).filter(Boolean));
  assert.deepEqual(DEFINED.filter((name) => !listed.has(name)), ['ArrayBuffer.prototype.transfer', 'ArrayBuffer.prototype.detached']);
  for (const entry of STANDARD_ADDITIONS) assert.ok(entry.since > WEBVIEW_FLOOR, `${entry.name} is needed at the floor`);
});

test('PDF.js as installed uses nothing newer than the floor without a definition or its own', async () => {
  for (const file of PDFJS_FILES) {
    const text = await read(file);
    assert.deepEqual(floorProblems(text, 'js', [file], DEFINED), [], file);
    // Where the reason is "PDF.js defines it itself": the definition is still in the file.
    for (const { feature } of findNewerFeatures(text, 'js')) {
      for (const entry of feature.allow || []) {
        if (!entry.in.test(file)) continue;
        for (const module of entry.coreJs || []) assert.ok(text.includes(`core-js/modules/${module}.js`), `${file}: ${feature.id} is allowed because of ${module}, which is gone`);
      }
    }
    // What we define ourselves, PDF.js still does not: with its own definition ours would be dead weight.
    assert.ok(!text.includes('core-js/modules/es.promise.with-resolvers.js') && !text.includes('core-js/modules/es.array-buffer.transfer'), file);
  }
});

test('PDF.js asks before it uses what it does not define', async () => {
  for (const file of PDFJS_FILES) {
    const lines = (await read(file)).split('\n');
    lines.forEach((line, i) => {
      if (/\bFloat16Array\b/.test(line)) {
        assert.match(`${lines[i - 1]}\n${line}`, /isFloat16ArraySupported/, `${file}:${i + 1} uses Float16Array without asking`);
      }
      if (/\bnavigator\.gpu\b/.test(line)) {
        assert.ok(lines.slice(Math.max(0, i - 12), i + 1).some((near) => /navigator\?\.gpu/.test(near)), `${file}:${i + 1} uses navigator.gpu without asking`);
      }
      if (/\bSanitizer\b/.test(line)) assert.match(line, /typeof Sanitizer !== "undefined"/, `${file}:${i + 1}`);
      if (/\bmaxByteLength\b/.test(line)) assert.match(lines.slice(Math.max(0, i - 6), i).join('\n'), /\btry \{/, `${file}:${i + 1} makes a resizable buffer outside a try`);
    });
  }
});

test('a state marked only by a color-mix() tint has a plain tint where color-mix() is not read', async () => {
  // The current hit in the Search panel and the selected row in the Spaces
  // panel have no other mark. The plain tint is a rule of its own and the
  // mixed one sits behind @supports: a plain line before the mixed one in the
  // same rule does not work, because a value with var() in it is found
  // unreadable only after the earlier line has been dropped.
  const { default: postcss } = await import('postcss');
  for (const [file, selector] of [['styles/panel-hosts.css', '.ws-search-row.current'], ['styles/spaces-panel.css', '.ws-spaces-row.selected']]) {
    const rules = [];
    postcss.parse(await read(file)).walkRules((rule) => { if (rule.selector === selector) rules.push(rule); });
    const background = (rule) => rule.nodes.filter((n) => n.type === 'decl' && n.prop === 'background').map((n) => n.value);
    const plain = rules.filter((rule) => rule.parent.type === 'root');
    const mixed = rules.filter((rule) => rule.parent.type === 'atrule' && rule.parent.name === 'supports');
    assert.equal(plain.length, 1, `${file}: one plain rule for ${selector}`);
    assert.equal(mixed.length, 1, `${file}: one rule for ${selector} behind @supports`);
    assert.deepEqual(background(plain[0]), ['var(--theme-accent-soft)'], `${file}: the plain tint`);
    assert.match(mixed[0].parent.params, /^\(color:\s*color-mix\(/, `${file}: the mixed tint only where color-mix() is read`);
    assert.match(background(mixed[0]).join(), /^color-mix\(/);
    assert.ok(plain[0].source.start.line < mixed[0].source.start.line, `${file}: the mixed tint comes after the plain one and wins where it is read`);
  }
});

async function sources(dir, found = []) {
  for (const entry of await readdir(path.join(app, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (entry.name !== 'fixtures' && entry.name !== 'node_modules') await sources(file, found); }
    else if (/\.(?:js|jsx|ts|tsx|mjs|css)$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(file);
  }
  return found;
}
// Program text without its whole-line and block comments (they may name a feature).
const uncommented = (text) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, '');

test('our own program files and style sheets use nothing newer than the floor without a definition or a reason', async () => {
  const files = [...await sources('js'), ...await sources('public/js'), ...await sources('styles'), 'styles.css'];
  assert.ok(files.length > 1000, 'the sources were found');
  const problems = [];
  const tinted = [];
  for (const file of files) {
    const css = file.endsWith('.css');
    const text = await read(file);
    problems.push(...floorProblems(css ? text : uncommented(text), css ? 'css' : 'js', [file], DEFINED));
    if (css && /\bcolor-mix\(/.test(cssProper(text))) tinted.push(file);
  }
  assert.deepEqual(problems, []);
  // color-mix() is let through as a tint that WebView 109 and 110 drop. A new
  // file that uses it: look at that state without the tint first (or give the
  // declaration a plain colour before it), then add the file here.
  assert.deepEqual(tinted.sort(), [
    'styles/dialogs.css', 'styles/document-tabs.css', 'styles/layout.css', 'styles/oculith-workspace.css', 'styles/ox-tokens.css',
    'styles/panel-hosts.css', 'styles/spaces-panel.css', 'styles/status-bar.css', 'styles/themes.css', 'styles/tool-set-sharing.css',
    'styles/visual-search.css',
  ]);
});

test('the files a build copies as they are hold no syntax newer than the build target', async () => {
  const esbuild = await import('esbuild');
  const copied = [PDFJS_FILES[1], 'js/pdf/pdfjs-worker-shim.js', 'js/core/standard-additions.js',
    ...(await readdir(path.join(app, 'public/js'))).filter((name) => name.endsWith('.js')).map((name) => `public/js/${name}`)];
  for (const file of copied) assert.equal(await newerSyntax(await read(file), esbuild), null, file);
  // And it does find such syntax.
  assert.match(await newerSyntax('export const re = /[\\p{L}--[a-z]]/v;', esbuild), /^syntax newer than chrome107/);
  assert.match(await newerSyntax('{ using file = open(); use(file); }', esbuild), /^syntax /);
  assert.match(await newerSyntax('import data from "./data.json" with { type: "json" }; export default data;', esbuild), /^syntax /);
  assert.equal(await newerSyntax('export const re = /\\p{Cc}/u; const a = b?.c ?? (await d);', esbuild), null);
});

test('the floor is one number: the app, the list and the bundler agree', async () => {
  const activity = await read('src-tauri/gen/android/app/src/main/java/com/ghosttekz/ocudraw/community/MainActivity.kt');
  assert.equal(Number(activity.match(/const val MIN_WEBVIEW_MAJOR = (\d+)/)?.[1]), WEBVIEW_FLOOR, 'MainActivity.kt names the same floor');
  const chrome = BUILD_TARGET.filter((name) => name.startsWith('chrome')).map((name) => Number(name.slice(6)));
  assert.equal(chrome.length, 1);
  assert.ok(chrome[0] <= WEBVIEW_FLOOR, 'the bundler rewrites syntax for a Chrome no newer than the floor');

  const { default: config } = await import('../vite.config.js');
  assert.deepEqual(config.build.target, [...BUILD_TARGET], 'the build target is written out in vite.config.js');
  assert.ok(config.plugins.flat().some((plugin) => plugin?.name === 'webview-floor'), 'every build is checked');
  assert.equal(config.build.cssTarget, undefined, 'style sheets are rewritten for the same target');
});

test('a build with a newer feature in it fails, and says where', async () => {
  const plugin = webviewFloor();
  const run = (bundle) => new Promise((resolve) => {
    const context = { error(message) { resolve(String(message)); throw new Error('stopped'); } };
    plugin.generateBundle.handler.call(context, {}, bundle).then(() => resolve(null), () => {});
  });
  const fine = {
    'assets/pdf-Dx.js': { type: 'chunk', fileName: 'assets/pdf-Dx.js', code: 'const c=Promise.withResolvers();Promise.try(f);', moduleIds: ['/app/node_modules/pdfjs-dist/legacy/build/pdf.mjs'] },
    'assets/pdf.worker-Dy.js': { type: 'asset', fileName: 'assets/pdf.worker-Dy.js', source: 'buffer.transferToFixedLength(4);' },
    'assets/index-Dz.css': { type: 'asset', fileName: 'assets/index-Dz.css', source: new TextEncoder().encode('.a{color:color-mix(in srgb,red,blue)}') },
    'assets/logo-Dq.svg': { type: 'asset', fileName: 'assets/logo-Dq.svg', source: '<svg>Array.fromAsync(</svg>' },
  };
  assert.equal(await run(fine), null);

  const message = await run({
    ...fine,
    'assets/main-Da.js': { type: 'chunk', fileName: 'assets/main-Da.js', code: 'const g=Object.groupBy(m,f);', moduleIds: ['/app/js/main.js'] },
    'assets/lib.worker-Db.js': { type: 'asset', fileName: 'assets/lib.worker-Db.js', source: 'export const re=/[\\p{L}--[a-z]]/v;' },
    'assets/more-Dc.css': { type: 'asset', fileName: 'assets/more-Dc.css', source: '.a{text-wrap:balance}' },
  });
  assert.match(message, /assets\/main-Da\.js: Object\.groupBy, Map\.groupBy \(Chrome 117\) is used 1 time/);
  assert.match(message, /assets\/lib\.worker-Db\.js: syntax newer than chrome107/);
  assert.match(message, /assets\/more-Dc\.css: text-wrap \(Chrome 114\)/);
  assert.doesNotMatch(message, /pdf-Dx|pdf\.worker-Dy|index-Dz|logo-Dq/);
});
