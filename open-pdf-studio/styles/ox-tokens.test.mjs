// Contrast of the Oculith design tokens in both themes (WCAG 2.x formula).
// Text pairs need 4.5:1 (1.4.3); a control's edge, an active icon or state
// mark and the focus ring need 3:1 against the surface they sit on (1.4.11).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const css = fs.readFileSync(new URL('./ox-tokens.css', import.meta.url), 'utf8');

function block(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} block`);
  const body = css.slice(start, css.indexOf('\n}', start));
  const tokens = {};
  for (const m of body.matchAll(/(--ox-[\w-]+):\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
  return tokens;
}

const dark = block(':root');
const light = { ...dark, ...block(':root[data-theme="light"]') };

function rgba(value) {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const fn = value.match(/^rgba?\(([^)]+)\)$/);
  assert.ok(fn, `colour value ${value}`);
  const parts = fn[1].split(',').map(Number);
  return parts.length === 3 ? parts.concat(1) : parts;
}

const channel = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** Contrast of `fg` (alpha-composited) over the opaque surface `bg`. */
export function contrast(fg, bg) {
  const [r, g, b, a] = rgba(fg);
  const base = rgba(bg);
  const over = [r, g, b].map((v, i) => v * a + base[i] * (1 - a));
  const [x, y] = [luminance(over), luminance(base)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const SURFACES = ['--ox-bg', '--ox-surface-0', '--ox-surface-1', '--ox-surface-2', '--ox-surface-3', '--ox-surface-4', '--ox-chrome'];
// Muted text is for resting rows; a selected row (surface-4) uses text-2.
const RESTING = SURFACES.filter((s) => s !== '--ox-surface-4');

const TEXT = [
  ['--ox-text', SURFACES], ['--ox-text-2', SURFACES], ['--ox-text-3', RESTING],
  ['--ox-accent-fg', SURFACES], ['--ox-accent-ink', SURFACES],
  ['--ox-danger-ink', SURFACES], ['--ox-warn-ink', SURFACES], ['--ox-ok-ink', SURFACES],
  ['--ox-info-ink', SURFACES], ['--ox-serious-ink', SURFACES],
];
const NON_TEXT = [['--ox-accent-fg', SURFACES], ['--ox-focus', SURFACES], ['--ox-line-control', SURFACES], ['--ox-danger', SURFACES]];

for (const [name, theme] of [['dark', dark], ['light', light]]) {
  test(`${name}: text tokens reach 4.5:1 on the surfaces they are used on`, () => {
    const fails = [];
    for (const [fg, on] of TEXT) for (const bg of on) {
      const ratio = contrast(theme[fg], theme[bg]);
      if (ratio < 4.5) fails.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
    }
    assert.deepEqual(fails, []);
  });

  test(`${name}: control edges, state marks and focus reach 3:1`, () => {
    const fails = [];
    for (const [fg, on] of NON_TEXT) for (const bg of on) {
      const ratio = contrast(theme[fg], theme[bg]);
      if (ratio < 3) fails.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
    }
    assert.deepEqual(fails, []);
  });

  test(`${name}: the accent stays an accent and fills keep on-accent text readable`, () => {
    assert.equal(theme['--ox-accent'], '#ff7a00');
    assert.ok(contrast(theme['--ox-on-accent'], theme['--ox-accent']) >= 4.5);
  });
}
