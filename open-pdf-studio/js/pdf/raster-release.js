// A raster from a rasterizer is a canvas or an ImageBitmap (pdfium-web/).
// An ImageBitmap holds its pixels until closed: close it once drawn, so a
// sheet-sized bitmap per render does not wait for the garbage collector.

/** Closes `raster` when it is an ImageBitmap; a canvas is left alone. */
export function releaseRaster(raster) {
  if (!raster || typeof raster.close !== 'function') return;
  if (typeof HTMLCanvasElement !== 'undefined' && raster instanceof HTMLCanvasElement) return;
  try { raster.close(); } catch { /* already closed */ }
}

/**
 * Shows `raster` on `canvas` at its own size: pixels from the PDFium worker
 * are written in place (putImageData), a canvas or image is drawn.
 */
export function showRaster(canvas, raster) {
  try {
    canvas.width = raster.width;
    canvas.height = raster.height;
    const ctx = canvas.getContext('2d');
    if (raster.pixels) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(raster.rgba), raster.width, raster.height), 0, 0);
      raster.rgba = null;
    } else {
      ctx.drawImage(raster, 0, 0);
    }
  } finally {
    releaseRaster(raster);
  }
}

/**
 * Draws `raster` into `canvas` at device pixel (x, y) without resizing the
 * canvas: one piece of a cut-out drawn in pieces. `crop` ({ sx, sy, w, h },
 * raster px) draws only that part of the raster, its corner at (x, y).
 */
export function drawRasterAt(canvas, raster, x, y, crop = null) {
  const ctx = canvas.getContext('2d');
  const c = crop || { sx: 0, sy: 0, w: raster.width, h: raster.height };
  if (raster.pixels) {
    const data = new ImageData(new Uint8ClampedArray(raster.rgba), raster.width, raster.height);
    ctx.putImageData(data, x - c.sx, y - c.sy, c.sx, c.sy, c.w, c.h);
    raster.rgba = null;
  } else {
    ctx.drawImage(raster, c.sx, c.sy, c.w, c.h, x, y, c.w, c.h);
  }
  releaseRaster(raster);
}
