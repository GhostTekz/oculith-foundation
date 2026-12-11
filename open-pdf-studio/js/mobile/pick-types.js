// What the tablet's general picker is asked to show, and what it may hand
// back (mobile/field-bridge.js pickDeviceFiles).
//
// The system picker (DocumentsUI) greys out every file whose media type, as
// its provider reports it, is not in the list the app asked for. Only some
// kinds have one fixed type everywhere (PDF and the image formats). The
// others have none, or several: Android's own tables carry no type for .xfdf
// at all, the media store's table changes with system updates (an .xfdf is
// application/xfdf on one tablet and application/octet-stream on the next),
// and other providers (cloud drives, file managers, a download keeping the
// server's type) report their own. So a pick that asks for one of those
// kinds shows every file, and the name of what was picked is checked after.

/** Kinds with one fixed media type in every table: the picker filters them. */
const FIXED = {
  pdf: ['application/pdf'],
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  heic: ['image/heic'],
  heif: ['image/heif'],
  svg: ['image/svg+xml'],
};

/**
 * Kinds whose media type differs by Android version and provider: XFDF
 * (no type in Android's tables), XML, JSON, CSV and tool set files. A pick
 * that asks for one of them shows every file and checks the names after.
 */
const LOOSE = new Set(['xfdf', 'xml', 'json', 'csv', 'btx']);

/**
 * Image kinds the picker is not asked to filter for (GIF, BMP, WebP: a pick
 * that asks for one of them shows every file, as it always did). Their names
 * are checked after the pick, so a file of another kind is refused in words
 * instead of reaching the image loader.
 */
const IMAGES_SHOWN_WITH_ALL = new Set(['gif', 'bmp', 'webp']);

/**
 * Image file names such a pick lets through, beyond the kinds it names: the
 * page reads the picked bytes as an image whatever the name says, so an image
 * of another kind that worked before (a WebP stamp) keeps working. Only a
 * name that is no image at all is refused.
 */
const IMAGE_NAMES = new Set(['png', 'apng', 'jpg', 'jpeg', 'jpe', 'jfif', 'pjpeg', 'pjp', 'gif', 'bmp', 'dib', 'webp',
  'svg', 'svgz', 'avif', 'ico', 'cur', 'heic', 'heif', 'tif', 'tiff']);

const lower = (ext) => String(ext).toLowerCase().replace(/^\./, '');

/**
 * The picker's filter for `extensions`: { mimes, checkNames }.
 * - Only fixed kinds: their media types, as before; nothing to check after.
 * - Any loose kind, or an image kind shown with every file (GIF, BMP,
 *   WebP), among them: every file (['*\/*']), and the picked names are
 *   checked after (acceptPicked).
 * - Otherwise (a kind with no known type, none asked): every file, as before.
 */
export function pickFilter(extensions) {
  const exts = (extensions || []).map(lower).filter(Boolean);
  if (exts.length && exts.every((e) => FIXED[e])) {
    const out = new Set();
    for (const e of exts) FIXED[e].forEach((m) => out.add(m));
    return { mimes: [...out], checkNames: false };
  }
  return { mimes: ['*/*'], checkNames: exts.some((e) => LOOSE.has(e) || IMAGES_SHOWN_WITH_ALL.has(e)) };
}

/**
 * A file name's extension in lower case, or '' when the name carries none
 * (no dot, or only digits after the last one: "Markups v1.2").
 */
export function extensionOf(name) {
  const m = /\.([a-z0-9-]{1,20})$/i.exec(String(name || '').trim());
  return m && /[a-z]/i.test(m[1]) ? m[1].toLowerCase() : '';
}

/**
 * Splits picked files into { accepted, refused }. A file is refused only
 * when its name carries an extension that is not one of `extensions` (any
 * case; for an image pick shown with every file, not an image). A name
 * without one goes on: the importer's own check of the content decides.
 */
export function acceptPicked(files, extensions) {
  const wanted = new Set((extensions || []).map(lower));
  if ([...wanted].some((e) => IMAGES_SHOWN_WITH_ALL.has(e))) IMAGE_NAMES.forEach((e) => wanted.add(e));
  const accepted = [];
  const refused = [];
  for (const f of files || []) {
    const ext = extensionOf(f?.name);
    if (!ext || wanted.has(ext)) accepted.push(f);
    else refused.push(f);
  }
  return { accepted, refused };
}

/** ".xfdf or .xml" style list of the kinds asked for (for the refusal). */
export function kindsText(extensions, or = 'or') {
  const list = [...new Set((extensions || []).map(lower).filter((e) => e && e !== '*'))].map((e) => `.${e}`);
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} ${or} ${list.at(-1)}`;
}
