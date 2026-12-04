/**
 * Placing a photo (annotations/photo-pin.js): Take Photo or Attach Photo
 * with no markup selected holds the photo; the next tap on the sheet puts a
 * photo pin there. Choosing another tool drops the photo.
 */
import { getActiveDocument } from '../../core/state.js';
import { placePendingPhoto, dropPhotoPlacement } from '../../annotations/photo-pin.js';

export const photoPinTool = {
  name: 'photoPin',
  cursor: 'crosshair',
  onPointerDown(ctx, e) {
    if (e.button !== 0) return;
    ctx.state.isDrawing = true;
  },
  onPointerUp(ctx) {
    const { state } = ctx;
    if (!state.isDrawing) return false;
    state.isDrawing = false;
    const page = ctx.pageNum || getActiveDocument()?.currentPage || 1;
    placePendingPhoto(page, state.startX, state.startY)
      .catch((err) => console.error('[photoPin] place failed', err));
    return true;
  },
  onDeactivate(ctx) {
    ctx.state.isDrawing = false;
    dropPhotoPlacement();
  },
};
