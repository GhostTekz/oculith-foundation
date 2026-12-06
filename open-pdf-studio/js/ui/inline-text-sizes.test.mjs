// Text sizes set inline in the components follow the interface text size
// (text-scale.js). The stylesheet that scales the interface's text reaches
// the rules of the style sheets only; a size written on an element has to
// carry the factor itself: calc(Npx * var(--ui-text-scale, 1)). Without the
// variable (the desktop) the factor is 1.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const components = path.join(app, 'js/solid/components');

function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.(jsx|js)$/.test(name) && !/\.test\./.test(name)) out.push(full);
  }
  return out;
}

// A fixed px size written on an element: 'font-size': '12px', font-size:12px.
const FIXED = /(?:font-size|fontSize)['"]?\s*:\s*['"`]?\d+(?:\.\d+)?px/;

// Left fixed on purpose: glyphs used as icons, which keep the size of the
// box they are drawn in. [file, what is on the line]
const GLYPHS = [
  ['left-panel/panels/ThumbnailsPanel.jsx', "'font-size': '28px'"],       // the + of "insert a page"
  ['properties-panel/HatchPatternSection.jsx', "{'▾'}"],                  // a drop-down caret
  ['properties-panel/DimensionTypeSection.jsx', '▼</span>'],              // a drop-down caret
  ['compare/CompareView.jsx', 'width:22px; height:22px;'],                // a change type's letter in its 22 px badge
  ['compare/CompareView.jsx', 'width:16px; height:16px;'],                // the same in a 16 px badge
  ['compare/CompareView.jsx', '↓</span>'],                                // an arrow between two values
  ['dialogs/ParametricSymbolPicker.jsx', 'width:22px;height:20px;font-size:14px'], // the x of a close button
];

test('no component sets a fixed px text size inline, but for the listed glyphs', () => {
  const found = [];
  for (const file of sources(components)) {
    const rel = path.relative(components, file).split(path.sep).join('/');
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (!FIXED.test(line)) return;
      if (GLYPHS.some(([f, mark]) => f === rel && line.includes(mark))) return;
      found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(found, []);
});

test('every listed glyph is still there (the list does not outlive its lines)', () => {
  for (const [file, mark] of GLYPHS) {
    const lines = readFileSync(path.join(components, file), 'utf8').split('\n');
    assert.ok(lines.some((line) => line.includes(mark) && FIXED.test(line)), `${file}: ${mark}`);
  }
});

test('the scaled sizes use the interface factor with 1 as the desktop\'s value', () => {
  let scaled = 0;
  for (const file of sources(components)) {
    for (const m of readFileSync(file, 'utf8').matchAll(/calc\((\d+(?:\.\d+)?)px \* var\(--ui-text-scale(, 1)?\)\)/g)) {
      assert.equal(m[2], ', 1', `${path.basename(file)}: ${m[0]} needs the fallback 1`);
      scaled += 1;
    }
  }
  assert.ok(scaled >= 60, `${scaled} scaled sizes`);
});

test('text laid over the drawing keeps the page\'s size: its editors compute px from the zoom', () => {
  // These set the size from the markup's size and the zoom; the factor must not appear.
  for (const file of ['js/tools/text-editing.js', 'js/tools/text-edit-tool.js', 'js/solid/components/TextEditOverlay.jsx',
    'js/solid/components/PdfTextEditOverlay.jsx', 'js/text/text-layer.js']) {
    assert.doesNotMatch(readFileSync(path.join(app, file), 'utf8'), /--ui-text-scale/, file);
  }
  const scale = readFileSync(path.join(app, 'js/ui/text-scale.js'), 'utf8');
  assert.match(scale, /const DRAWING_TEXT = \/\\\.textLayer\\b\|\\\.annotationLayer\\b\|\\\.pdf-text-editor\\b\|\\\.inline-text-editor\\b\|\\\.pdf-tab-spacer\\b\/u;/);
});

test('the empty state\'s heading, sized by the window, follows the factor too', () => {
  assert.match(readFileSync(path.join(app, 'styles/layout.css'), 'utf8'), /font-size: calc\(clamp\(24px, 2\.5vw, 34px\) \* var\(--ui-text-scale, 1\)\);/);
  assert.match(readFileSync(path.join(app, 'styles/oculith-workspace.css'), 'utf8'), /font-size: calc\(clamp\(23px, 2\.4vw, 30px\) \* var\(--ui-text-scale, 1\)\);/);
});
