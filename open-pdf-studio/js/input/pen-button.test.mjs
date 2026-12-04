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
