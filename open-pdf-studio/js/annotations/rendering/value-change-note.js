// The note under a markup whose value was recalculated and not yet
// acknowledged (value-change.js). On its own, away from the measurement
// drawing, because it needs the translations.

import i18next from 'i18next';
import { isDocumentLine, pendingValueChange } from '../value-change.js';
import { plainT, valueChangeNote } from '../value-change-words.js';

/**
 * Under an area's label: the value it had before it was recalculated on
 * open, until that is acknowledged (value-change.js). An amber plate with a
 * dark rule so it reads on a white sheet and is not taken for the label.
 */
export function drawValueChangeNote(ctx, annotation) {
  if (!annotation?.valueChange) return;
  const record = pendingValueChange(annotation);
  // A regular polygon kept as its box is told once for the document, not here.
  if (!record || isDocumentLine(record) || !Array.isArray(annotation.points) || !annotation.points.length) return;
  let cx = 0, cy = 0;
  for (const p of annotation.points) { cx += p.x; cy += p.y; }
  cx /= annotation.points.length;
  cy /= annotation.points.length;
  const lx = annotation.labelX != null ? annotation.labelX : cx;
  const ly = annotation.labelY != null ? annotation.labelY : cy;
  const fs = Number(annotation.fontSize) > 0 ? Number(annotation.fontSize) : 11;
  const size = Math.max(8, Math.round(fs * 10 / 11));
  const text = valueChangeNote(plainT(i18next), record);
  const pad = 3;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = `${size}px Arial`;
  const width = ctx.measureText(text).width + pad * 2;
  const height = size + pad * 2;
  const x = lx - width / 2;
  const y = ly + Math.round(fs * 0.45) + 2;
  ctx.fillStyle = '#fff4ce';
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = '#8a6100';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, width, height);
  ctx.fillStyle = '#3b2a00';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, lx, y + pad + size * 0.85);
  ctx.textAlign = 'left';
  ctx.restore();
}
