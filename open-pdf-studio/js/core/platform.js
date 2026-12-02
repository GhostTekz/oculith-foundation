/**
 * Tauri API wrapper module
 * Provides a unified interface for Tauri 2.x APIs
 * Uses the global __TAURI__ object instead of ES module imports
 * Falls back to Web APIs when running in a browser (non-Tauri)
 */

// ── Web file cache ──────────────────────────────────────────────────────────
// When running in a browser, files opened via <input type="file"> are stored
// here so that readBinaryFile() can retrieve them by name.
const _webFileCache = new Map(); // filename -> Uint8Array

/**
 * Leg bytes onder een bestandsnaam klaar voor readBinaryFile(). Dit is de
 * in-geheugenroute van de webversie: de bestandskiezer gebruikt hem, en sinds
 * #456 ook slepen en neerzetten, zodat er één route te onderhouden is.
 * @returns {string} de naam waaronder de bytes klaarstaan
 */
export function cacheWebFile(name, data) {
  _webFileCache.set(name, data instanceof Uint8Array ? data : new Uint8Array(data));
  return name;
}

// Extract a display-friendly file name from a path or content:// URI
export function extractFileName(pathOrUri) {
  if (!pathOrUri) return 'Document';
  // content:// URIs: try to decode and extract last segment
  if (pathOrUri.startsWith('content://')) {
    const decoded = decodeURIComponent(pathOrUri);
    // Try common patterns: .../document/primary:Download/file.pdf or raw:/storage/.../file.pdf
    const match = decoded.match(/[/:]([^/:]+\.pdf)$/i);
    if (match) return match[1];
    // Fallback: last path segment
    const segments = decoded.split(/[/:]+/).filter(Boolean);
    return segments[segments.length - 1] || 'Document';
  }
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
  if (new URLSearchParams(window.location.search).has('mobile')) {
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
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []);
      document.body.removeChild(input);
      if (files.length === 0) { resolve(null); return; }
      if (Number.isFinite(options.maxBytes) && files.some(file => file.size > options.maxBytes)) {
        reject(new Error(`Selected file exceeds the ${options.maxBytes}-byte limit.`));
        return;
      }
      const names = [];
      for (const file of files) {
        const data = new Uint8Array(await file.arrayBuffer());
        _webFileCache.set(file.name, data);
        names.push(file.name);
      }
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

export async function saveFileDialog(defaultPath, filters) {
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
        console.error('Dialog plugin error:', e);
      }
    }

    return null;
  }

  // Web fallback: return the suggested filename (writeBinaryFile will trigger download)
  return defaultPath || 'document.pdf';
}

// Folder picker dialog
export async function openFolderDialog(title) {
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
    if (cached) return cached;
    return null;
  }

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

  // Use the fs plugin directly - no fallback to slow base64 method
  if (window.__TAURI__.fs) {
    await window.__TAURI__.fs.writeFile(path, data);
    return true;
  }

  throw new Error('FS plugin not available');
}

// PDF saves must never truncate the original before all bytes are safely staged.
export async function writeBinaryFileAtomic(path, data) {
  if (!isTauri()) return writeBinaryFile(path, data);
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const mobile = window.__TAURI__?.os?.type?.() === 'android';
  await getTauriCore().invoke('write_file_atomic', mobile ? { data: Array.from(bytes) } : bytes, {
    headers: { 'x-opds-path': encodeURIComponent(path) },
  });
  return true;
}

// Incremental save: append `extra` to the PDF at `path` only if the file still
// has `original`'s length, first KB and last 64 KB. Rejects with an
// "append-mismatch" error otherwise (the caller then writes the whole file).
export async function appendBinaryFileAtomic(path, original, extra) {
  if (!isTauri()) throw new Error('append-unavailable');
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
  if (!isTauri()) return 'granted';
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
// Prefer the build-time version that Vite bakes in from package.json. In dev
// this tracks the source and refreshes on a Vite (re)start, whereas the Tauri
// runtime getVersion() reflects the COMPILED binary, which stays stale until a
// full Rust rebuild — the reason the title kept showing the previous version
// after a version bump. In a release build both values are identical (the bump
// syncs package.json and tauri.conf.json), so there is no downside. Fall back
// to the Tauri runtime value only if the build-time define is somehow absent.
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
  return await invoke('list_pdf_files', { dir });
}

// File locking - prevent other apps from writing to an open file
export async function lockFile(path) {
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
  try {
    return await invoke('unlock_file', { path });
  } catch (e) {
    console.warn('Failed to unlock file:', e);
    return false;
  }
}
