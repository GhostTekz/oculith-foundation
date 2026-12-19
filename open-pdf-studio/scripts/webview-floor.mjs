// The oldest Android System WebView the app starts on, and what the bundle
// may use that is newer.
//
// The tablet app runs in the system's WebView, whatever version the tablet
// has. MainActivity.kt refuses to go on below WEBVIEW_FLOOR and says how to
// update. From the floor up every drawing has to open, so nothing in the
// bundle may need a feature that arrived later, unless
//   - js/core/standard-additions.js defines it (`defined`), or
//   - the place that uses it is listed here with the reason it is safe
//     (`allow`): its own definition travels with it, the use is behind a
//     check, or the loss is a tint and not a function.
// The bundler rewrites newer syntax for BUILD_TARGET, but it does not add
// functions, and it does not touch files it only copies (PDF.js's worker).
//
// webviewFloor() checks every file a build emits and fails the build on a
// listed feature that is neither defined nor allowed, so a dependency update
// cannot bring one in unseen. scripts/webview-floor.test.mjs checks the same
// on the installed PDF.js files and keeps this list, the definitions and the
// floor in MainActivity.kt in step.
//
// Versions: MDN browser-compat-data 8.1.11, WebView Android. Below the floor
// and therefore not listed: :has() and container queries (105), dvh units
// (108), structuredClone (98), Array.prototype.findLast (97), Object.hasOwn
// (93), top-level await in a module worker (89). Not detectable by name and
// not listed: the Iterator helpers (map, filter, take ... on an iterator,
// 122) and duplicate named groups in a regular expression (125).

/** Android System WebView (Chrome) major version the app starts on. */
export const WEBVIEW_FLOOR = 109;

/**
 * The bundler's target, written out: Vite's default today, never above the
 * floor. Syntax newer than this is rewritten in everything the bundler builds.
 */
export const BUILD_TARGET = Object.freeze(['chrome107', 'edge107', 'firefox104', 'safari16']);

// PDF.js as installed (unit test) and as emitted (the page chunk's module,
// the worker file the build copies).
const PDFJS = /pdfjs-dist\/legacy\/build\/pdf(?:\.worker)?\.mjs$|(?:^|\/)pdf\.worker-[\w-]+\.js$/;
// js/core/standard-additions.js: as a module of the page's chunk, as the file
// PDF.js's worker loads, and inside each of the app's own worker files.
const OWN_DEFINITIONS = /core\/standard-additions\.js$|(?:^|\/)standard-additions-[\w-]+\.js$|(?:^|\/)[\w.-]*-worker-[\w-]+\.js$/;
const pdfjsDefines = (modules) => ({ in: PDFJS, why: `PDF.js's legacy build defines it itself (${modules})`, coreJs: modules.split(', ') });

/**
 * Features newer than the floor. `pattern` finds a use in program text or in
 * CSS (comments, strings and url() are taken out of CSS first).
 */
export const NEWER_FEATURES = Object.freeze([
  // ── Functions ───────────────────────────────────────────────────────────
  { id: 'Promise.withResolvers', since: 119, kind: 'js', pattern: /\bPromise\.withResolvers\b/g, defined: 'Promise.withResolvers' },
  { id: 'ArrayBuffer.prototype.transferToFixedLength', since: 114, kind: 'js', pattern: /\.transferToFixedLength\(/g, defined: 'ArrayBuffer.prototype.transferToFixedLength' },
  { id: 'AbortSignal.any', since: 116, kind: 'js', pattern: /\bAbortSignal\.any\b/g, defined: 'AbortSignal.any' },
  { id: 'AbortSignal.timeout', since: 124, kind: 'js', pattern: /\bAbortSignal\.timeout\b/g },
  { id: 'Promise.try', since: 128, kind: 'js', pattern: /\bPromise\.try\b/g, allow: [pdfjsDefines('es.promise.try')] },
  { id: 'Array.fromAsync', since: 121, kind: 'js', pattern: /\bArray\.fromAsync\b/g },
  { id: 'Object.groupBy, Map.groupBy', since: 117, kind: 'js', pattern: /\b(?:Object|Map)\.groupBy\b/g },
  { id: 'Array.prototype.toSorted, toReversed, toSpliced', since: 110, kind: 'js', pattern: /\.to(?:Sorted|Reversed|Spliced)\(/g },
  { id: 'Array.prototype.with', since: 110, kind: 'js', pattern: /\.with\(/g,
    allow: [{ in: PDFJS, why: 'only inside PDF.js\'s own definition of TypedArray.prototype.with (es.typed-array.with), where it tests the web view', coreJs: ['es.typed-array.with'] }] },
  { id: 'String.prototype.isWellFormed, toWellFormed', since: 111, kind: 'js', pattern: /\.(?:isWellFormed|toWellFormed)\(/g },
  { id: 'a resizable ArrayBuffer', since: 111, kind: 'js', pattern: /\bmaxByteLength\b/g,
    allow: [{ in: PDFJS, why: 'only where PDF.js\'s own definitions test the web view, inside a try' },
      { in: OWN_DEFINITIONS, why: 'the definition of ArrayBuffer.prototype.transfer keeps a resizable buffer resizable; it reads maxByteLength only from a buffer that says it is resizable' }] },
  { id: 'the Set methods (isSubsetOf, isSupersetOf, isDisjointFrom, symmetricDifference)', since: 122, kind: 'js',
    pattern: /\.(?:isSubsetOf|isSupersetOf|isDisjointFrom|symmetricDifference)\(/g,
    allow: [pdfjsDefines('es.set.is-subset-of.v2, es.set.is-superset-of.v2, es.set.is-disjoint-from.v2, es.set.symmetric-difference.v2')] },
  { id: 'Set.prototype.union, intersection, difference', since: 122, kind: 'js', pattern: /(?<!\.\.)\.(?:union|intersection|difference)\(/g,
    allow: [pdfjsDefines('es.set.union.v2, es.set.intersection.v2, es.set.difference.v2'),
      { in: /annotations\/area-cutout\.js$/, why: 'polygon-clipping\'s own functions of these names, not a Set\'s' },
      { in: /annotations\/area-region\.js$/, why: 'polygon-clipping\'s own functions of these names, not a Set\'s' }] },
  { id: 'Map.prototype.getOrInsert, getOrInsertComputed', since: 145, kind: 'js', pattern: /\.getOrInsert(?:Computed)?\(/g,
    allow: [pdfjsDefines('es.map.get-or-insert, es.map.get-or-insert-computed, es.weak-map.get-or-insert, es.weak-map.get-or-insert-computed')] },
  { id: 'Math.sumPrecise', since: 147, kind: 'js', pattern: /\bMath\.sumPrecise\b/g, allow: [pdfjsDefines('es.math.sum-precise')] },
  { id: 'Uint8Array base64 and hex', since: 140, kind: 'js', pattern: /\bUint8Array\.from(?:Base64|Hex)\b|\.(?:toBase64|toHex|setFromBase64|setFromHex)\(/g,
    allow: [pdfjsDefines('es.uint8-array.from-base64, es.uint8-array.to-base64, es.uint8-array.to-hex, es.uint8-array.set-from-base64, es.uint8-array.set-from-hex')] },
  { id: 'JSON.rawJSON, JSON.isRawJSON', since: 114, kind: 'js', pattern: /\bJSON\.(?:rawJSON|isRawJSON)\b/g,
    allow: [{ in: PDFJS, why: 'only inside PDF.js\'s own definition of JSON.stringify (es.json.stringify), which defines both', coreJs: ['es.json.stringify'] }] },
  { id: 'URL.parse', since: 126, kind: 'js', pattern: /\bURL\.parse\b/g,
    allow: [pdfjsDefines('web.url.parse'),
      { in: /pdf\/loader\/own-markup-list\.js$|(?:^|\/)pdf-lib-worker-[\w-]+\.js$/, why: 'asked for first (typeof URL.parse); without it the page\'s markups are listed the other way' }] },
  { id: 'URL.canParse', since: 120, kind: 'js', pattern: /\bURL\.canParse\b/g },
  { id: 'Iterator.from, Iterator.concat', since: 122, kind: 'js', pattern: /\bIterator\.(?:from|concat|zip)\b/g },
  { id: 'Intl.DurationFormat', since: 129, kind: 'js', pattern: /\bIntl\.DurationFormat\b/g },
  { id: 'Intl.Locale getters (getTextInfo, getWeekInfo ...)', since: 130, kind: 'js',
    pattern: /\.get(?:TextInfo|WeekInfo|Calendars|Collations|HourCycles|NumberingSystems|TimeZones)\(/g,
    allow: [{ in: /node_modules\/i18next\//, why: 'i18next asks for getTextInfo first and falls back to its own list of right-to-left languages' }] },
  { id: 'RegExp.escape', since: 136, kind: 'js', pattern: /\bRegExp\.escape\b/g },
  { id: 'Error.isError', since: 134, kind: 'js', pattern: /\bError\.isError\b/g },
  { id: 'Float16Array, Math.f16round', since: 135, kind: 'js', pattern: /\bFloat16Array\b|\bMath\.f16round\b|\.[gs]etFloat16\(/g,
    allow: [{ in: PDFJS, why: 'PDF.js asks for it first (FeatureTest.isFloat16ArraySupported) and uses Float32Array without it' }] },
  { id: 'WebGPU (navigator.gpu)', since: 121, kind: 'js', pattern: /\bnavigator\??\.gpu\b/g,
    allow: [{ in: PDFJS, why: 'PDF.js asks for it first (globalThis.navigator?.gpu) and draws without it' }] },
  { id: 'the HTML Sanitizer', since: 146, kind: 'js', pattern: /\bSanitizer\b/g,
    allow: [{ in: PDFJS, why: 'PDF.js asks for it first (FeatureTest.isSanitizerSupported)' }] },
  { id: 'explicit resource management (DisposableStack, Symbol.dispose)', since: 125, kind: 'js',
    pattern: /\b(?:Async)?DisposableStack\b|\bSuppressedError\b|\bSymbol\.(?:dispose|asyncDispose)\b/g },
  { id: 'Temporal', since: 144, kind: 'js', pattern: /\bTemporal\.(?:Now|Instant|Duration|Plain\w+|ZonedDateTime)\b/g },
  { id: 'regular expression modifiers', since: 125, kind: 'js', pattern: /\(\?[ims]+(?:-[ims]+)?:|\(\?-[ims]+:/g },

  { id: 'color-mix() in a style written by the program', since: 111, kind: 'js', pattern: /\bcolor-mix\(/g,
    allow: [{ in: PDFJS, why: 'the background of PDF.js\'s own comment pop-up, which the app never builds: its form layer hands PDF.js form fields only' },
      { in: /solid\/components\/compare\/CompareView\.jsx$/, why: 'the tint of the batch row that is being compared: on 109 and 110 that row has no tint; a known limit' }] },

  // ── CSS ─────────────────────────────────────────────────────────────────
  { id: 'color-mix()', since: 111, kind: 'css', pattern: /\bcolor-mix\(/g,
    allow: [{ in: /\.css$/, why: 'tints only (hover, drop targets, borders): on 109 and 110 the declaration is dropped. A state with no other mark has a plain tint outside @supports (the test names them); a known limit for the rest' }] },
  { id: 'safe alignment', since: 115, kind: 'css', pattern: /\b(?:justify|align)-(?:content|items|self)\s*:\s*safe\b/g,
    allow: [{ in: /\.css$/, why: 'the navigation bar and the tablet strip: below 115 the row starts at its first item, which is what "safe" asks for when the row is too narrow' }] },
  { id: 'CSS nesting', since: 112, kind: 'css', pattern: /[{};]\s*&|&\s*[{:.>+~#[\w]/g },
  { id: 'text-wrap', since: 114, kind: 'css', pattern: /\btext-wrap(?:-style|-mode)?\s*:/g },
  { id: 'lab(), lch(), oklab(), oklch(), color()', since: 111, kind: 'css', pattern: /\b(?:lab|lch|oklab|oklch|color)\(/g },
  { id: 'relative colours', since: 119, kind: 'css', pattern: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*from\b/g },
  { id: 'light-dark()', since: 123, kind: 'css', pattern: /\blight-dark\(/g },
  { id: 'CSS math functions (round, mod, rem, sin ...)', since: 111, kind: 'css', pattern: /(?<![\w-])(?:round|mod|rem|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp)\(/g },
  { id: '@starting-style', since: 117, kind: 'css', pattern: /@starting-style\b/g },
  { id: '@scope', since: 118, kind: 'css', pattern: /@scope\b/g },
  { id: 'subgrid', since: 117, kind: 'css', pattern: /:\s*subgrid\b/g },
  { id: 'anchor positioning', since: 125, kind: 'css', pattern: /\b(?:anchor-name|position-anchor|position-area|position-try(?:-fallbacks)?)\s*:|@position-try\b|\banchor(?:-size)?\(/g },
  { id: 'scroll-driven animations', since: 115, kind: 'css', pattern: /\banimation-(?:timeline|range)\s*:|\b(?:scroll|view)-timeline(?:-name|-axis)?\s*:/g },
  { id: 'view transitions', since: 111, kind: 'css', pattern: /\bview-transition-name\s*:|::view-transition\b|@view-transition\b/g },
  { id: 'field-sizing, interpolate-size', since: 123, kind: 'css', pattern: /\b(?:field-sizing|interpolate-size)\s*:/g },
  { id: 'the popover pseudo-class', since: 114, kind: 'css', pattern: /:popover-open\b/g },
  { id: ':user-valid, :user-invalid', since: 119, kind: 'css', pattern: /:user-(?:valid|invalid)\b/g },
]);

/** CSS without what is not a declaration or selector: comments, strings, url(). */
export function cssProper(text) {
  return String(text)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/url\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)]*)\s*\)/g, 'url()')
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
}

/**
 * The listed features `text` uses.
 * @param {string} text program text or CSS
 * @param {'js'|'css'} kind
 * @returns {{ feature: object, count: number, excerpt: string }[]}
 */
export function findNewerFeatures(text, kind, features = NEWER_FEATURES) {
  const source = kind === 'css' ? cssProper(text) : String(text);
  const found = [];
  for (const feature of features) {
    if (feature.kind !== kind || feature.since <= WEBVIEW_FLOOR) continue;
    feature.pattern.lastIndex = 0;
    let count = 0;
    let excerpt = '';
    for (let m = feature.pattern.exec(source); m; m = feature.pattern.exec(source)) {
      if (!count) excerpt = source.slice(Math.max(0, m.index - 50), m.index + m[0].length + 40).replace(/\s+/g, ' ').trim();
      count += 1;
      if (m[0] === '') feature.pattern.lastIndex += 1;
    }
    if (count) found.push({ feature, count, excerpt });
  }
  return found;
}

/**
 * Why a use is in order: the name of its definition, the reason it is
 * allowed in one of `places`, or null when it is neither.
 * @param {object} feature an entry of NEWER_FEATURES
 * @param {string[]} places the file's name and, for a chunk, its modules
 * @param {string[]} definedNames the names js/core/standard-additions.js defines
 */
export function inOrder(feature, places, definedNames) {
  if (feature.defined && definedNames.includes(feature.defined)) return `defined: ${feature.defined}`;
  const spots = places.map((place) => String(place).replaceAll('\\', '/'));
  const allowed = (feature.allow || []).find((entry) => spots.some((place) => entry.in.test(place)));
  return allowed ? `allowed: ${allowed.why}` : null;
}

/**
 * Check one emitted or installed file.
 * @returns {string[]} one line per feature that is neither defined nor allowed
 */
export function floorProblems(text, kind, places, definedNames) {
  return findNewerFeatures(text, kind)
    .filter(({ feature }) => !inOrder(feature, places, definedNames))
    .map(({ feature, count, excerpt }) => `${places[0]}: ${feature.id} (Chrome ${feature.since}) is used ${count} time${count === 1 ? '' : 's'} `
      + `and the app starts on WebView ${WEBVIEW_FLOOR}: … ${excerpt} …`);
}

/**
 * Would the bundler rewrite `code` for the Chrome of BUILD_TARGET? Then it
 * holds syntax an older web view cannot read. For files a build copies as
 * they are. Unicode property escapes are left out: the bundler always
 * rewrites those, and Chrome has read them since 64.
 * @returns {Promise<string|null>} what was found, or null
 */
export async function newerSyntax(code, esbuild) {
  const chrome = BUILD_TARGET.filter((name) => name.startsWith('chrome'));
  const options = { loader: 'js', format: 'esm', legalComments: 'none', charset: 'utf8' };
  try {
    const kept = (await esbuild.transform(code, { ...options, target: 'esnext' })).code;
    const lowered = (await esbuild.transform(code, { ...options, target: chrome, supported: { 'regexp-unicode-property-escapes': true } })).code;
    if (kept === lowered) return null;
    const a = kept.split('\n');
    const b = lowered.split('\n');
    let line = 0;
    while (line < a.length && a[line] === b[line]) line += 1;
    return `syntax newer than ${chrome.join(', ')}: ${String(a[line] || '').trim().slice(0, 120)}`;
  } catch (error) {
    return `syntax the bundler cannot read for ${chrome.join(', ')}: ${String(error?.message || error).split('\n')[0]}`;
  }
}

/**
 * Vite plug-in: every program file and style sheet a build emits is checked
 * against NEWER_FEATURES, and the files it only copies also for newer
 * syntax. A use that is neither defined nor allowed fails the build.
 */
export function webviewFloor() {
  return {
    name: 'webview-floor',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const { STANDARD_ADDITIONS } = await import('../js/core/standard-additions.js');
        const definedNames = STANDARD_ADDITIONS.map((entry) => entry.name);
        const esbuild = await import('esbuild');
        const problems = [];
        const report = process.env.OCUDRAW_FLOOR_REPORT ? [] : null;
        const note = (text, kind, places) => {
          if (!report) return;
          for (const { feature, count } of findNewerFeatures(text, kind)) {
            report.push(`${places[0]}: ${feature.id} (${feature.since}) x${count}: ${inOrder(feature, places, definedNames) || 'NOT IN ORDER'}`);
          }
        };
        for (const item of Object.values(bundle)) {
          const name = item.fileName;
          if (item.type === 'chunk') {
            problems.push(...floorProblems(item.code, 'js', [name, ...(item.moduleIds || [])], definedNames));
            note(item.code, 'js', [name, ...(item.moduleIds || [])]);
          } else if (/\.(?:js|mjs)$/.test(name)) {
            const code = typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
            problems.push(...floorProblems(code, 'js', [name, ...(item.originalFileNames || [])], definedNames));
            note(code, 'js', [name, ...(item.originalFileNames || [])]);
            const syntax = await newerSyntax(code, esbuild);
            if (syntax) problems.push(`${name}: ${syntax}`);
          } else if (/\.css$/.test(name)) {
            const css = typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
            problems.push(...floorProblems(css, 'css', [name], definedNames));
            note(css, 'css', [name]);
          }
        }
        // OCUDRAW_FLOOR_REPORT=1: every listed feature the bundle uses, and why it is in order.
        if (report) console.log(`webview-floor: ${report.length} uses of listed features\n  ${report.join('\n  ')}`);
        if (problems.length) {
          this.error(`The bundle uses features newer than the oldest WebView the app starts on (scripts/webview-floor.mjs):\n  ${problems.join('\n  ')}\n`
            + 'Define the feature in js/core/standard-additions.js, or list the place in scripts/webview-floor.mjs with the reason it is safe.');
        }
      },
    },
  };
}
