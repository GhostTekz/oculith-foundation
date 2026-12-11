import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPenButton, PEN_BUTTON_CLICK_MS } from './pen-button.js';

function setup(tool = 'line') {
  let t = 0;
  const s = { tool };
  const b = createPenButton({ getTool: () => s.tool, setTool: (x) => { s.tool = x; }, now: () => t });
  return { b, s, wait: (ms) => { t += ms; } };
}

test('a held button erases while held and gives the tool back', () => {
  const { b, s, wait } = setup();
  b.button(true);
  assert.equal(s.tool, 'eraser');
  wait(PEN_BUTTON_CLICK_MS + 100);
  b.button(false);
  assert.equal(s.tool, 'line');
});

test('a stroke with the button down is a hold, however short', () => {
  const { b, s, wait } = setup();
  b.button(true);
  b.stroke();
  wait(50);
  b.button(false);
  assert.equal(s.tool, 'line');
});

test('a click keeps the eraser; the next click goes back', () => {
  const { b, s, wait } = setup('rectangle');
  b.button(true); wait(80); b.button(false);
  assert.equal(s.tool, 'eraser');
  wait(1000);
  b.button(true); wait(80); b.button(false);
  assert.equal(s.tool, 'rectangle');
});

test('a repeated down (key repeat) changes nothing more', () => {
  const { b, s, wait } = setup();
  b.button(true); b.button(true); b.button(true);
  wait(600);
  b.button(false);
  assert.equal(s.tool, 'line');
  b.button(false);
  assert.equal(s.tool, 'line');
});

test('with the eraser already picked, a click goes to Select', () => {
  const { b, s, wait } = setup('eraser');
  b.button(true); wait(50); b.button(false);
  assert.equal(s.tool, 'select');
});

// The shell's own event times (uptime ms), as MainActivity.kt sends them.
const key = (at, downTime) => (downTime === undefined ? { at } : { at, downTime });

test('a click whose release reaches the page 1 s late is still a click', () => {
  const { b, s, wait } = setup('rectangle');
  b.button(true, key(5000, 5000));
  wait(1000);
  b.button(false, key(5120, 5000));
  assert.equal(s.tool, 'eraser');
  wait(1000);
  b.button(true, key(7000, 7000));
  wait(1000);
  b.button(false, key(7120, 7000));
  assert.equal(s.tool, 'rectangle');
});

test('key times 600 ms apart are a hold, however fast the messages come', () => {
  const { b, s, wait } = setup('rectangle');
  b.button(true, key(5000, 5000));
  wait(10);
  b.button(false, key(5600, 5000));
  assert.equal(s.tool, 'rectangle');
});

test('a release without downTime is timed from the press event time', () => {
  const { b, s, wait } = setup('line');
  b.button(true, key(9000));
  wait(900);
  b.button(false, key(9100));
  assert.equal(s.tool, 'eraser');
});

test('without event times the page clock decides, as before', () => {
  const { b, s, wait } = setup('line');
  b.button(true, { down: true, source: 'x' });
  wait(80);
  b.button(false, { down: false, source: 'x' });
  assert.equal(s.tool, 'eraser');
  const h = setup('line');
  h.b.button(true, {});
  h.wait(PEN_BUTTON_CLICK_MS + 100);
  h.b.button(false, {});
  assert.equal(h.s.tool, 'line');
});

test('a stroke while held is a hold even when the key times are short', () => {
  const { b, s, wait } = setup('line');
  b.button(true, key(100, 100));
  b.stroke();
  wait(50);
  b.button(false, key(150, 100));
  assert.equal(s.tool, 'line');
});
