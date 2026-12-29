/**
 * PDF Annotator - Main Entry Point
 *
 * Single Solid.js render() call mounts the entire UI tree.
 * Canvas/PDF operations remain vanilla JS.
 */

// Local startup diagnostics use allowlisted phases and Rust-side redaction.
// They contain no document names or full local paths.
function recordStartupDiagnostic(phase, detail) {
  try {
    window.__TAURI__?.core?.invoke?.('startup_diagnostic', { phase, detail });
  } catch { /* diagnostics must never throw */ }
}

recordStartupDiagnostic('frontend-boot-start');
watchErrors();

window.addEventListener('error', (e) => {
  recordStartupDiagnostic('frontend-error', e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  recordStartupDiagnostic('frontend-rejection', String(e.reason?.message || e.reason));
});

// Core modules
// pdf-lib's parse and save pauses, set once for every caller (before any load).
import './pdf/pdf-lib-tempo.js';
import { startPerf } from './core/perf.js';
import { watchErrors } from './core/problem-log.js';
import { bootMark, bootMarkFrame } from './core/boot-timeline.js';
import { state } from './core/state.js';
import { edition } from './editions/active.js';
import { assertEditionContract } from './editions/contract.js';
import { registerTemplate } from './symbols/registry.js';
import { restoreCodeTables } from './solid/stores/codeTablesStore.js';
import { loadPreferences, savePreferences } from './core/preferences.js';
import { refreshDefaultAuthor } from './core/default-author.js';
import { initDomElements } from './ui/dom-elements.js';
import { initPropertiesPanel } from './ui/panels/properties-panel.js';
import { initToolPalette } from './solid/components/ToolPalette.jsx';
import { initSymbolPalette } from './solid/stores/symbolStore.js';
import { initSymbolLibrary } from './symbols/symbol-library.js';
import { restoreWorkspaceProfile } from './solid/stores/workspaceProfiles.js';
import { restoreWorkspaceLayout } from './solid/stores/workspaceLayout.js';
import { initSteelCatalogs } from './symbols/steel-catalog-store.js';
import { initLineworkCatalogs } from './symbols/linework-catalog-store.js';
import { initPaletteOrder } from './solid/stores/paletteOrder.js';
import { initPlugins } from './plugins/plugin-manager.js';

// UI initialization
import { initMenus } from './ui/chrome/menus.js';
import { initFullscreen } from './ui/chrome/fullscreen.js';
import { initContextMenus } from './ui/chrome/context-menus.js';
import { initAnnotationsList } from './ui/panels/annotations-list.js';
import { initAttachments } from './ui/panels/attachments.js';
import { initLinks } from './ui/panels/links.js';
import { initBookmarks } from './ui/panels/bookmarks.js';
import { initLeftPanel } from './ui/panels/left-panel.js';

// Event setup
import { setupEventListeners } from './ui/setup.js';

// Reactive cursor (single source of truth for the PDF area cursor)
import { initCursor } from './ui/cursor.js';

// PDF operations (for handling file drops from command line args)
import { loadPDF, loadPDFIfNeeded } from './pdf/loader.js';
import { createFileOpenQueue } from './pdf/queued-load.js';
import { fitPage } from './pdf/renderer.js';

// Text selection
import { initTextSelection } from './text/text-selection.js';

// Tab management
import { initTabs, createTab, switchToTab, closeActiveTab } from './ui/chrome/tabs.js';

// Search/Find
import { initFindBar, applySourcePreferences } from './search/find-bar.js';

// Font utilities
import { initFontDropdowns } from './utils/fonts.js';

// Auto-update

// Console capture for the MCP bridge and MiniLog: installed at startup, the
// bridge itself (`mcp:*` event listeners for the in-process MCP server) is
// loaded on demand below.
import './core/console-ring.js';

// i18n
import './i18n/config.js';

// Solid.js
import { render } from 'solid-js/web';
import App from './solid/App.jsx';

// Recent files (mobile)
import { addRecentFile } from './mobile/recent-files.js';

// Tauri API
import { setWindowTitle, isTauri, isMobile, isDevMode, getOpenedFiles, loadSession, saveSession, fileExists, authorizePaths, isDefaultPdfApp, openDefaultAppsSettings, extractFileName, adoptOpenedDocuments } from './core/platform.js';
import { sessieHerstelBeleid } from './core/sessie-herstel.js';
import { endCrashRecovery, offerCrashRecovery, startCrashRecoveryAutosave, takeWebviewTermination } from './core/crash-recovery-runtime.js';
import { markStartRestored } from './core/start-restored.js';
import { rendererWasGone } from './core/unclean-end.js';

// Android: the app was restarted because its page's web process died.
let endedUncleanly = false;
import { setupAddonFileOpen } from './core/addon-file-install.js';
import { hasCapability, fullEditorUi } from './core/capabilities.js';
import { startupUpdateCheckWanted, updaterConfigured } from './ui/chrome/update-check-policy.js';

assertEditionContract(edition);
for (const template of edition.symbolTemplates) registerTemplate(template);

// Open PDF files: tabs created instantly, loads serialized through ONE global
// queue - also across separate openFiles() calls (the Windows single-instance
// plugin sends a separate open-files event per file). The loop itself lives in
// queued-load.js, where it runs in a unit test against a real store.
const openFiles = createFileOpenQueue({
  documents: () => state.documents,
  createTab,
  switchToTab,
  loadPDF,
  onLoaded: (filePath) => addRecentFile(filePath, extractFileName(filePath)),
});

// Register open-files listener immediately (before init) so events from the
// single-instance plugin are never lost. Queue files until the app is ready.
let appReady = false;
let pendingOpenFiles = [];
if (window.__TAURI__?.event) {
  window.__TAURI__.event.listen('open-files', async (event) => {
    if (!Array.isArray(event.payload)) return;
    // A document from another app is kept (adoptOpenedDocuments).
    const files = await adoptOpenedDocuments(event.payload);
    if (appReady) {
      openFiles(files);
    } else {
      pendingOpenFiles.push(...files);
    }
  });
}

// Disable default browser context menu
function disableDefaultContextMenu() {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
      return;
    }
    e.preventDefault();
  });
}

// Block browser/webview default shortcuts in production (Ctrl+I, Ctrl+U, Ctrl+G, etc.)
function disableBrowserShortcuts() {
  document.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (!ctrl) return;

    // In een tekstinvoer (input/textarea/contenteditable zoals de PDF-tekst-
    // editor) horen Ctrl+I (cursief) en co bij het bewerken — niet blokkeren.
    const inTekstinvoer = e.target.matches('input, textarea') || e.target.isContentEditable;

    // Browser shortcuts to block: inspect (I/Shift+I), view source (U), find (G/Shift+G), console (J)
    const blocked = ['i', 'u', 'g', 'j'];
    if (blocked.includes(e.key.toLowerCase()) && !inTekstinvoer) {
      e.preventDefault();
    }
    // Ctrl+P: suppress the WebView2 NATIVE print dialog (it fires as a
    // browser accelerator that the app's bubble-phase handler is too late to
    // stop) and open OUR print dialog instead. Same capture-phase
    // preventDefault that already suppresses the other accelerators above.
    if (e.key.toLowerCase() === 'p' && !e.shiftKey && !e.altKey && !e.target.matches('input, textarea')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      import('./ui/chrome/dialogs.js').then(({ showPrintDialog }) => showPrintDialog());
      return;
    }
    // Ctrl+Shift+I (DevTools), Ctrl+Shift+J (Console), Ctrl+Shift+C (Inspect element)
    if (e.shiftKey && ['I', 'J', 'C'].includes(e.key)) {
      e.preventDefault();
    }
    // F5 refresh, Ctrl+R refresh (allow in dev mode)
    if ((e.key === 'r' || e.key === 'R') && !window.__devMode) {
      e.preventDefault();
    }
  }, true);

  // Block F5/F12 at capture phase
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F5') {
      e.preventDefault();
    }
  }, true);
}

// Initialize application
async function init() {
  bootMark('editor-init');
  document.title = edition.productName;
  // The main window's system title; other windows keep their own.
  if (!new URLSearchParams(location.search).get('view')) setWindowTitle(edition.productName);
  document.querySelector('link[rel="icon"]')?.setAttribute('href', edition.faviconPath);
  document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href', edition.appleIconPath);
  // Dev: versienummer live uit package.json zodat de titelbalk na een
  // versie-bump klopt zonder Vite-herstart.
  // A packaged app: its own version, where the build's differs from it.
  import('./core/app-version.js').then((m) => { m.initDevVersionSync(); m.initPackagedVersionSync(); }).catch(() => {});
  const mobile = isMobile();

  // STANDALONE PRINT-QUEUE WINDOW (?view=printqueue): a separate Tauri window
  // opened by the print-catch watcher. Renders ONLY the catch/merge UI — no
  // ribbon, no document workspace, no worker pool usage — so it works as its
  // own window beside the main app instead of as an integrated dialog.
  if (new URLSearchParams(location.search).get('view') === 'printqueue') {
    if (!mobile) disableDefaultContextMenu();
    try { await loadPreferences(); } catch (_) {}
    const { default: PrintQueueWindow } = await import('./solid/components/PrintQueueWindow.jsx');
    render(() => PrintQueueWindow(), document.getElementById('app-root'));
    recordStartupDiagnostic('frontend-ready');
    return;
  }

  // Per-operation timings and the stall counter (js/core/perf.js).
  startPerf();

  // Disable context menu on desktop only (long-press is expected on mobile)
  if (!mobile) {
    disableDefaultContextMenu();
  }

  // Set dev mode flag before blocking shortcuts (allows Ctrl+R refresh in dev)
  if (isTauri()) {
    window.__devMode = await isDevMode();
  }

  // Block browser shortcuts (Ctrl+I, Ctrl+U, F5, etc.)
  if (isTauri() && !mobile) {
    disableBrowserShortcuts();
  }

  // Load user preferences (before render so theme is applied)
  await loadPreferences();
  restoreCodeTables();
  await refreshDefaultAuthor();
  // Panel hosts, toolbars and profile (workspaceLayout.js), before the first
  // render so the hosts mount in their saved layout.
  restoreWorkspaceLayout();
  // AI-koppeling volgens de instelling (niet wachten: bindt alleen een poort).
  if (hasCapability('mcp')) import('./core/mcp-koppeling.js').then(m => m.pasMcpInstellingToe());

  // Register count symbols before the Tool Chest validates saved presets
  // on first render. Installing the starter sets can finish asynchronously.
  initSymbolLibrary().catch(e => console.warn('symbol library', e));

  // Single render call — mounts the entire UI tree
  // render() is synchronous, so DOM elements exist immediately after
  bootMark('before-render');
  render(() => App(), document.getElementById('app-root'));
  recordStartupDiagnostic('frontend-rendered');
  bootMark('rendered');
  bootMarkFrame('first-frame');

  // Restore properties panel visibility from preferences
  initPropertiesPanel();

  // Restore tool palette visibility, mode and position from preferences
  initPaletteOrder();
  initToolPalette();
  initSymbolPalette();
  restoreWorkspaceProfile();

  // Re-register downloaded parametric steel catalogs from preferences so the
  // palette entries (parametricId) resolve to templates after a restart.
  initSteelCatalogs();
  initLineworkCatalogs();

  // Load installed plugins (extension palettes, custom annotation types, etc.)
  initPlugins();

  // Tablet: keep the screen on while a drawing is worked on, and place a
  // camera photo the previous run did not get to (js/mobile/).
  // Company tablet presets (managed configurations) before the rest uses the preferences.
  if (hasCapability('managedConfig') && isTauri()) {
    import('./core/managed-config.js').then(m => m.installManagedConfig()).catch(e => console.warn('managed config', e));
  }
  if (hasCapability('keepAwake') && isTauri()) {
    import('./mobile/keep-awake.js').then(m => m.installKeepAwake()).catch(e => console.warn('keep-awake', e));
  }
  if (hasCapability('camera') && isTauri()) {
    import('./mobile/camera-actions.js').then(m => m.recoverCameraPhoto()).catch(() => {});
  }

  // Screenshot-annotate mode: wire the PrtScn hotkey event and apply the
  // (opt-in) preference. No-op outside Tauri. Lazy so it never blocks startup.
  if (hasCapability('screenshotHotkey')) {
    import('./tools/screenshot-annotate.js')
      .then(m => m.initScreenshotAnnotate())
      .catch(() => {});
  }

  // Wire the MCP <-> WebView bridge early. The bridge is just
  // event-listener registration on window.__TAURI__.event — it does not need
  // the window to be visible or DOM-ready. Wiring it here means the in-process
  // MCP server's `app_*` tools are available during the remaining startup.
  // Inert outside Tauri. Loaded on demand: the bridge is a large module that
  // the editor's first paint does not need, and the web build never loads it.
  if (window.__TAURI__?.core?.invoke && hasCapability('mcp')) {
    import('./mcp-bridge.js')
      .then(m => m.initMcpBridge())
      .catch(e => console.warn('initMcpBridge failed:', e));
  }

  // "Open PDF Printer" job queue: watch the spool so prints from ANY
  // application pop the in-app sort/merge dialog. No-op when the virtual
  // printer isn't installed.
  if (hasCapability('print')) {
    import('./solid/stores/printQueueStore.js')
      .then(m => m.startPrintQueueWatcher())
      .catch(() => {});

    // Lazy-load printer enumeration so the print dialog shows the OS default
    // printer instantly (Ctrl+P) instead of waiting on PowerShell/lpstat.
    import('./solid/stores/printerStore.js')
      .then(m => m.loadPrinters())
      .catch(() => {});
  }

  // The native window is visible from creation; frontend startup cannot keep
  // it hidden. Now that Solid has rendered, grab canvas and container refs.
  initDomElements();

  // Wire the reactive cursor — runs once, then updates the .main-view cursor
  // automatically whenever any cursor-relevant state changes.
  initCursor();

  // The editor's UI modules: the desktop and tablets (a phone has the small
  // viewer, MobileApp.jsx).
  if (fullEditorUi()) {
    initMenus();
    initFullscreen();
    initContextMenus();
    initAnnotationsList();
    initAttachments();
    initLinks();
    initBookmarks();
    initLeftPanel();
    initFindBar();
    applySourcePreferences();
    initFontDropdowns();
  }

  // Initialize text selection
  initTextSelection();

  // Initialize tab management
  initTabs();

  // Setup all event listeners
  setupEventListeners();

  // Setup session save on window close (desktop only — Android lifecycle handles this)
  if (!mobile) {
    setupSessionSaveOnClose();
  }

  // Listen for deep-link events on mobile (Android intent to open PDF)
  if (mobile && isTauri() && window.__TAURI__?.event) {
    try {
      window.__TAURI__.event.listen('deep-link://new-url', async (event) => {
        try {
          const urls = event.payload;
          if (urls && urls.length > 0) {
            let filePath = urls[0];
            // Strip file:// prefix if present
            if (filePath.startsWith('file://')) {
              filePath = decodeURIComponent(filePath.replace('file://', ''));
            }
            // Accept content:// URIs directly (Android picker uses opaque IDs that don't end in .pdf)
            if (filePath.startsWith('content://') || filePath.toLowerCase().endsWith('.pdf')) {
              const { index } = createTab(filePath);
              await new Promise(r => setTimeout(r, 0));
              initDomElements();
              // The same file tapped again is already open: only show it. A
              // reload would drop its unsaved annotations and undo history.
              if (await loadPDFIfNeeded(filePath, index)) await fitPage();
              addRecentFile(filePath, extractFileName(filePath));
            }
          }
        } catch (e) {
          console.warn('Failed to handle deep-link:', e);
        }
      });
    } catch (e) {
      console.warn('Failed to setup deep-link listener:', e);
    }
  }

  // Check for file passed as command line argument
  const hasCommandLineFile = await checkCommandLineArgs();

  // Drain any files queued by the single-instance plugin before the app was ready
  if (pendingOpenFiles.length > 0 && !hasCommandLineFile) {
    openFiles(pendingOpenFiles);
  }
  pendingOpenFiles = [];
  appReady = true;

  // Add-on files opened with the app: ask, install, then offer a restart.
  setupAddonFileOpen();

  // Detached-window mode: a detached document window is its OWN app process,
  // launched by `spawn_window_with_pdf` with the PDF path as a command-line
  // argument and `OPDS_DETACHED=1` in its env. The PDF therefore arrives via
  // the normal command-line path (`checkCommandLineArgs` above) — no special
  // handling needed. We only skip session-restore so the detached window
  // shows JUST its one document, not the whole previous session.
  //
  // Not awaited: the window is already rendered and interactive at this
  // point (render() ran long before this line) — waiting here just made
  // the whole app FEEL frozen until every previously-open tab finished
  // reloading. Tabs still appear and load the same way, just without
  // blocking "ready" on it. restoreLastSession() has its own try/catch.
  if (isMobile()) endedUncleanly = await rendererWasGone();
  void restoreAfterStart({ session: !hasCommandLineFile });

  // Dev convenience: ALWAYS have Desktop\test.pdf open on boot — the standing
  // test document, so every reload/restart drops you straight back into it.
  // Dev-only; skipped silently when the file doesn't exist.
  if (import.meta.env.DEV && isTauri() && !hasCommandLineFile) {
    try {
      const desktop = await window.__TAURI__.path.desktopDir();
      const sep = (desktop.endsWith('\\') || desktop.endsWith('/')) ? '' : '\\';
      const testPdf = `${desktop}${sep}test.pdf`;
      const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
      const alreadyOpen = state.documents.some(d => norm(d.filePath) === norm(testPdf));
      if (!alreadyOpen && await fileExists(testPdf)) {
        await openFiles([testPdf]);
      }
    } catch (e) {
      console.warn('[dev] test.pdf auto-open failed:', e);
    }
  }

  // Cross-window IPC: another window dragged a tab onto OUR tab bar; open it.
  // Setup is best-effort and silent on failure — works only inside Tauri.
  try {
    if (window.__TAURI__?.event?.listen) {
      window.__TAURI__.event.listen('open-pdf-in-window', (evt) => {
        const path = evt?.payload?.pdfPath || evt?.payload?.pdf_path;
        if (path) openFiles([path]);
      });
    }
  } catch (e) {
    console.warn('open-pdf-in-window listener setup failed:', e);
  }

  // Desktop-only integrations are enabled after fork packaging is verified.
  if (!mobile) {
    if (import.meta.env.VITE_OCULITH_FILE_ASSOC_ENABLED === 'true') {
      setTimeout(() => checkDefaultPdfApp(), 3000);
    }
    // A signed Foundation release checks its public release channel once,
    // quietly: the update window opens only when a newer build exists. The
    // user can turn this off (Preferences ▸ General ▸ Startup).
    if (import.meta.env.VITE_OCULITH_UPDATER_ENABLED === 'true') {
      setTimeout(() => {
        if (!startupUpdateCheckWanted(state.preferences, updaterConfigured())) return;
        import('./ui/chrome/updater.js')
          .then(({ checkForUpdates }) => checkForUpdates(true))
          .catch((e) => console.warn('update check unavailable:', e));
      }, 8000);
    }
  } else if (window.__TAURI__?.os?.type?.() === 'android') {
    // Android: "What's new" after an update; the update check only when the
    // same setting allows it, and only in a build with an update channel
    // (mobile/self-update.js, src-tauri/src/mobile_update.rs).
    import('./mobile/self-update.js')
      .then((m) => m.startAndroidSelfUpdate())
      .catch((e) => console.warn('self-update unavailable:', e));
  }

  // Tablet set folders: the ones Android still grants are listed again (sets/set-folder.js).
  if (mobile) import('./sets/set-folder.js').then((m) => m.restoreSetFolders()).catch(() => {});
  // The acceptance harness's hook (core/test-hooks.js).
  import('./core/test-hooks.js').then((m) => m.installTestHooks()).catch(() => {});
  recordStartupDiagnostic('frontend-ready');
  // The launch screen (boot.js) waits for this before it steps aside.
  window.dispatchEvent(new Event('ocudraw:ready'));
}

// Check for PDF files passed as command line arguments
async function checkCommandLineArgs() {
  if (!isTauri()) return false;

  try {
    const opened = await getOpenedFiles();
    if (Array.isArray(opened) && opened.length > 0) {
      const files = await adoptOpenedDocuments(opened);
      await openFiles(files);
      return true;
    }
  } catch (e) {
    console.warn('Failed to check command line args:', e);
  }
  return false;
}

// Save session data (open documents) before window closes
function setupSessionSaveOnClose() {
  if (isTauri()) {
    try {
      const win = window.__TAURI__?.window;
      if (win) {
        const currentWindow = win.getCurrentWindow();
        currentWindow.onCloseRequested(async (event) => {
          while (state.documents.length > 0) {
            const closed = await closeActiveTab();
            if (!closed) {
              event.preventDefault();
              return;
            }
          }
          await saveSessionData();
          // Every drawing was closed (saved or discarded on purpose).
          await endCrashRecovery();
        });
      }
    } catch (e) {
      console.warn('Failed to setup close handler:', e);
    }
  }

  window.addEventListener('beforeunload', async () => {
    await saveSessionData();
  });
}

// Save session data to disk
async function saveSessionData() {
  try {
    // Skip untitled docs: their filePath is a temp file that gets deleted on
    // close — restoring it next launch would open a dangling/empty path.
    const openFiles = state.documents
      .filter(doc => doc.filePath && !doc.isUntitled)
      .map(doc => doc.filePath);

    // Each drawing's page and zoom: a restart after the page's web process
    // ended puts the user back where they were (restoreLastSession).
    const views = {};
    for (const doc of state.documents) {
      if (doc.filePath && !doc.isUntitled) views[doc.filePath] = { page: doc.currentPage || 1, scale: doc.scale || null };
    }
    const sessionData = {
      openFiles: openFiles,
      activeIndex: state.activeDocumentIndex,
      views,
    };

    await saveSession(sessionData);
  } catch (e) {
    console.warn('Failed to save session:', e);
  }
}

// Proactive (debounced) session persistence. The beforeunload hook alone is
// unreliable: its async store-write races the page teardown, so a Vite dev
// full-reload (any plain-.js edit) lost the open documents — exactly when
// you're mid-testing. Hook points (loadPDF / closeTab / switchToTab /
// save-as) call this via window.__OPDS_SESSION_SAVE__ so the session file is
// already on disk BEFORE any reload happens.
let _sessionSaveTimer = null;
function scheduleSessionSave() {
  if (_sessionSaveTimer) clearTimeout(_sessionSaveTimer);
  _sessionSaveTimer = setTimeout(() => {
    _sessionSaveTimer = null;
    saveSessionData();
  }, 400);
}
window.__OPDS_SESSION_SAVE__ = scheduleSessionSave;

// After start: the last session (always when the page was reloaded because
// its web process ended), then the unsaved markups the crash-recovery file
// kept, then keep that file current (core/crash-recovery-runtime.js). The
// autosave starts only after the offer: before it, the file still holds what
// the previous run left.
async function restoreAfterStart({ session }) {
  try {
    await restoreAfterStartSteps({ session });
  } finally {
    markStartRestored();
  }
}

async function restoreAfterStartSteps({ session }) {
  // Android: a save of a large set whose replace was cut off is asked about
  // before anything opens (core/interrupted-saves.js).
  if (isMobile()) {
    try {
      const { offerInterruptedSaves } = await import('./core/interrupted-saves.js');
      await offerInterruptedSaves();
    } catch (e) {
      console.warn('Interrupted save check failed:', e);
    }
  }
  // Android: the page's web process ended while the app was in front (the
  // shell restarts the app; no notice survives that), so the drawings come
  // back as they were (unclean-end.js).
  const notice = (await takeWebviewTermination()) || (isMobile() && endedUncleanly ? { reason: 'renderer-gone' } : null);
  // The drawings of the last session are the app's own opens: an interrupted
  // save answered a moment ago (above) is not asked about again for them.
  if (session) {
    const { duringAutomaticOpens } = await import('./core/interrupted-saves.js');
    await duringAutomaticOpens(() => restoreLastSession({ afterCrash: !!notice }));
  }
  let offerFailed = false;
  let carried = [];
  try {
    // Drawings whose presence could not be checked keep the file (kept) and
    // stay in it from now on (carried).
    const offer = await offerCrashRecovery({ openFiles, notice });
    offerFailed = !!offer?.kept;
    carried = offer?.carried || [];
  } catch (e) {
    offerFailed = true;
    console.warn('Crash recovery failed:', e);
  }
  startCrashRecoveryAutosave({ keepExisting: offerFailed, carried });
}

// The page and zoom each drawing had (saveSessionData), once it is open again.
async function restoreSessionViews(views) {
  if (!views || typeof views !== 'object') return;
  try {
    const active = state.documents[state.activeDocumentIndex];
    for (const doc of state.documents) {
      const v = doc?.filePath ? views[doc.filePath] : null;
      const page = Number(v?.page);
      if (!doc?.pdfDoc || !Number.isInteger(page) || page < 1 || page > doc.pdfDoc.numPages) continue;
      if (doc === active) {
        const { goToPage } = await import('./pdf/renderer.js');
        if (page !== doc.currentPage) await goToPage(page, { skipHistory: true });
      } else {
        doc.currentPage = page;
      }
    }
  } catch (e) {
    console.warn('Restoring the pages of the session failed:', e);
  }
}

// Restore last session if preference is enabled.
// In dev (Vite) ALWAYS restore, regardless of the preference: full-page
// reloads happen on every plain-.js edit and the open test document must
// survive them.
async function restoreLastSession({ afterCrash = false } = {}) {
  const beleid = sessieHerstelBeleid({
    inTauri: isTauri(),
    voorkeurAan: !!state.preferences.restoreLastSession,
    inDev: !!import.meta.env.DEV,
    afterCrash,
  });
  if (!beleid.herstellen) {
    // In de browser blijft het niet bij zwijgen: de lege weergave en de
    // voorkeur zeggen dat een herlaadbeurt daar leeg begint (#456). Een oude
    // sessie uit een vorige versie wordt hier opgeruimd.
    if (beleid.reden === 'geen-webopslag') saveSession({ openFiles: [] });
    return;
  }

  try {
    const sessionData = await loadSession();

    if (sessionData && sessionData.openFiles && sessionData.openFiles.length > 0) {
      // Files from the last session are granted again natively when the app
      // remembers them; any others are listed in one native confirmation.
      if (isTauri()) await authorizePaths(sessionData.openFiles, { prompt: true });
      // Filter to files that still exist — checked in parallel (was a
      // sequential for-await loop, one IPC round-trip at a time).
      const existenceChecks = await Promise.all(
        sessionData.openFiles.map(async (filePath) => {
          try {
            return (await fileExists(filePath)) ? filePath : null;
          } catch (e) {
            console.warn('Failed to check file:', filePath, e);
            return null;
          }
        })
      );
      const validFiles = existenceChecks.filter(Boolean);
      if (validFiles.length > 0) {
        // The existence checks above can take seconds on cloud/network drives.
        // If the user already opened a document meanwhile, restore the old
        // tabs in the background instead of yanking focus away from it.
        await openFiles(validFiles, { activate: state.documents.length === 0 });
        await restoreSessionViews(sessionData.views);
      }
    }
  } catch (e) {
    console.warn('Failed to restore session:', e);
  }
}

// Check if this app is the default PDF handler and show info bar if not
async function checkDefaultPdfApp() {
  if (!isTauri()) return;
  if (state.preferences.dontAskDefaultPdf) return;

  try {
    const isDefault = await isDefaultPdfApp();
    if (isDefault) return;

    const { showDefaultAppBar } = await import('./solid/stores/defaultAppBarStore.js');
    showDefaultAppBar();
  } catch (e) {
    console.warn('Failed to check default PDF app:', e);
  }
}

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
