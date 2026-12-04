// The name shown for a document. A desktop path names its file in its last
// segment. A document opened on Android is a content:// URI whose last
// segment is an opaque id (`.../document/msf%3A1000`); the system picker and
// the provider know its display name, which is remembered here when the app
// learns it (core/platform.js).

const names = new Map(); // content URI -> display name

export function isContentUri(path) {
  return typeof path === 'string' && path.startsWith('content://');
}

export function rememberDocumentName(uri, name) {
  if (!isContentUri(uri) || typeof name !== 'string') return;
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/[\\/]/g, '_').trim().slice(0, 255);
  if (clean) names.set(uri, clean);
}

const MIME = {
  pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain', json: 'application/json', xml: 'application/xml',
  xfdf: 'application/vnd.adobe.xfdf', html: 'text/html', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', zip: 'application/zip', bcfzip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet', dxf: 'image/vnd.dxf', dwg: 'image/vnd.dwg',
};

/**
 * The media type of a file name, by its extension: what the system's
 * "create document" picker is told, so the file is listed and opened as
 * what it is (a CSV was created as a PDF, and some providers then added
 * ".pdf" to its name).
 */
export function mimeTypeFor(name) {
  const ext = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return (ext && MIME[ext]) || 'application/octet-stream';
}

/**
 * The base of an export's file name for a drawing: its display name without
 * ".pdf" (a content:// drawing's path ends in an opaque id).
 */
export function exportBaseName(doc, fallback = 'drawing') {
  const name = doc?.fileName || documentName(doc?.filePath || doc?.currentPdfPath || '') || fallback;
  return String(name).replace(/\.pdf$/iu, '') || fallback;
}

/**
 * An export's file name: the drawing's base name, then the export's label
 * in lower case with hyphens ("Piping schedule" -> "drawing-piping-schedule.csv").
 */
export function exportFileName(doc, label, ext) {
  const slug = String(label || '').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `${exportBaseName(doc)}${slug ? `-${slug}` : ''}.${ext}`;
}

/** The display name of `path`: its file name, or the remembered name of a content URI. */
export function documentName(path) {
  if (!path) return '';
  if (isContentUri(path)) {
    const known = names.get(path);
    if (known) return known;
    // Some providers keep the name in the URI (".../primary:Download/plan.pdf").
    const decoded = (() => { try { return decodeURIComponent(path); } catch { return path; } })();
    const match = decoded.match(/[/:]([^/:]+\.pdf)$/i);
    if (match) return match[1];
    const segments = decoded.split(/[/:]+/).filter(Boolean);
    return segments[segments.length - 1] || 'Document';
  }
  return String(path).split(/[\\/]/).pop();
}
