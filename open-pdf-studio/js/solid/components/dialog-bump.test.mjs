// A modal stays open until the user acts, and a press outside it is answered
// where the user can see (and on a tablet, feel) it (Dialog.jsx, dialogs.css).
// "Check the scale" (ScaleCheckDialog.jsx) closes only through its own
// buttons, its close button and Escape: no timer, no store write elsewhere.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const dialog = read('./Dialog.jsx');
const css = read('../../../styles/dialogs.css');

const fnBody = (src, name) => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${name} not closed`);
};

test('a press on the backdrop bumps the modal and never closes it', () => {
  const down = fnBody(dialog, 'onOverlayMouseDown');
  assert.match(down, /triggerBump\(\)/);
  assert.doesNotMatch(down, /onClose/);
  assert.doesNotMatch(fnBody(dialog, 'onOverlayDblClick'), /onClose/);
  // Only the close button and Escape on the topmost dialog call onClose.
  const calls = dialog.match(/props\.onClose\?\.\(\)/g) || [];
  assert.equal(calls.length, 2);
  assert.match(fnBody(dialog, 'onKeyDown'), /e\.key === 'Escape' && isTopmostDialog\(dialogRef, document\)[\s\S]*props\.onClose/);
});

test('the bump can be seen on the dark tablet theme: an accent ring and header', () => {
  const rule = (sel) => {
    const m = new RegExp(`${sel.replace(/[.>]/g, (c) => `\\${c}`).replace(/ /g, '\\s*')}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(m, `${sel} rule`);
    return m[1];
  };
  // Tokens only, and an accent ring around the whole window.
  assert.match(rule('.modal-dialog.bump'), /box-shadow:\s*0 0 0 [2-4]px var\(--ox-accent\), var\(--ox-shadow-3\)/);
  assert.match(rule('.modal-dialog.bump > .modal-header'), /background:\s*var\(--ox-accent-soft\)/);
  assert.doesNotMatch(css, /@keyframes modal-shadow-pulse|@keyframes modal-header-flash/);
});

test('the bump shows for half a second with reduced motion too: a timer, not the duration tokens', () => {
  // Reduced motion sets every --ox-dur-* to 0 ms (ox-tokens.css): a bump
  // timed by them or by an animation would never be seen.
  assert.match(read('../../../styles/ox-tokens.css'), /prefers-reduced-motion: reduce\)\s*\{\s*:root \{[^}]*--ox-dur-slow: 0ms/);
  const bumpCss = css.slice(css.indexOf('.modal-dialog.bump'), css.indexOf('/* ===== Per-Dialog Overrides'));
  assert.doesNotMatch(bumpCss, /animation|transition|--ox-dur/);
  assert.match(dialog, /export const BUMP_MS = 500;/);
  const bump = fnBody(dialog, 'triggerBump');
  assert.match(bump, /classList\.add\('bump'\)/);
  assert.match(bump, /clearTimeout\(bumpTimer\);\s*bumpTimer = setTimeout\(\(\) => dialogRef\?\.classList\.remove\('bump'\), BUMP_MS\);/);
  // An animation ending inside the dialog (a spinner) does not cut it short.
  assert.doesNotMatch(dialog, /onAnimationEnd/);
});

test('a tablet ticks on the bump (it has no alert sound); the desktop plays the sound', () => {
  const bump = fnBody(dialog, 'triggerBump');
  assert.match(bump, /if \(isMobile\(\)\) \{\s*import\('\.\.\/\.\.\/mobile\/field-bridge\.js'\)\.then\(\(m\) => m\.haptic\(\)\)/);
  assert.match(bump, /else if \(window\.__TAURI__\?\.core\?\.invoke\) \{\s*window\.__TAURI__\.core\.invoke\('play_alert_sound'\)/);
});

test('"Check the scale" closes only when the user acts on it', () => {
  const src = read('./dialogs/ScaleCheckDialog.jsx');
  // Its one close: Skip, the close button, Escape (onClose), Done and Pick.
  assert.equal((src.match(/closeDialog\('scaleCheck'\)/g) || []).length, 1);
  assert.match(src, /const close = \(\) => closeDialog\('scaleCheck'\);/);
  assert.match(src, /onClose=\{close\}/);
  assert.doesNotMatch(src, /setTimeout|setInterval|createEffect|onMount|addEventListener/);
  // Nothing else in the editor closes it.
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(js|jsx|ts)$/.test(name) && !name.endsWith('ScaleCheckDialog.jsx')
        && /closeDialog\(\s*['"]scaleCheck['"]/.test(readFileSync(path, 'utf8'))) offenders.push(path);
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});
