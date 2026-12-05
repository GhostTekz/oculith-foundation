/**
 * Move on the "Photo added" snackbar (annotations/photo-pin.js): the next
 * touch anywhere on the sheet picks the just-placed photo up there and it
 * follows the pen or finger until it lifts (one undo step). A finger does
 * this whatever the finger mode is (input/pointer-policy.js), so it never
 * pans the sheet. Then the select tool comes back.
 */
import { getActiveDocument } from '../../core/state.js';
import { movingMarkups, movePlaced } from '../../annotations/photo-pin.js';
import { paginaMaat } from '../../pdf/weergave-ruimte.js';

const sheetOf = (page) => { const m = paginaMaat(page); return m ? { width: m.breedte, height: m.hoogte } : null; };

/** How far (CSS px) a mouse press may move and still be a tap. */
export const PLACE_SLOP_PX = 16;
/** A finger or a pen on a tablet rolls more while it taps (24 dp, about 3.5 mm). */
export const TOUCH_PLACE_SLOP_PX = 24;

/** Whether a press from `down` to `up` (client px) is a tap (pure; tested). */
export function isPlacingTap(down, up, slop = PLACE_SLOP_PX) {
  if (!down || !up) return false;
  return Math.hypot((up.x ?? 0) - (down.x ?? 0), (up.y ?? 0) - (down.y ?? 0)) < slop;
}

const back = () => import('../manager.js').then((m) => m.setTool('select'));

export const photoMoveTool = {
  name: 'photoMove',
  cursor: 'grabbing',
  onPointerDown(ctx, e) {
    if (e.button !== 0) return;
    const anns = movingMarkups();
    if (!anns.length) { back(); return; }
    const page = ctx.pageNum || getActiveDocument()?.currentPage || 1;
    ctx.state._photoMove = { anns, before: anns.map((a) => ctx.cloneAnnotation(a)), sheet: sheetOf(page) };
    for (const a of anns) movePlaced(a, page, ctx.x, ctx.y, ctx.state._photoMove.sheet);
    ctx.redraw();
  },
  onPointerMove(ctx) {
    const m = ctx.state._photoMove;
    if (!m) return;
    const page = ctx.pageNum || getActiveDocument()?.currentPage || 1;
    for (const a of m.anns) movePlaced(a, page, ctx.x, ctx.y, m.sheet);
    ctx.redraw();
  },
  onPointerUp(ctx) {
    const m = ctx.state._photoMove;
    ctx.state._photoMove = null;
    if (!m) return false;
    // One undo step: back to where it was, then the move as a mutation.
    import('../../annotations/mutations.js').then(({ commitAnnotationMutation }) => {
      m.anns.forEach((a, i) => {
        const to = { page: a.page, x: a.x, y: a.y, ...(a.type === 'photoCallout' ? { arrowX: a.arrowX, arrowY: a.arrowY } : {}) };
        Object.assign(a, { page: m.before[i].page, x: m.before[i].x, y: m.before[i].y,
          ...(a.type === 'photoCallout' ? { arrowX: m.before[i].arrowX, arrowY: m.before[i].arrowY } : {}) });
        commitAnnotationMutation(a, (ann) => Object.assign(ann, to));
      });
      ctx.redraw();
    }).catch(() => {}).finally(() => back());
    return true;
  },
  onDeactivate(ctx) {
    const m = ctx.state._photoMove;
    ctx.state._photoMove = null;
    // Left mid-drag: put it back.
    if (m) m.anns.forEach((a, i) => Object.assign(a, { page: m.before[i].page, x: m.before[i].x, y: m.before[i].y,
      ...(a.type === 'photoCallout' ? { arrowX: m.before[i].arrowX, arrowY: m.before[i].arrowY } : {}) }));
  },
};
