// Which picker a tablet uses for a file dialog (platform.js openFileDialog).
// A drawing (PDF; DWG and DXF import needs the desktop converters, so a
// tablet opens PDFs only) goes through the document picker: its lasting
// grant, and its second way back for an answer lost after a slow start.
// Other files (XFDF, images, JSON) go through the general picker.

/** True when `extensions` asks for a drawing: the document picker. */
export function isDrawingPick(extensions) {
  if (!extensions) return true;
  const exts = extensions.map((e) => String(e).toLowerCase());
  return exts.includes('pdf') && exts.every((e) => ['pdf', 'dwg', 'dxf'].includes(e));
}
