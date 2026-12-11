// The workflow tool row shows its groups as common regions: each group on a
// faint shade with a hairline edge and a small radius (tokens only), the
// separators only a gap, and the row as tall as before (no captions).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../../styles/workflow-bar.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector) => {
  const m = css.match(new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`));
  return m ? m[2] : '';
};

test('a tool group is one faint region: shade, hairline, small radius', () => {
  const group = rule('.wf-group');
  assert.match(group, /background: var\(--ox-surface-2\);/);
  assert.match(group, /box-shadow: inset 0 0 0 1px var\(--ox-line\);/);
  assert.match(group, /border-radius: var\(--ox-r-sm\);/, 'the small Oculith radius, nothing rounder');
  assert.match(group, /padding: 1px;/);
});

test('the separator is only the gap between regions, and the row keeps its height', () => {
  assert.match(rule('.wf-sep'), /background: transparent;/);
  assert.match(rule('.wf-tools'), /height: 36px;/);
  assert.ok(!/wf-group-caption/.test(css), 'no captions under the groups');
});
