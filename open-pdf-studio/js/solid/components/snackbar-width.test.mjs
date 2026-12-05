// The snackbar stays clear of the tablet's tool strip.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./Snackbar.jsx', import.meta.url), 'utf8');
const fn = src.slice(src.indexOf('export function snackbarMaxWidth'), src.indexOf('export default function Snackbar'));
const { snackbarMaxWidth } = await import('data:text/javascript;base64,' + Buffer.from(fn, 'utf8').toString('base64'));

test('no strip: 640 dp at most, 16 dp from the window edges', () => {
  assert.equal(snackbarMaxWidth(1280), 640);
  assert.equal(snackbarMaxWidth(500), 468);
});

test('a strip at the side: the centred bar ends 16 dp before it', () => {
  // 800 dp upright with the 64 dp strip (80 with its padding): 800 - 2 * 96.
  assert.equal(snackbarMaxWidth(800, 80), 608);
  // Glove mode, 112 dp strip.
  assert.equal(snackbarMaxWidth(800, 112), 544);
  // Wide window: the cap decides.
  assert.equal(snackbarMaxWidth(1280, 224), 640);
});

test('the tablet layout sizes the actions by the touch target, glove mode included', () => {
  assert.match(src, /const target = tablet \? 'var\(--tt, 48px\)' : '48px';/);
  assert.match(src, /'min-height': touch \? target : '28px', 'min-width': touch \? target : '0'/);
  assert.match(src, /bottom: touch \? 'calc\(var\(--tt, 48px\) \+ 16px\)' : '46px'/);
});
