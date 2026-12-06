// One colour swatch on a tablet (TabletSwatch.jsx): the selection bar's
// colour menu, the tool options' palette and the text entry bar draw the
// same component at the same size.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const USERS = ['./SelectionBar.jsx', './TabletOptionFields.jsx', './TextEntryBar.jsx'];

test('the three places a finger picks a colour use the one swatch', () => {
  for (const file of USERS) {
    const src = read(file);
    assert.match(src, /import \{[^}]*\bSwatch\b[^}]*\} from '\.\/TabletSwatch\.jsx';/, `${file} imports the swatch`);
    assert.match(src, /<Swatch\b/, `${file} draws it`);
    assert.doesNotMatch(src, /class="(tablet-swatch|tablet-swatch-chip|text-entry-swatch|tsb-color|tablet-opt-chip)\b/,
      `${file} has no swatch markup of its own`);
  }
});

test('the swatch is one touch target with the colour 4 dp inside it', () => {
  const css = read('../../../../styles/tablet.css');
  const rule = css.match(/html\.tablet-ui \.tablet-swatch \{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /width: var\(--tt\);/);
  assert.match(rule, /height: var\(--tt\);/);
  assert.match(rule, /padding: 4px;/);
  assert.equal(css.match(/html\.tablet-ui \.tablet-swatch \{/g).length, 1, 'one size, set once');
  // --tt is 48 dp, 80 dp in glove mode.
  assert.match(css, /--tt: var\(--touch-target, 48px\);/);
});

test('no second swatch is styled anywhere on the tablet', () => {
  for (const file of ['../../../../styles/tablet.css', '../../../../styles/text-entry.css']) {
    const css = read(file);
    assert.doesNotMatch(css, /\.tsb-swatch\b[^{,]*\{|\.tsb-swatch > span|\.text-entry-swatch|\.tsb-color\b|\.tablet-opt-chip\b/, file);
  }
  // The bar's quick colours and the palette lay the same targets side by side.
  const css = read('../../../../styles/tablet.css');
  assert.match(css, /html\.tablet-ui \.tsb-menu \.tsb-swatches \{\s*gap: 0;\s*\}/);
  assert.match(read('../../../../styles/text-entry.css'), /html\.tablet-ui \.text-entry-colors \{[^}]*gap: 0;/);
});

test('the colour in use is the same chip on the selection bar and in the tool options', () => {
  assert.match(read('./SelectionBar.jsx'), /<SwatchChip color=\{currentColor\(\)\}/);
  assert.match(read('./TabletOptionFields.jsx'), /<SwatchChip color=\{props\.color\} kind=\{chipKind\(\)\} \/>/);
  const css = read('../../../../styles/tablet.css');
  assert.equal(css.match(/html\.tablet-ui \.tablet-chip \{/g).length, 1);
});

test('the selectors the device steps use are still there', () => {
  assert.match(read('./SelectionBar.jsx'), /<Swatch class="tsb-swatch" role="menuitemradio"/);
  assert.match(read('./TextEntryBar.jsx'), /<Swatch class="text-entry-color" tabIndex=\{-1\} data-entry="color"/);
  const swatch = read('./TabletSwatch.jsx');
  assert.match(swatch, /class=\{`tablet-swatch\$\{/);
  assert.match(swatch, /data-color=\{own\.color\}/);
});

test('the Properties pane\'s palette has the swatch\'s look: 48 dp targets side by side, the colour 4 dp inside', () => {
  const css = read('../../../../styles/tablet.css');
  const rule = css.match(/html\.tablet-ui \.tpp-pane \.color-palette \.color-swatch \{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /width: 48px !important;/);
  assert.match(rule, /height: 48px !important;/);
  assert.match(rule, /border: 4px solid transparent !important;/);
  assert.match(rule, /background-clip: padding-box;/);
  assert.match(css, /html\.tablet-ui \.tpp-pane \.color-palette \{[^}]*gap: 0 !important;/);
  assert.match(css, /html\.tablet-ui \.tpp-pane \.color-palette \.color-column \{[^}]*gap: 0 !important;/);
});
