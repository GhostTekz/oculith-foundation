// A first point may be absent while a tool hovers between placements.
// Keyboard and tool changes check the active page, without a pointer context.
import { drawingPage } from './tools/drawing-page.js';

export function pickedSheet(ctx) {
  const sheet = drawingPage();
  sheet.start(ctx);
  return sheet;
}

export function onPickedSheet(start, ctx) {
  return !start || start.matches(ctx);
}
