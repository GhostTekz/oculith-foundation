// A double click delegated to the active tool is not a press: what the tool
// starts for it (a resize on a grip, a drag) is ended at once, or it would
// stay running with no pointer down (tool-dispatcher.js handleDblClick).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./tool-dispatcher.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('export function handleDblClick'), src.indexOf('export function handleDblClick') + 3000);

test('a double click never leaves a resize, drag or rubber band running', () => {
  assert.match(block, /const was = \{ dragging: state\.isDragging, resizing: state\.isResizing, band: state\.isRubberBanding \};/);
  assert.match(block, /activeTool\.onPointerDown\(ctx, synth\)[\s\S]*if \(!was\.resizing && state\.isResizing\) \{ state\.isResizing = false;/);
  assert.match(block, /if \(!was\.dragging && state\.isDragging\) \{ state\.isDragging = false;/);
  assert.match(block, /if \(!was\.band && state\.isRubberBanding\) state\.isRubberBanding = false;/);
});
