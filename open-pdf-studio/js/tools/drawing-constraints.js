import { snapAngle } from '../utils/helpers.js';

// Explicit coordinates supplied without a pointer event (e.g. a saved oval)
// keep their size. The circle tool always draws a circle.
export function isSquareDrag(tool, event) {
  return !!event && (tool === 'circle' || (!!event.shiftKey && (tool === 'ellipse' || tool === 'box')));
}

// The pointer chooses the direction, even when a nearby snap would put
// the endpoint on another ray. Preserve the drawn length and keep axis
// coordinates exact, including leftward and upward segments.
export function shiftLineEnd(tool, event, prefs, sx, sy, x, y) {
  if ((tool !== 'line' && tool !== 'arrow') || !event?.shiftKey || prefs?.enableAngleSnap === false) return null;
  const step = Number(prefs?.angleSnapDegrees);
  const dx = x - sx, dy = y - sy;
  const length = Math.hypot(dx, dy);
  const degrees = snapAngle(Math.atan2(dy, dx) * 180 / Math.PI, step >= 1 && step <= 90 ? step : 45);
  if (degrees % 180 === 0) return { x: sx + (degrees === 0 ? length : -length), y: sy };
  if (degrees % 90 === 0) return { x: sx, y: sy + Math.sign(degrees) * length };
  const angle = degrees * Math.PI / 180;
  return { x: sx + length * Math.cos(angle), y: sy + length * Math.sin(angle) };
}
