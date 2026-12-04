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
  canvas.width = raster.width;
  canvas.height = raster.height;
  const ctx = canvas.getContext('2d');
  if (raster.pixels) {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(raster.rgba), raster.width, raster.height), 0, 0);
    raster.rgba = null;
  } else {
    ctx.drawImage(raster, 0, 0);
  }
  releaseRaster(raster);
}
