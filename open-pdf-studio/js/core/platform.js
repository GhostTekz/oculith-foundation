/**
 * Tauri API wrapper module
 * Provides a unified interface for Tauri 2.x APIs
 * Uses the global __TAURI__ object instead of ES module imports
 * Falls back to Web APIs when running in a browser (non-Tauri)
 */

// ── Web file cache ──────────────────────────────────────────────────────────
// A file selected or dropped in the browser can be read again by name.
// Retain the File for reopen. Its JS bytes belong to the open document
// and can be freed on close. Generated files only have their bytes.
const _webFileCache = new Map(); // filename -> File | Uint8Array

import { isContentUri, documentName, rememberDocumentName, mimeTypeFor } from './document-name.js';
import { watchNative } from './native-watch.js';
export { isContentUri, documentName } from './document-name.js';

/**
 * Leg een bestand of bytes klaar voor readBinaryFile(). Dit is de
 * in-geheugenroute van de webversie: de bestandskiezer gebruikt hem, en sinds
 * #456 ook slepen en neerzetten, zodat er één route te onderhouden is.
 * @returns {string} de naam waaronder de bytes klaarstaan
 */
export function cacheWebFile(name, data) {
  _webFileCache.set(name, typeof data?.arrayBuffer === 'function' || data instanceof Uint8Array
    ? data : new Uint8Array(data));
  return name;
}

// Extract a display-friendly file name from a path or content:// URI
export function extractFileName(pathOrUri) {
  if (!pathOrUri) return 'Document';
  if (isContentUri(pathOrUri)) return documentName(pathOrUri);
  // Regular filesystem path
  const parts = pathOrUri.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || 'Document';
}

// Check if running in Tauri
export const isTauri = () => {
  return typeof window !== 'undefined' && window.__TAURI__ !== undefined;
};

// Detect mobile platform (Android/iOS) — cached at first call
// Add ?mobile to the URL to force mobile layout for testing in browser
let _isMobile = null;
export function isMobile() {
  if (_isMobile !== null) return _isMobile;
  // Allow forcing mobile mode via URL param for dev/testing
  if (new URLSearchParams(window.location?.search || '').has('mobile')) {
    _isMobile = true;
    return _isMobile;
  }
  try {
    if (isTauri() && window.__TAURI__.os) {
      const osType = window.__TAURI__.os.type();
      _isMobile = (osType === 'android' || osType === 'ios');
    } else {
      _isMobile = false;
    }
  } catch {
    _isMobile = false;
  }
  return _isMobile;
}

// A phone-sized screen: the shortest side under 600 CSS px (600 dp on
// Android, the usual tablet threshold). Tablets run the full editor; phones
// keep the small viewer. This is the device decision, made once at start
// from the screen on purpose: a tablet in a narrow split-screen window keeps
// its editor and session. How that editor lays itself out (pane docks, the
// workflow tabs) follows the app window instead: core/window-class.js.
export function isPhoneScreen() {
  const { width, height } = window.screen || {};
  if (!width || !height) return false;
  return Math.min(width, height) < 600;
}

// Can native PDFium (the Rust side) draw pages? Only in the desktop shell:
// on Android and iOS there is no worker sidecar or loadable PDFium library,
// so pages render in the WebView, as in the web version.
export function nativeRenderAvailable() {
  return isTauri() && !isMobile();
}

// Can the Rust side open a document by its path (render, read text, check
// signatures, release caches)? Only on the desktop: on Android a document is
// a content:// URI whose bytes the page holds (see mobileDocument* below).
export function nativePathAccess() {
  return isTauri() && !isMobile();
}

// ── Documents on Android (src-tauri/src/mobile_document.rs) ────────────────
// The system picker hands out content:// URIs. The app reads the whole
// document into the page and writes the whole new file back to the same URI;
// the native side never sees a path. Bytes cross the bridge as base64 (the
// Android WebView has no raw IPC body), in chunks of at most 2 MiB: a large
// drawing as one string ran the app out of memory (DocumentPlugin.kt).

function bytesToBase64(bytes) {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function rememberPicked(ref) {
  if (!ref?.uri) return null;
  if (ref.name) rememberDocumentName(ref.uri, ref.name);
  return ref.uri;
}

/** The system picker for a PDF: its content URI, or null on cancel. */
export async function mobileDocumentPick() {
  // The answer of the pick call, or (when that is lost on its way back, as
  // happened on a slow device) the picker's answer the plugin kept, asked
  // for once the app is in front again (DocumentPlugin.lastPicked).
  let settled = false;
  let onVisible = null;
  const kept = new Promise((resolve) => {
    onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const ask = async (tries) => {
        if (settled) return;
        try {
          const res = await documentOp('lastPicked', {});
          if (settled) return;
          if (res && !res.pending) { console.warn('[document] the picker\'s answer came by the second way'); resolve(res); return; }
        } catch { /* not available */ }
        if (tries > 0) setTimeout(() => ask(tries - 1), 1500);
      };
      setTimeout(() => ask(6), 3000);
    };
    document.addEventListener('visibilitychange', onVisible);
  });
  try {
    const ref = await Promise.race([watchNative('pick', () => getTauriCore().invoke('mobile_document_pick')), kept]);
    settled = true;
    const picked = rememberPicked(ref?.document !== undefined ? ref.document : ref);
    console.info(`[document] picker: ${picked ? 'a document' : 'nothing picked'}`);
    return picked;
  } finally {
    settled = true;
    document.removeEventListener('visibilitychange', onVisible);
  }
}

/**
 * The system "create document" picker: a new content URI, or null on
 * cancel. The file's media type follows its name (mimeTypeFor).
 */
export async function mobileDocumentCreate(name) {
  const file = name || 'document.pdf';
  return rememberPicked(await watchNative('create', () => getTauriCore().invoke('mobile_document_create', { name: file, mime: mimeTypeFor(file) })));
}

/**
 * Name and access of a content URI the app was given (picker, "Open with").
 * Also keeps the grant across restarts where the provider allows it.
 */
export async function mobileDocumentInfo(uri) {
  const info = await watchNative('info', () => getTauriCore().invoke('mobile_document_info', { uri }));
  if (info?.name) rememberDocumentName(uri, info.name);
  return info;
}

// Every call to the document plugin is watched: an answer that is overdue
// gets a wake call, and each call is timed (native-watch.js).
const documentOp = (op, args) => watchNative(op, () => getTauriCore().invoke('mobile_document_op', { op, args }));

/**
 * Documents another app handed over ("Open with", share): a lasting grant
 * where the provider gives one; otherwise the app keeps its own copy (the
 * sending app may take its grant back at any time, and the drawing could
 * then no longer be saved or recovered). Returns the URIs to open: the
 * same, or the copy's. Anything but a content URI passes as it is.
 */
export async function adoptOpenedDocuments(uris) {
  const out = [];
  for (const uri of uris || []) {
    if (!isContentUri(uri)) { out.push(uri); continue; }
    try {
      const res = await documentOp('adopt', { uri });
      if (res?.uri) {
        if (res.name) rememberDocumentName(res.uri, res.name);
        out.push(res.uri);
        continue;
      }
    } catch (e) {
      console.warn('[document] could not keep', uri, e);
      // The sending app gave no read access: said plainly, and not opened
      // (a read would only fail again, with a less clear message).
      if (/no-read-access/u.test(String(e?.message ?? e))) {
        try {
          const [{ default: i18next }, { showMessage }] = await Promise.all([import('../i18n/config.js'), import('../bridge.js')]);
          showMessage(i18next.t('openNoReadAccess', {
            defaultValue: 'The app that sent this drawing did not give Oculith Draw permission to read it. Open it from the Files app, or save it to the tablet first and open it from there.',
          }));
        } catch (_) { /* no message shown */ }
        continue;
      }
    }
    out.push(uri);
  }
  return out;
}

/**
 * Whether a content URI's document is still there: true or false, or throws
 * when that cannot be told (no grant any more, the provider did not answer).
 */
export async function mobileDocumentExists(uri) {
  const res = await documentOp('exists', { uri });
  return !!res?.exists;
}

// Never queue polls behind each other, or let a late response change the
// progress card for another tab. Fast opens need no extra bridge calls.
let nextOpen = 0;
async function beginStagedRead(uri, progress) {
  if (!progress) return documentOp('readBegin', { uri });
  const progressId = Date.now() + '-' + (++nextOpen);
  let pending = true;
  const poll = async () => {
    if (!pending || !progress.active()) return;
    try {
      const info = await documentOp('readProgress', { token: progressId });
      if (!pending || !progress.active()) return;
      if (Number.isFinite(info?.loaded)) progress.show(info);
      timer = setTimeout(poll, 500);
    } catch { /* Progress is optional. The read reports its own errors. */ }
  };
  let timer = setTimeout(poll, 750);
  try {
    return await documentOp('readBegin', { uri, progressId });
  } finally {
    pending = false;
    clearTimeout(timer);
  }
}

/**
 * Stages a content:// document in the app cache for range reads (StagedRangeSource):
 * { file, size, token, end } with end() deleting the copy, or null when the
 * plugin gives no staged file. `token` names the staged copy to
 * mobileDocumentAppend.
 */
export async function mobileDocumentStage(uri, progress = null) {
  await mobileDocumentInfo(uri).catch((e) => console.warn('[document] no details for', uri, e));
  const { token, size, file } = await beginStagedRead(uri, progress);
  if (!file) {
    await documentOp('readEnd', { token }).catch(() => {});
    return null;
  }
  return {
    file, size, token,
    end: () => documentOp('readEnd', { token }),
    // The copy made again under the same name when it is gone (staged-range.js).
    again: () => documentOp('restage', { uri, token }),
  };
}

/**
 * Saves a document read by range by appending `increment` (an incremental
 * update, saver/range-save.js) to its staged copy `readToken`: the plugin
 * copies the staged file and the appended bytes into a new file, checks its
 * structure and that it opens with the same page count, replaces the
 * document with it and checks what the document then holds
 * (DocumentPlugin.appendCommit). The original stays staged until the caller
 * ends that read. `check`: { base (the source's length), startxref (its
 * last cross-reference), pages, objects (written), freed }. Resolves to the
 * new file as a staged read: { file, size, token, end }.
 *
 * The plugin compares the document with the staged copy first (length, first
 * and last bytes) and fails with "changed-on-disk" when another app changed
 * it since it was opened, leaving it as it is. `overwrite`: the user chose to
 * write over that other version.
 */
export async function mobileDocumentAppend(uri, readToken, increment, check, { overwrite = false } = {}) {
  const { token, chunk } = await documentOp('appendBegin', { uri, token: readToken });
  const step = chunk || 0x200000;
  try {
    for (let offset = 0; offset < increment.length; offset += step) {
      await documentOp('writeChunk', { token, data: bytesToBase64(increment.subarray(offset, offset + step)) });
    }
  } catch (e) {
    await documentOp('writeAbort', { token }).catch(() => {});
    throw e;
  }
  const res = await documentOp('appendCommit', {
    token, size: check.base + increment.length, base: check.base, startxref: check.startxref,
    pages: check.pages, objects: check.objects, freed: check.freed,
    ...(overwrite ? { overwrite: true } : {}),
  });
  if (!res?.file || !res?.token) throw new Error('the saved document was not handed back');
  const next = res.token;
  return {
    file: res.file, size: res.size, token: next,
    // How the document was replaced: swapped in beside it, or written over;
    // and whether opening it from a set folder would get it the swap.
    swapped: res.swapped === true, folderHint: res.folderHint === true,
    end: () => documentOp('readEnd', { token: next }),
    again: () => documentOp('restage', { uri, token: next }),
  };
}

async function mobileDocumentRead(uri) {
  // The name for the tab, and a lasting grant where the provider gives one.
  await mobileDocumentInfo(uri).catch((e) => console.warn('[document] no details for', uri, e));
  const { token, size, chunk, file } = await documentOp('readBegin', { uri });
  try {
    // Straight from the staged file (no base64, no bridge); in chunks over
    // the bridge when that is not available.
    if (file) {
      try {
        const res = await fetch(`http://ocudoc.localhost/${encodeURIComponent(file)}`);
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.length === size) return bytes;
        }
      } catch (e) {
        console.warn('[document] staged read failed, reading in chunks', e);
      }
    }
    const bytes = new Uint8Array(size);
    const step = chunk || 0x200000;
    for (let offset = 0; offset < size; offset += step) {
      const part = base64ToBytes((await documentOp('readChunk', { token, offset, length: Math.min(step, size - offset) }))?.data);
      if (!part.length) throw new Error(`the document ended after ${offset} of ${size} bytes`);
      bytes.set(part, offset);
    }
    return bytes;
  } finally {
    await documentOp('readEnd', { token }).catch(() => {});
  }
}

// `expect` (pdf/disk-identity.js): the document as the app last read or wrote
// it. The plugin then replaces the document only if it still holds that
// (DocumentPlugin.writeCommit, SourceIdentity) and fails with
// "changed-on-disk" otherwise.
async function mobileDocumentWrite(uri, data, { expect = null } = {}) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const { token, chunk } = await documentOp('writeBegin', { uri });
  const step = chunk || 0x200000;
  try {
    for (let offset = 0; offset < bytes.length; offset += step) {
      await documentOp('writeChunk', { token, data: bytesToBase64(bytes.subarray(offset, offset + step)) });
    }
  } catch (e) {
    await documentOp('writeAbort', { token }).catch(() => {});
    throw e;
  }
  // The document is replaced only now, with all of it there.
  await documentOp('writeCommit', {
    token, size: bytes.length,
    ...(expect ? { expectSize: expect.length, expectHead: expect.head, expectTail: expect.tail, expectProbe: expect.probe } : {}),
  });
  return true;
}

/**
 * Replaces by a save by range that did not finish (DocumentPlugin.pendingSaves):
 * [{ id, uri, name, size, state }] for `uri`, or for every document when null.
 * A finished one is settled natively and not listed.
 */
export async function mobilePendingSaves(uri = null) {
  const res = await documentOp('pendingSaves', uri ? { uri } : {});
  return Array.isArray(res?.pending) ? res.pending : [];
}

/** Writes an interrupted save's checked new file into its document again, verified. */
export async function mobileRestoreSaved(id) {
  return documentOp('restoreSaved', { id });
}

/** Settles an interrupted save that has nothing to restore from: its journal and kept version go. */
export async function mobileForgetSaved(id) {
  return documentOp('forgetSaved', { id });
}

/** Hands an interrupted save's new file to the share sheet. */
export async function mobileExportSaved(id, title) {
  return documentOp('exportSaved', { id, title });
}

/**
 * Shows the on-screen keyboard for the field that has the focus (Android;
 * mobile/soft-keyboard.js). False where there is no tablet shell.
 */
export async function mobileShowKeyboard() {
  if (!isMobile() || !getTauriCore()) return false;
  const res = await documentOp('showKeyboard', {});
  return !!res?.shown;
}

/**
 * Lowers the on-screen keyboard (Android; mobile/soft-keyboard.js). False
 * where there is no tablet shell or nothing was lowered.
 */
export async function mobileHideKeyboard() {
  if (!isMobile() || !getTauriCore()) return false;
  const res = await documentOp('hideKeyboard', {});
  return !!res?.hidden;
}

// Get Tauri APIs from global object
function getTauriWindow() {
  if (!isTauri()) return null;
  return window.__TAURI__.window;
}

function getTauriCore() {
  if (!isTauri()) return null;
  return window.__TAURI__.core;
}

// Window controls
let windowTitle = '';

/** The system window title (the native title set at build time names Foundation). */
export async function setWindowTitle(title) {
  const win = getTauriWindow();
  if (!win || !title || title === windowTitle) return;
  windowTitle = title;
  try { await win.getCurrentWindow().setTitle(title); } catch { windowTitle = ''; }
}

export async function minimizeWindow() {
  if (!isTauri()) return;
  const win = getTauriWindow();
  if (win) {
    const currentWindow = win.getCurrentWindow();
    await currentWindow.minimize();
  }
}

export async function maximizeWindow() {
  if (!isTauri()) return;
  const win = getTauriWindow();
  if (win) {
    const currentWindow = win.getCurrentWindow();
    const isMaximized = await currentWindow.isMaximized();
    if (isMaximized) {
      await currentWindow.unmaximize();
    } else {
      await currentWindow.maximize();
    }
  }
}

export async function closeWindow() {
  if (!isTauri()) return;
  const win = getTauriWindow();
  if (win) {
    const currentWindow = win.getCurrentWindow();
    await currentWindow.destroy();
  }
}

// Fullscreen
export async function isWindowFullscreen() {
  if (!isTauri()) {
    return !!document.fullscreenElement;
  }
  const win = getTauriWindow();
  if (!win) return false;
  try {
    return await win.getCurrentWindow().isFullscreen();
  } catch { return false; }
}

export async function setWindowFullscreen(enabled) {
  if (!isTauri()) {
    if (enabled) {
      try { await document.documentElement.requestFullscreen?.(); } catch {}
    } else if (document.fullscreenElement) {
      try { await document.exitFullscreen?.(); } catch {}
    }
    return;
  }
  const win = getTauriWindow();
  if (!win) return;
  try {
    await win.getCurrentWindow().setFullscreen(!!enabled);
  } catch (e) { console.error('setFullscreen failed', e); }
}

export async function toggleWindowFullscreen() {
  const cur = await isWindowFullscreen();
  await setWindowFullscreen(!cur);
  return !cur;
}

// File dialogs - using Tauri commands since plugin APIs may not be globally available
//
// Performance note (Windows): the first call to dialog.open() in a process is
// always slow (1–3 s) because IFileOpenDialog/CoCreateInstance has to load
// shell32.dll + comdlg32.dll + every shell extension DLL (OneDrive, AV hooks,
// cloud providers, etc.). Subsequent calls are much faster (~100–300 ms). We
// can't avoid the cold-start cost in the dialog plugin itself (rfd 0.16 calls
// CoInitializeEx + CoCreateInstance fresh every call), but we mitigate two
// things here:
//   1) Pass a `defaultPath` derived from the most-recently-opened file's
//      directory — saves Windows from enumerating Documents or the install
//      dir as the cold default.
//   2) Pre-warm shell32 at app idle (see `prewarmFileDialog()` below) so the
//      first user click pays only the enumeration cost, not the DLL load.
// Timings are logged when `localStorage.openPdfStudio.debugDialog === '1'`.
export async function openFileDialog(extensions, options = {}) {
  if (isTauri() && isMobile()) {
    // Other files than drawings (XFDF, JSON, images): the general picker,
    // read once under its grant (mobile/field-bridge.js pickDeviceFiles).
    // A drawing goes through the document picker (mobile/pick-route.js).
    const onlyPdf = (await import('../mobile/pick-route.js')).isDrawingPick(extensions);
    if (!onlyPdf) {
      const { pickDeviceFiles } = await import('../mobile/field-bridge.js');
      const files = await pickDeviceFiles(extensions, { multiple: !!options.multiple });
      if (!files.length) return null;
      return options.multiple ? files.map((f) => f.uri) : files[0].uri;
    }
    // One PDF from the system picker (documents provider, Drive, ...).
    const uri = await mobileDocumentPick();
    if (!uri) return null;
    return options.multiple ? [uri] : uri;
  }
  if (isTauri()) {
    const filters = extensions
      ? [{ name: 'Files', extensions }]
      : [{ name: 'PDF Files', extensions: ['pdf'] }];

    const dbg = (() => { try { return localStorage.getItem('openPdfStudio.debugDialog') === '1'; } catch { return false; } })();
    const t0 = dbg ? performance.now() : 0;

    // Try using the dialog plugin via window.__TAURI__.dialog
    if (window.__TAURI__.dialog) {
      try {
        // With { multiple: true } the Tauri dialog resolves to an array of
        // paths (or null on cancel); callers that pass options.multiple must
        // handle both shapes.
        const args = { multiple: !!options.multiple, filters };
        if (options.defaultPath) args.defaultPath = options.defaultPath;
        const result = await window.__TAURI__.dialog.open(args);
        if (dbg) console.log(`[openFileDialog] dialog.open resolved in ${(performance.now() - t0).toFixed(0)}ms (result=${result ? 'picked' : 'cancelled'})`);
        return result;
      } catch (e) {
        console.error('Dialog plugin error:', e);
      }
    }

    // Fallback: use invoke to call a custom command
    return await invoke('open_file_dialog');
  }

  // Web fallback: use HTML <input type="file">
  const accept = extensions
    ? extensions.map(e => '.' + e).join(',')
    : '.pdf';
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (options.multiple) input.multiple = true;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      document.body.removeChild(input);
      if (files.length === 0) { resolve(null); return; }
      if (Number.isFinite(options.maxBytes) && files.some(file => file.size > options.maxBytes)) {
        reject(new Error(`Selected file exceeds the ${options.maxBytes}-byte limit.`));
        return;
      }
      const names = files.map(file => cacheWebFile(file.name, file));
      // Mirror the Tauri dialog contract: array when multiple was requested,
      // single name otherwise.
      resolve(options.multiple ? names : names[0]);
    });
    input.addEventListener('cancel', () => {
      document.body.removeChild(input);
      resolve(null);
    });
    document.body.appendChild(input);
    input.click();
  });
}

// A cancelled Save dialog resolves to null. Callers that can show a
// retryable error can opt into a rejection when the picker itself fails.
export async function saveFileDialog(defaultPath, filters, { throwOnError = false } = {}) {
  if (isTauri() && isMobile()) {
    // The system "create document" picker, suggesting the file name only,
    // with the filter's extension when the name has none.
    let name = defaultPath ? extractFileName(defaultPath) : 'document.pdf';
    const ext = filters?.[0]?.extensions?.find((e) => e && e !== '*');
    if (ext && !/\.[a-z0-9]+$/i.test(name)) name = `${name}.${ext}`;
    return await mobileDocumentCreate(name);
  }
  if (isTauri()) {
    if (!filters) {
      filters = [{ name: 'PDF Files', extensions: ['pdf'] }];
    }

    // Try using the dialog plugin
    if (window.__TAURI__.dialog) {
      try {
        const result = await window.__TAURI__.dialog.save({
          defaultPath: defaultPath,
          filters: filters
        });
        return result;
      } catch (e) {
        if (throwOnError) throw e;
        console.error('Dialog plugin error:', e);
      }
    }

    if (throwOnError) throw new Error('The Save dialog is unavailable.');
    return null;
  }

  // Web fallback: return the suggested filename (writeBinaryFile will trigger download)
  return defaultPath || 'document.pdf';
}

// Folder picker dialog
export async function openFolderDialog(title) {
  // A tablet: the system folder picker; the folder (a tree URI) is kept
  // with a lasting grant (sets/set-folder.js).
  if (isTauri() && isMobile()) {
    const { pickSetFolder } = await import('../sets/set-folder.js');
    return await pickSetFolder();
  }
  if (!isTauri()) return null;

  if (window.__TAURI__.dialog) {
    try {
      // The folder and everything below it: exports, batch outputs and set
      // copies write into subfolders of the picked folder.
      const result = await window.__TAURI__.dialog.open({
        directory: true,
        recursive: true,
        multiple: false,
        title: title || 'Select Folder'
      });
      return result;
    } catch (e) {
      console.error('Dialog plugin error:', e);
    }
  }

  return null;
}

// File system operations
export async function readBinaryFile(path) {
  // Web fallback: check the in-memory file cache first
  if (!isTauri()) {
    const cached = _webFileCache.get(path);
    if (!cached) return null;
    return cached instanceof Uint8Array ? cached : new Uint8Array(await cached.arrayBuffer());
  }

  if (isContentUri(path)) return await mobileDocumentRead(path);

  // Use the fs plugin directly
  if (window.__TAURI__.fs) {
    return await window.__TAURI__.fs.readFile(path);
  }

  throw new Error('FS plugin not available');
}

export async function writeBinaryFile(path, data) {
  if (!isTauri()) {
    // Web fallback: trigger a browser download
    const fileName = path.replace(/^.*[\\/]/, '') || 'download';
    const ext = fileName.split('.').pop()?.toLowerCase();
    const mimeMap = {
      pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg',
      jpeg: 'image/jpeg', csv: 'text/csv', json: 'application/json', xfdf: 'application/xml',
      xml: 'application/xml',
      odt: 'application/vnd.oasis.opendocument.text',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
    const blob = new Blob([data], { type: mimeMap[ext] || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  }

  if (isContentUri(path)) return await mobileDocumentWrite(path, data);

  // Use the fs plugin directly - no fallback to slow base64 method
  if (window.__TAURI__.fs) {
    await window.__TAURI__.fs.writeFile(path, data);
    return true;
  }

  throw new Error('FS plugin not available');
}

// PDF saves must never truncate the original before all bytes are safely staged.
// `expect` ({ length, head, tail, probe }, pdf/disk-identity.js): what the
// file held when the editor last read or wrote it, as its length and three
// digests. They travel in headers, so the body is the new file itself and no
// second copy of it is made here. The native side then replaces the file
// only if it still is that file, and rejects with a "changed-on-disk" error
// otherwise, leaving it as it is. Without `expect` the destination is
// replaced whatever it holds (a new file, Save As over a file the user chose,
// or an overwrite the user asked for).
export async function writeBinaryFileAtomic(path, data, { expect = null } = {}) {
  if (!isTauri()) return writeBinaryFile(path, data);
  // A content URI: the native side stages the bytes, then replaces the
  // document's content in one write (mobile_document.rs).
  if (isContentUri(path)) return await mobileDocumentWrite(path, data, { expect });
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const mobile = window.__TAURI__?.os?.type?.() === 'android';
  const headers = { 'x-opds-path': encodeURIComponent(path) };
  if (expect) {
    headers['x-opds-expected-len'] = String(expect.length);
    headers['x-opds-expected-head'] = expect.head;
    headers['x-opds-expected-tail'] = expect.tail;
    headers['x-opds-expected-probe'] = expect.probe;
  }
  await getTauriCore().invoke('write_file_atomic', mobile ? { data: Array.from(bytes) } : bytes, { headers });
  return true;
}

// Incremental save: append `extra` to the PDF at `path` only if the file still
// has `original`'s length, first KB and last 64 KB. Rejects with an
// "append-mismatch" error otherwise: the file is not the one the append was
// built on. The caller then writes the whole result, checked against the
// file the editor last read (writeBinaryFileAtomic with `expect`); it never
// writes over a file that changed without the user saying so.
export async function appendBinaryFileAtomic(path, original, extra) {
  if (!isTauri() || isContentUri(path)) throw new Error('append-unavailable');
  const head = original.subarray(0, Math.min(1024, original.length));
  const tail = original.subarray(Math.max(0, original.length - 65536));
  const body = new Uint8Array(head.length + tail.length + extra.length);
  body.set(head, 0);
  body.set(tail, head.length);
  body.set(extra, head.length + tail.length);
  const mobile = window.__TAURI__?.os?.type?.() === 'android';
  await getTauriCore().invoke('append_file_atomic', mobile ? { data: Array.from(body) } : body, {
    headers: {
      'x-opds-path': encodeURIComponent(path),
      'x-opds-expected-len': String(original.length),
      'x-opds-head-len': String(head.length),
      'x-opds-tail-len': String(tail.length),
    },
  });
  return true;
}

export async function fileExists(path) {
  if (!isTauri()) return false;
  // A document Android granted: whether it is still there shows when it is
  // read (a stat of a content URI is not supported).
  if (isContentUri(path)) return true;

  // Try using the fs plugin
  if (window.__TAURI__.fs) {
    try {
      await window.__TAURI__.fs.stat(path);
      return true;
    } catch {
      return false;
    }
  }

  // Fallback: use invoke
  return await invoke('file_exists', { path });
}

// Shell operations
export async function openExternal(url) {
  if (!isTauri()) {
    window.open(url, '_blank');
    return;
  }

  // Android: the shell's opener starts a program, which the app may not;
  // open_url hands the address to the app the platform picks for it (an
  // intent, DocumentPlugin.openLink). Rejects with why (link-open.js).
  if (isMobile()) {
    await invoke('open_url', { url });
    return;
  }

  // Try using the shell plugin
  if (window.__TAURI__.shell) {
    try {
      await window.__TAURI__.shell.open(url);
      return;
    } catch (e) {
      console.error('Shell plugin error:', e);
    }
  }

  // Fallback: use invoke
  await invoke('open_url', { url });
}

// ── Contract van invoke() buiten Tauri ──────────────────────────────────────
// De webversie heeft geen Rust-kant. Een aanroep KAN daar dus niet slagen.
// Tot #456 gaf invoke() dan stil `null` terug: de aanroeper zag geen verschil
// tussen "hier niet beschikbaar", "mislukt" en "Rust gaf echt null terug", dus
// elke knop achter een Rust-opdracht deed niets zonder een woord. Het contract
// is nu één vorm, overal gelijk: de belofte wordt afgewezen met een
// NietInBrowserError. Aanroepers die er iets mee kunnen vangen hem af met
// isNietInBrowser(); de rest laat hem door naar de gewone foutafhandeling.
export const NIET_IN_BROWSER = 'NIET_IN_BROWSER';

export class NietInBrowserError extends Error {
  constructor(command) {
    super(`"${command}" is not available in the browser build`);
    this.name = 'NietInBrowserError';
    this.code = NIET_IN_BROWSER;
    this.command = command;
  }
}

/** Is dit de fout "deze opdracht bestaat niet in de webversie"? */
export function isNietInBrowser(fout) {
  return !!fout && typeof fout === 'object' && fout.code === NIET_IN_BROWSER;
}

// Invoke custom commands
let developmentInvokeProbe = null;

// The global Tauri API is read-only in WebKitGTK. A development MCP probe can
// intercept this app wrapper to hold a real render response across a save.
export function setDevelopmentInvokeProbe(probe) {
  if (!import.meta.env.DEV) throw new Error('Development invoke probe unavailable');
  developmentInvokeProbe = probe;
}

export async function invoke(cmd, args = {}) {
  const core = getTauriCore();
  if (!core) throw new NietInBrowserError(cmd);
  // A native command cannot open a content:// document by path: answer as
  // the browser build does, so the caller takes its in-page route.
  if (isContentUri(args?.path)) throw new NietInBrowserError(cmd);
  if (developmentInvokeProbe) {
    return developmentInvokeProbe(cmd, args, () => core.invoke(cmd, args));
  }
  return await core.invoke(cmd, args);
}

// File access (src-tauri/src/fs_authority.rs). The page cannot widen the
// filesystem scope to a path of its choosing: a file is usable when a native
// dialog, a drop, an OS open or a native command brought it in, or when the
// user opened it in an earlier session. With `prompt`, other existing files
// are listed in one native confirmation. Resolves to one boolean per path;
// outside the desktop app every path counts as usable.
export async function authorizePaths(paths, { prompt = false } = {}) {
  const list = (Array.isArray(paths) ? paths : [paths]).map(String);
  if (!isTauri() || !list.length) return list.map(() => true);
  // A content URI is usable once the system granted it (picker, "Open with").
  if (list.every(isContentUri)) return list.map(() => true);
  try {
    const answers = await invoke('authorize_paths', { paths: list, prompt: !!prompt });
    return list.map((_, i) => !!answers?.[i]);
  } catch {
    return list.map(() => false);
  }
}

/**
 * authorizePaths for one path, with the reason: 'granted', 'declined' (the
 * user said no), 'missing' (nothing there) or 'refused'.
 */
export async function authorizePathState(path, { prompt = false } = {}) {
  if (!path) return 'refused';
  if (!isTauri() || isContentUri(path)) return 'granted';
  try {
    const [answer] = await invoke('authorize_paths', { paths: [String(path)], prompt: !!prompt, explain: true });
    return typeof answer === 'string' ? answer : 'refused';
  } catch {
    return 'refused';
  }
}

/**
 * Rename an authorized file to `name` in its own folder (a bare file name;
 * nothing may exist there yet). Returns the new path.
 */
export async function renameBeside(path, name) {
  return await invoke('rename_beside', { path, name });
}

/** authorizePaths for one path: whether it may be used now. */
export async function authorizePath(path, options = {}) {
  if (!path) return false;
  return (await authorizePaths([path], options))[0];
}

/**
 * Create a NEW, empty output file `name` beside an authorized `source` (a
 * bare file name; nothing may exist there yet) and grant it. Returns its
 * path; a name that is taken is refused.
 */
export async function allowNewSibling(source, name) {
  return await invoke('allow_new_sibling', { source, name });
}

/**
 * Make `path` writable for a batch output: an authorized path as it is, or
 * a new file beside one of `sources` in the same folder. Resolves to whether
 * the path may now be written.
 */
export async function authorizeOutput(path, sources = []) {
  if (!isTauri()) return true;
  if (await authorizePath(path)) return true;
  const folder = (p) => String(p).replace(/[\\/][^\\/]*$/, '');
  const source = sources.find((s) => s && folder(s) === folder(path));
  if (!source) return false;
  try { await allowNewSibling(source, extractFileName(path)); return true; } catch { return false; }
}

// App-datamap (kaders, onderhoeken). Gaat via Rust zodat een testinstantie
// met OPDS_DATA_DIR niet in het profiel van de gebruiker leest of schrijft;
// terugval op Tauri's appDataDir voor oudere backends.
export async function getAppDataDir() {
  const t = typeof window !== 'undefined' ? window.__TAURI__ : null;
  try {
    const map = await t?.core?.invoke('app_data_dir_effectief');
    if (map) return map;
  } catch { /* commando onbekend: terugval */ }
  return t.path.appDataDir();
}

// Get app version for display.
// The version the window title shows (core/app-version.js): the build's
// version (the release's when the build is a release, else package.json's;
// core/shown-version.js), and in a packaged app the native app's own version
// where that differs. In dev it tracks the source and refreshes on a Vite
// (re)start, whereas the Tauri runtime getVersion() reflects the COMPILED
// binary, which stays stale until a full Rust rebuild. Fall back to the
// Tauri runtime value only if no version is known yet.
export async function getAppVersion() {
  // In dev kan de live gesynchroniseerde versie nieuwer zijn dan het
  // Vite-define (zie core/app-version.js).
  if (typeof window !== 'undefined' && window.__APP_VERSION__) {
    return window.__APP_VERSION__;
  }
  if (typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__) {
    return __APP_VERSION__;
  }
  if (isTauri()) {
    try {
      return await window.__TAURI__.app.getVersion();
    } catch {
      return null;
    }
  }
  return null;
}

// Check if running in dev/debug mode
export async function isDevMode() {
  try {
    return await invoke('is_dev_mode') === true;
  } catch {
    return false;
  }
}

// Get files opened via command line
export async function getOpenedFiles() {
  return await invoke('get_opened_file');
}

// Session management
//
// In de browser bewaart de sessie NIETS (#456). Wat de app daar bewaarde waren
// bestandsnamen, en een naam alleen opent niets: de bytes staan enkel in het
// geheugen van dat tabblad. Tabbladen die nergens naar wijzen zijn erger dan
// een lege start, en de bestandsnamen van de gebruiker horen niet ongevraagd
// in de browseropslag achter te blijven. Zie js/core/sessie-herstel.js.
const WEB_SESSIE_SLEUTEL = 'pdfStudioSession';

export async function saveSession(data) {
  if (!isTauri()) {
    // Ook een eerder bewaarde sessie opruimen.
    try { localStorage.removeItem(WEB_SESSIE_SLEUTEL); } catch { /* ignore */ }
    return;
  }
  return await invoke('save_session', { data: JSON.stringify(data) });
}

export async function loadSession() {
  if (!isTauri()) return null;
  const result = await invoke('load_session');
  if (result) {
    try {
      return JSON.parse(result);
    } catch {
      return null;
    }
  }
  return null;
}

// Preferences file storage (Rust-backed, survives WebView2 data clears)
export async function savePreferencesFile(data) {
  return await invoke('save_preferences', { data: JSON.stringify(data) });
}

export async function loadPreferencesFile() {
  const result = await invoke('load_preferences');
  if (result) {
    try { return JSON.parse(result); } catch { return null; }
  }
  return null;
}

// Symboolcatalogi als losse bestanden naast preferences.json (#354) —
// alleen in Tauri; de browser-variant houdt catalogi inline in preferences.
export async function saveCatalogFile(id, data) {
  return await invoke('save_catalog', { id, data: JSON.stringify(data) });
}

export async function loadCatalogFile(id) {
  const result = await invoke('load_catalog', { id });
  if (result) {
    try { return JSON.parse(result); } catch { return null; }
  }
  return null;
}

export async function deleteCatalogFile(id) {
  try { return await invoke('delete_catalog', { id }); } catch { return false; }
}

// Get system username
export async function getUsername() {
  const result = await invoke('get_username');
  return result || 'User';
}

// Check if this app is the default PDF handler
export async function isDefaultPdfApp() {
  try {
    return await invoke('is_default_pdf_app') === true;
  } catch {
    return false;
  }
}

// Open Windows Default Apps settings page
export async function openDefaultAppsSettings() {
  try {
    return await invoke('open_default_apps_settings');
  } catch (e) {
    console.warn('Failed to open default apps settings:', e);
    return false;
  }
}

// Download a PDF from URL to a temp file
export async function downloadPdfFromUrl(url) {
  return await invoke('download_pdf_from_url', { url });
}

// List PDF files in a directory
export async function listPdfFiles(dir) {
  // A set folder on a tablet: its PDFs as document URIs (names remembered).
  if (isContentUri(dir)) {
    const { listSetFolder } = await import('../sets/set-folder.js');
    return (await listSetFolder(dir, { refresh: true })).map((f) => f.uri);
  }
  return await invoke('list_pdf_files', { dir });
}

// File locking - prevent other apps from writing to an open file
export async function lockFile(path) {
  if (isContentUri(path)) return false; // no file lock through a content URI
  try {
    return await invoke('lock_file', { path });
  } catch (e) {
    console.warn('Failed to lock file:', e);
    return false;
  }
}

export async function renameFile(oldPath, newPath) {
  return await invoke('rename_file', { oldPath, newPath });
}

export async function unlockFile(path) {
  if (isContentUri(path)) return false;
  try {
    return await invoke('unlock_file', { path });
  } catch (e) {
    console.warn('Failed to unlock file:', e);
    return false;
  }
}
