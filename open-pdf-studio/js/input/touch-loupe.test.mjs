import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loupePlace, LOUPE_SIZE, LOUPE_GAP, LOUPE_GAP_GLOVE } from './touch-loupe.js';

const S = 132;
const G = 48;
const screen = { width: 1280, height: 800 };

test('the loupe sits above the contact, a touch target clear of it, away from the writing hand', () => {
  assert.equal(LOUPE_SIZE, S);
  assert.equal(LOUPE_GAP, 48);
  const right = loupePlace(400, 500, { size: S, gap: G, ...screen });
  assert.deepEqual(right, { left: 400 - S * 0.4 - S / 2, top: 500 - G - S, where: 'above' });
  // Left-handed: shifted to the right instead.
  const left = loupePlace(400, 500, { size: S, gap: G, ...screen, hand: 'left' });
  assert.equal(left.left, 400 + S * 0.4 - S / 2);
  assert.equal(left.top, 500 - G - S);
});

test('at a side edge the shift flips to the other side; it stays on screen', () => {
  // Right-handed at the left edge: shifted right instead of off screen.
  assert.equal(loupePlace(20, 500, { size: S, gap: G, ...screen }).left, 20 + S * 0.4 - S / 2);
  // Left-handed at the right edge: shifted left.
  assert.equal(loupePlace(1200, 500, { size: S, gap: G, ...screen, hand: 'left' }).left, 1200 - S * 0.4 - S / 2);
  // In a corner too narrow either way it is clamped inside the window.
  const p = loupePlace(2, 500, { size: S, gap: G, ...screen });
  assert.equal(p.left, 4);
});

test('without room above it goes beside the contact, away from the hand, else the other side', () => {
  const p = loupePlace(600, 60, { size: S, gap: G, ...screen });
  assert.deepEqual(p, { left: 600 - G - S, top: 4, where: 'beside' });
  const lh = loupePlace(600, 60, { size: S, gap: G, ...screen, hand: 'left' });
  assert.equal(lh.left, 600 + G);
  // Top-left corner, right-handed: no room on the left, so on the right.
  assert.equal(loupePlace(50, 60, { size: S, gap: G, ...screen }).left, 50 + G);
  // Top-right corner, left-handed: on the left.
  assert.equal(loupePlace(1250, 60, { size: S, gap: G, ...screen, hand: 'left' }).left, 1250 - G - S);
});

test('the loupe never covers the contact and never leaves the window, in either orientation', () => {
  for (const [width, height] of [[1280, 800], [800, 1280]]) {
    for (const hand of ['right', 'left']) {
      for (const gap of [LOUPE_GAP, LOUPE_GAP_GLOVE]) {
        for (let x = 0; x <= width; x += 20) {
          for (let y = 0; y <= height; y += 20) {
            const p = loupePlace(x, y, { size: S, gap, width, height, hand });
            assert.ok(p.left >= 4 && p.left + S <= width - 4, `x in window ${x},${y}`);
            assert.ok(p.top >= 4 && p.top + S <= height - 4, `y in window ${x},${y}`);
            // The circle's edge stays at least the gap's worth from the contact
            // (beside or above), minus the clamp at a corner of the window.
            const cx = p.left + S / 2, cy = p.top + S / 2;
            const clear = Math.hypot(x - cx, y - cy) - S / 2;
            assert.ok(clear >= gap * 0.5, `${width}x${height} ${hand} gap ${gap} at ${x},${y}: ${clear.toFixed(1)} px clear`);
          }
        }
      }
    }
  }
});
