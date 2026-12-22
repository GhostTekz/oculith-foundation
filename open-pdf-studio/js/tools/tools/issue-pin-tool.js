/**
 * Issue Pin: tap where the problem is; the pin's tip lands there and the
 * issue form opens (punch item, RFI, observation or safety item, with
 * status, assignee, due date, notes and photos). The pin is added when the
 * form is saved (annotations/issue-actions.js).
 */
import { drawingPage } from './drawing-page.js';

const gesture = drawingPage();

const revertToSelect = () =>
  import('../manager.js').then(m => m.maybeRevertToSelect && m.maybeRevertToSelect());

export const issuePinTool = {
  name: 'issuePin',
  cursor: 'crosshair',
  onPointerDown(ctx, e) {
    if (e.button !== 0) return;
    gesture.start(ctx);
    ctx.state.isDrawing = true;
  },
  onPointerUp(ctx) {
    const { state } = ctx;
    if (!state.isDrawing) return false;
    state.isDrawing = false;
    if (!gesture.matches(ctx)) return true;
    const page = ctx.pageNum || 1;
    const x = state.startX;
    const y = state.startY;
    import('../../annotations/issue-actions.js')
      .then((m) => gesture.matches(ctx) && m.startNewIssue(page, x, y))
      .then(() => revertToSelect())
      .catch(err => console.error('[issuePin] place failed', err));
    return true;
  },
  onDeactivate(ctx) {
    ctx.state.isDrawing = false;
  },
};
