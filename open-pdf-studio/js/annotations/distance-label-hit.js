// Match drawDimensionLabel and tekenInlineMaat, including short dimensions
// whose captions are displaced outside the line. Coordinates are page points.
import { leesbareHoek, maatlijnTekst, maatTekstMarge } from './maat-label.js';
import { helveticaBreedte, inlineMaatlijn } from './maatlijn-inline.js';

export function distanceLabelBox(ann, ctx) {
  if (ann?.type !== 'measureDistance' || ann.measureShowLabel === false) return null;
  const text = maatlijnTekst(ann.measureText, ann.dimShowUnit);
  if (!text.trim()) return null;
  const { startX, startY, endX, endY, leaderStartX, leaderStartY } = ann;
  if (![startX, startY, endX, endY].every(Number.isFinite)) return null;
  const height = Number(ann.fontSize) > 0 ? Number(ann.fontSize) : 11;
  const offsetX = Number(ann.textOffsetX) || 0;
  const offsetY = Number(ann.textOffsetY) || 0;
  let width = helveticaBreedte(text, height);
  if (ann.dimTextPosition === 'inline') {
    const { tekst } = inlineMaatlijn({
      startX, startY, endX, endY, leaderStartX, leaderStartY,
      lineWidth: ann.lineWidth ?? 1, headSize: ann.headSize || 12,
      startHead: ann.startHead || 'openCircle', endHead: ann.endHead || 'openCircle',
      tekstBreedte: width, fontSize: height, tekstOffsetX: offsetX, tekstOffsetY: offsetY,
    });
    return { x: tekst.x, y: tekst.y, width, height, angle: tekst.hoek };
  }
  if (ctx?.measureText) {
    const font = ctx.font;
    ctx.font = `${height}px Arial`;
    width = ctx.measureText(text).width;
    ctx.font = font;
  }
  const angle = leesbareHoek(Math.atan2(endY - startY, endX - startX));
  const rise = maatTekstMarge(ann) + height / 2;
  return {
    x: (startX + endX) / 2 + offsetX + Math.sin(angle) * rise,
    y: (startY + endY) / 2 + offsetY - Math.cos(angle) * rise,
    width, height, angle,
  };
}

export function hitsDistanceLabel(ann, x, y, ctx) {
  const box = distanceLabelBox(ann, ctx);
  if (!box) return false;
  const dx = x - box.x, dy = y - box.y;
  const cos = Math.cos(box.angle), sin = Math.sin(box.angle);
  return Math.abs(dx * cos + dy * sin) <= box.width / 2
    && Math.abs(dy * cos - dx * sin) <= box.height / 2;
}
