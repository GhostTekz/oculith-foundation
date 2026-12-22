import { createSignal, onMount, onCleanup, Show, For } from 'solid-js';
import { documentName, isContentUri } from '../core/document-name.js';
import { typedNumber } from '../core/typed-number.js';
import { useTranslation } from '../i18n/useTranslation.js';
import { state, getActiveDocument, findDocumentByPath } from '../core/state.js';
import { isTauri, mobileDocumentPick, mobileDocumentExists } from '../core/platform.js';
import { loadPDFIfNeeded } from '../pdf/loader.js';
import { goToPage, setZoom } from '../pdf/renderer.js';
import { pageStepTarget } from '../pdf/page-step.js';
import { draaiVanafKnop } from '../pdf/pagina-draaien.js';
import { createTab, switchToTab } from '../ui/chrome/tabs.js';
import { initDomElements } from '../ui/dom-elements.js';
import { applyTheme, savePreferences } from '../core/preferences.js';
import { getSelectedText } from '../text/text-selection.js';
import { initPinchZoom, initDoubleTap, initSwipeNavigation } from '../mobile/touch-gestures.js';
import { getRecentFiles, clearRecentFiles } from '../mobile/recent-files.js';
import { LANGUAGES } from '../i18n/config.js';
import { changeLanguage } from '../i18n/useTranslation.js';
import LoadingOverlay from './components/LoadingOverlay.jsx';
import TaskProgressLayer from './components/TaskProgress.jsx';
import DialogHost from './components/DialogHost.jsx';
import { edition } from '../editions/active.js';
import { commandAvailable } from '../core/capabilities.js';

export default function MobileApp() {
  const { t } = useTranslation('common');
  const [drawerOpen, setDrawerOpen] = createSignal(false);
  const [toolsOpen, setToolsOpen] = createSignal(false);
  const [darkMode, setDarkMode] = createSignal(false);
  const [fullscreen, setFullscreen] = createSignal(false);
  const [barsVisible, setBarsVisible] = createSignal(false);
  const [toolbarCollapsed, setToolbarCollapsed] = createSignal(false);
  const [gotoOpen, setGotoOpen] = createSignal(false);
  const [gotoValue, setGotoValue] = createSignal('');
  const [recentFiles, setRecentFiles] = createSignal([]);
  const [copyFabVisible, setCopyFabVisible] = createSignal(false);
  const [prefsOpen, setPrefsOpen] = createSignal(false);
  let fileInputRef;
  let mainRef;
  let barsTimer = null;

  const hasDocument = () => state.documents && state.documents.length > 0;
  const closedRecents = () => recentFiles().filter(file => findDocumentByPath(file.path) < 0);
  const currentDoc = () => hasDocument() ? state.documents[state.activeDocumentIndex] : null;
  const totalPages = () => state.documents[state.activeDocumentIndex]?.pdfDoc?.numPages || 0;
  const fileName = () => {
    const doc = currentDoc();
    if (!doc || !doc.filePath) return edition.productName;
    // The name on the tab: a picked document's URI ends in an opaque id.
    return doc.fileName || documentName(doc.filePath);
  };

  onMount(() => {
    // Android Back dispatches Escape for a menu. Close the phone surface
    // before the editor can cancel a tool or close the underlying drawing.
    const dismiss = (event) => {
      if (event.key !== 'Escape' || document.querySelector('.modal-overlay, .modal-dialog')) return;
      if (prefsOpen()) setPrefsOpen(false);
      else if (gotoOpen()) setGotoOpen(false);
      else if (toolsOpen()) setToolsOpen(false);
      else if (drawerOpen()) setDrawerOpen(false);
      else if (fullscreen()) handleToggleFullscreen();
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', dismiss, true);
    onCleanup(() => window.removeEventListener('keydown', dismiss, true));

    // Read initial theme
    const currentTheme = document.documentElement.getAttribute('data-theme');
    setDarkMode(currentTheme === 'dark');

    // Load recent files
    setRecentFiles(getRecentFiles());

    // Init touch gestures on main container
    if (mainRef) {
      initPinchZoom(mainRef);
      initDoubleTap(mainRef);
      initSwipeNavigation(mainRef);
    }

    // Listen for text selection changes to show/hide copy FAB
    const selectionHandler = () => {
      const text = getSelectedText();
      setCopyFabVisible(!!text);
    };
    document.addEventListener('selectionchange', selectionHandler);

    onCleanup(() => {
      document.removeEventListener('selectionchange', selectionHandler);
      if (barsTimer) clearTimeout(barsTimer);
    });
  });

  // --- File operations ---

  async function openDocument(path) {
    const { index } = createTab(path);
    initDomElements();
    // The loader fits once before painting. Opening a second time only
    // switches tabs, preserving page, zoom and unsaved edits.
    await loadPDFIfNeeded(path, index);
    setRecentFiles(getRecentFiles());
  }

  async function handleOpen() {
    setDrawerOpen(false);
    if (!isTauri()) {
      fileInputRef?.click();
      return;
    }
    let path;
    try {
      // Share the tablet's document picker and its persistent read grant.
      // A cancelled pick must not bring up a second picker.
      path = await mobileDocumentPick();
    } catch {
      fileInputRef?.click();
      return;
    }
    if (path) await openDocument(path);
  }

  async function handleFileInput(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { openFileInputPick } = await import('../mobile/file-input-open.js');
      // No path to save back to: in the app it opens as a copy, and says so
      // in this viewer's own way (file-input-open.js).
      await openFileInputPick(file, { inApp: isTauri(), say: (text) => alert(text), beforeLoad: initDomElements });
      setRecentFiles(getRecentFiles());
    } catch (err) {
      alert('Failed to load PDF: ' + (err.message || err));
      console.warn('Failed to load PDF:', err);
    }
    e.target.value = '';
  }

  async function handleOpenRecent(recent) {
    setDrawerOpen(false);
    const index = findDocumentByPath(recent.path);
    if (index >= 0) {
      switchToTab(index);
      return;
    }
    if (isTauri() && isContentUri(recent.path)) {
      const exists = await mobileDocumentExists(recent.path).catch(() => false);
      if (exists) return openDocument(recent.path);
    }
    // A bare filename or expired grant needs a new system pick. Never
    // resolve a filename against a different drawing with the same name.
    await handleOpen();
  }

  function handleClearRecents() {
    clearRecentFiles();
    setRecentFiles([]);
  }

  // --- Navigation ---

  const isRTL = () => document.documentElement.getAttribute('dir') === 'rtl';

  function handlePrevPage() {
    if (!hasDocument()) return;
    const doc = getActiveDocument();
    if (doc && doc.currentPage > 1) {
      goToPage(pageStepTarget(doc, -1));
    }
  }

  function handleNextPage() {
    if (!hasDocument()) return;
    const doc = getActiveDocument();
    if (doc && doc.currentPage < totalPages()) {
      goToPage(pageStepTarget(doc, 1));
    }
  }

  function handleZoomIn() {
    if (!hasDocument()) return;
    const doc = getActiveDocument();
    const currentScale = doc?.scale || 1.5;
    const newScale = Math.min(5.0, currentScale * 1.25);
    setZoom(newScale);
  }

  function handleZoomOut() {
    if (!hasDocument()) return;
    const doc = getActiveDocument();
    const currentScale = doc?.scale || 1.5;
    const newScale = Math.max(0.25, currentScale / 1.25);
    setZoom(newScale);
  }

  // Save, Save As, Print and About run the commands the desktop and tablet
  // menus run (commands/registry.js, commands/oculith.js): Save checks the
  // file before it writes, Save As asks for a place. An item whose command
  // is not offered here (capabilities.js: Print on a phone) is not shown.
  const offered = (id) => commandAvailable(id);

  function runMenuCommand(id) {
    setDrawerOpen(false);
    import('./commands/index.js')
      .then((m) => m.runCommand(id))
      .catch((e) => console.error(`[mobile] ${id} failed:`, e));
  }

  function handleSave() {
    runMenuCommand('file.save');
  }

  function handleSaveAs() {
    runMenuCommand('file.saveAs');
  }

  function handleClose() {
    runMenuCommand('file.close');
  }

  function handlePrint() {
    runMenuCommand('file.print');
  }

  // The tools sheet runs what the desktop and tablet run: the markup
  // commands (commands/tools.js, commands/markup-actions.js) and, for Select
  // text, the tool the navigation bar picks. Highlight, Underline and
  // Strikethrough mark the selected text, so they wait for a selection
  // (Select text). An item whose command is not offered here is not shown.
  const textSelected = () => !!state.textSelection?.hasSelection;

  function runToolCommand(id) {
    setToolsOpen(false);
    import('./commands/index.js')
      .then((m) => m.runCommand(id))
      .catch((e) => console.error(`[mobile] ${id} failed:`, e));
  }

  function pickTool(tool) {
    setToolsOpen(false);
    import('../tools/manager.js')
      .then((m) => m.setTool(tool))
      .catch((e) => console.error(`[mobile] tool ${tool} failed:`, e));
  }

  // --- Dark mode toggle ---

  function handleToggleDarkMode() {
    const newMode = !darkMode();
    setDarkMode(newMode);
    applyTheme(newMode ? 'dark' : 'light');
  }

  // --- Go-to-page ---

  function handleOpenGoto() {
    const doc = getActiveDocument();
    setGotoValue(String(doc ? doc.currentPage : 1));
    setGotoOpen(true);
  }

  function handleGotoSubmit() {
    const num = parseInt(gotoValue(), 10);
    if (!isNaN(num)) {
      const clamped = Math.max(1, Math.min(num, totalPages()));
      goToPage(clamped);
    }
    setGotoOpen(false);
  }

  function handleGotoKeyDown(e) {
    if (e.key === 'Enter') {
      handleGotoSubmit();
    } else if (e.key === 'Escape') {
      setGotoOpen(false);
    }
  }

  // --- Page rotation ---

  function handleRotate() {
    draaiVanafKnop(90);
  }

  // --- Fullscreen ---

  function handleToggleFullscreen() {
    const newState = !fullscreen();
    setFullscreen(newState);
    setBarsVisible(false);

    if (newState) {
      try {
        document.documentElement.requestFullscreen?.();
      } catch (e) { /* ignore */ }
    } else {
      try {
        if (document.fullscreenElement) {
          document.exitFullscreen?.();
        }
      } catch (e) { /* ignore */ }
    }
  }

  function handleFullscreenTap() {
    if (!fullscreen()) return;

    if (barsVisible()) {
      setBarsVisible(false);
      if (barsTimer) clearTimeout(barsTimer);
    } else {
      setBarsVisible(true);
      if (barsTimer) clearTimeout(barsTimer);
      barsTimer = setTimeout(() => {
        setBarsVisible(false);
      }, 3000);
    }
  }

  // --- Text copy ---

  async function handleCopyText() {
    const text = getSelectedText();
    if (text) {
      try {
        await navigator.clipboard.writeText(text);
        setCopyFabVisible(false);
        window.getSelection()?.removeAllRanges();
      } catch (e) {
        console.warn('Failed to copy text:', e);
      }
    }
  }

  // --- Collapsible toolbar ---

  function handleToggleCollapse() {
    setToolbarCollapsed(!toolbarCollapsed());
  }

  return (
    <div class="mobile-app" classList={{ fullscreen: fullscreen(), 'bars-visible': barsVisible() }}>
      {/* Hidden file input for browser fallback */}
      <input
        type="file"
        accept=".pdf,application/pdf"
        style="display:none"
        ref={fileInputRef}
        onChange={handleFileInput}
      />

      {/* Top bar */}
      <div class="mobile-topbar">
        <button class="mobile-topbar-btn" onClick={() => { setRecentFiles(getRecentFiles()); setDrawerOpen(true); }} aria-label="Menu">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="3" y1="6" x2="21" y2="6" />
            <line x1="3" y1="12" x2="21" y2="12" />
            <line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>
        <span class="mobile-topbar-title">{fileName()}</span>
        <button class="mobile-topbar-btn" onClick={handleToggleDarkMode} aria-label="Toggle dark mode">
          <Show when={darkMode()} fallback={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" />
            </svg>
          }>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="5" />
              <line x1="12" y1="1" x2="12" y2="3" />
              <line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" />
              <line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          </Show>
        </button>
        <button class="mobile-topbar-btn" onClick={handleOpen} aria-label="Open file">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M5 19a2 2 0 01-2-2V7a2 2 0 012-2h4l2 2h4a2 2 0 012 2v1M5 19h14a2 2 0 002-2v-5a2 2 0 00-2-2H9a2 2 0 00-2 2v5a2 2 0 01-2 2z" />
          </svg>
        </button>
      </div>

      {/* Main PDF view */}
      <div class="mobile-main" ref={mainRef} onClick={handleFullscreenTap}>
        <Show when={!hasDocument()}>
          <div class="mobile-placeholder">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" width="64" height="64">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
            </svg>
            <p>Open a PDF file to get started</p>
            <button class="mobile-open-btn" onClick={handleOpen}>
              {t('open')} PDF
            </button>
          </div>
        </Show>

        <div id="placeholder" style="display:none"></div>
        <div id="pdf-container" class="mobile-pdf-container" classList={{ visible: hasDocument() }}>
          <div id="canvas-wrapper">
            <div id="canvas-container" class="single-page-container">
              <canvas id="pdf-canvas"></canvas>
              <canvas id="text-highlight-canvas"></canvas>
              <canvas id="annotation-canvas"></canvas>
            </div>
            <div id="continuous-container" class="continuous-container"></div>
          </div>
        </div>
      </div>

      {/* Bottom toolbar */}
      <Show when={hasDocument()}>
        <div class="mobile-bottombar" classList={{ collapsed: toolbarCollapsed() }}>
          {/* Collapse/expand handle */}
          <button class="mobile-toolbar-collapse-handle" onClick={handleToggleCollapse} aria-label={toolbarCollapsed() ? 'Expand toolbar' : 'Collapse toolbar'}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <Show when={toolbarCollapsed()} fallback={
                <polyline points="6 9 12 15 18 9" />
              }>
                <polyline points="6 15 12 9 18 15" />
              </Show>
            </svg>
          </button>

          <div class="mobile-toolbar-content">
            <button class="mobile-toolbar-btn" onClick={isRTL() ? handleNextPage : handlePrevPage} disabled={isRTL() ? (state.documents[state.activeDocumentIndex]?.currentPage || 1) >= totalPages() : (state.documents[state.activeDocumentIndex]?.currentPage || 1) <= 1} aria-label="Previous page">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <button class="mobile-page-info" onClick={handleOpenGoto} aria-label="Go to page"
              style={{ width: `calc(${String(totalPages() || 1).length * 2 + 3}ch + 16px)` }}>
              {state.documents[state.activeDocumentIndex]?.currentPage || 1} / {totalPages()}
            </button>

            <button class="mobile-toolbar-btn" onClick={isRTL() ? handlePrevPage : handleNextPage} disabled={isRTL() ? (state.documents[state.activeDocumentIndex]?.currentPage || 1) <= 1 : (state.documents[state.activeDocumentIndex]?.currentPage || 1) >= totalPages()} aria-label="Next page">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="9 6 15 12 9 18" />
              </svg>
            </button>

            <div class="mobile-toolbar-separator"></div>

            <button class="mobile-toolbar-btn" onClick={handleZoomOut} aria-label="Zoom out">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="11" cy="11" r="8" />
                <line x1="8" y1="11" x2="14" y2="11" />
              </svg>
            </button>

            <button class="mobile-toolbar-btn" onClick={handleZoomIn} aria-label="Zoom in">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="11" cy="11" r="8" />
                <line x1="11" y1="8" x2="11" y2="14" />
                <line x1="8" y1="11" x2="14" y2="11" />
              </svg>
            </button>

            <div class="mobile-toolbar-separator"></div>

            {/* Rotate button */}
            <button class="mobile-toolbar-btn" onClick={handleRotate} aria-label="Rotate page">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="1 4 1 10 7 10" />
                <path d="M3.51 15a9 9 0 102.13-9.36L1 10" />
              </svg>
            </button>

            {/* Fullscreen button */}
            <button class="mobile-toolbar-btn" onClick={handleToggleFullscreen} aria-label={fullscreen() ? 'Exit fullscreen' : 'Fullscreen'}>
              <Show when={fullscreen()} fallback={
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              }>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="4 14 10 14 10 20" />
                  <polyline points="20 10 14 10 14 4" />
                  <line x1="14" y1="10" x2="21" y2="3" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </Show>
            </button>

            <div class="mobile-toolbar-separator"></div>

            <button class="mobile-toolbar-btn" onClick={() => setToolsOpen(!toolsOpen())} aria-label="Annotation tools">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </button>
          </div>
        </div>
      </Show>

      {/* Annotation tools dropdown */}
      <Show when={toolsOpen()}>
        <div class="mobile-tools-overlay" onClick={() => setToolsOpen(false)}>
          <div class="mobile-tools-menu" onClick={(e) => e.stopPropagation()}>
            <Show when={!textSelected()}>
              <div class="mobile-tools-hint">Select text first to highlight, underline or strike it out.</div>
            </Show>
            <Show when={offered('tools.markup.highlightText')}>
              <button class="mobile-tools-item" disabled={!textSelected()} onClick={() => runToolCommand('tools.markup.highlightText')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="10" width="18" height="6" rx="1" /></svg>
                <span>Highlight</span>
              </button>
            </Show>
            <Show when={offered('tools.markup.underlineText')}>
              <button class="mobile-tools-item" disabled={!textSelected()} onClick={() => runToolCommand('tools.markup.underlineText')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3v7a6 6 0 006 6 6 6 0 006-6V3" /><line x1="4" y1="21" x2="20" y2="21" /></svg>
                <span>Underline</span>
              </button>
            </Show>
            <Show when={offered('tools.markup.strikeoutText')}>
              <button class="mobile-tools-item" disabled={!textSelected()} onClick={() => runToolCommand('tools.markup.strikeoutText')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="12" x2="20" y2="12" /><path d="M6 20V4" /></svg>
                <span>Strikethrough</span>
              </button>
            </Show>
            <Show when={offered('tools.markup.pen')}>
              <button class="mobile-tools-item" onClick={() => runToolCommand('tools.markup.pen')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19l7-7 3 3-7 7-3-3z" /><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" /></svg>
                <span>Freehand</span>
              </button>
            </Show>
            <Show when={offered('tools.markup.textBox')}>
              <button class="mobile-tools-item" onClick={() => runToolCommand('tools.markup.textBox')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 7 4 4 20 4 20 7" /><line x1="9" y1="20" x2="15" y2="20" /><line x1="12" y1="4" x2="12" y2="20" /></svg>
                <span>Text</span>
              </button>
            </Show>
            <button class="mobile-tools-item" onClick={() => pickTool('selectText')}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 3h14" /><path d="M5 21h14" /><path d="M12 3v18" /><path d="M8 7l4-4 4 4" /><path d="M8 17l4 4 4-4" /></svg>
              <span>Select Text</span>
            </button>
          </div>
        </div>
      </Show>

      {/* Go-to-page dialog */}
      <Show when={gotoOpen()}>
        <div class="mobile-goto-overlay" onClick={() => setGotoOpen(false)}>
          <div class="mobile-goto-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>Go to Page</h3>
            <input
              type="number"
              min="1"
              max={totalPages()}
              value={gotoValue()}
              onInput={(e) => setGotoValue(e.target.value)}
              onKeyDown={handleGotoKeyDown}
              autofocus
            />
            <div class="mobile-goto-buttons">
              <button onClick={() => setGotoOpen(false)}>Cancel</button>
              <button class="primary" onClick={handleGotoSubmit}>Go</button>
            </div>
          </div>
        </div>
      </Show>

      {/* Copy text FAB */}
      <Show when={copyFabVisible() && hasDocument()}>
        <button class="mobile-copy-fab" onClick={handleCopyText}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="1" />
            <path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" />
          </svg>
          Copy
        </button>
      </Show>

      {/* Slide-out drawer */}
      <div class="mobile-drawer-overlay" classList={{ open: drawerOpen() }} onClick={() => setDrawerOpen(false)}>
        <div class="mobile-drawer" classList={{ open: drawerOpen() }} onClick={(e) => e.stopPropagation()}>
          <div class="mobile-drawer-header">
            <span>{edition.productName}</span>
            <button class="mobile-drawer-close" aria-label={t('close')} onClick={() => setDrawerOpen(false)}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div class="mobile-drawer-items">
            <button class="mobile-drawer-item" onClick={handleOpen}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M5 19a2 2 0 01-2-2V7a2 2 0 012-2h4l2 2h4a2 2 0 012 2v1M5 19h14a2 2 0 002-2v-5a2 2 0 00-2-2H9a2 2 0 00-2 2v5a2 2 0 01-2 2z" />
              </svg>
              <span>{t('open')}</span>
            </button>
            <Show when={hasDocument()}>
              <Show when={offered('file.save')}>
                <button class="mobile-drawer-item" onClick={handleSave}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" />
                    <polyline points="17 21 17 13 7 13 7 21" />
                    <polyline points="7 3 7 8 15 8" />
                  </svg>
                  <span>{t('save')}</span>
                </button>
              </Show>
              <Show when={offered('file.saveAs')}>
                <button class="mobile-drawer-item" onClick={handleSaveAs}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" />
                    <polyline points="17 21 17 13 7 13 7 21" />
                    <polyline points="7 3 7 8 15 8" />
                  </svg>
                  <span>{t('saveAs')}</span>
                </button>
              </Show>
              <Show when={offered('file.close')}>
                <button class="mobile-drawer-item" onClick={handleClose}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M5 3h10l4 4v14H5Z M9 10l6 6m0-6-6 6" />
                  </svg>
                  <span>{t('close')}</span>
                </button>
              </Show>
              <Show when={offered('file.print')}>
                <button class="mobile-drawer-item" onClick={handlePrint}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="6 9 6 2 18 2 18 9" />
                    <path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2" />
                    <rect x="6" y="14" width="12" height="8" />
                  </svg>
                  <span>{t('print')}</span>
                </button>
              </Show>
            </Show>
            <div class="mobile-drawer-divider"></div>

            <Show when={state.documents.length > 1}>
              <div class="mobile-drawer-section-label">{t('menu.palette.documents')}</div>
              <For each={state.documents}>
                {(doc, index) => (
                  <button class="mobile-open-document" aria-current={index() === state.activeDocumentIndex ? 'true' : undefined}
                    onClick={() => {
                      setDrawerOpen(false);
                      if (index() !== state.activeDocumentIndex) switchToTab(index());
                    }}>
                    <span class="mobile-recent-item-name">{doc.fileName || documentName(doc.filePath)}</span>
                    <span>{doc.modified ? '● ' : ''}{doc.currentPage} / {doc.pdfDoc?.numPages || '…'}</span>
                  </button>
                )}
              </For>
              <div class="mobile-drawer-divider"></div>
            </Show>
            <Show when={closedRecents().length > 0}>
              <div class="mobile-drawer-section-label">{t('menu.palette.files')}</div>
              <For each={closedRecents()}>
                {(recent) => (
                  <button class="mobile-recent-item" onClick={() => handleOpenRecent(recent)}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    </svg>
                    <span class="mobile-recent-item-name">{recent.name}</span>
                  </button>
                )}
              </For>
              <button class="mobile-recent-clear" onClick={handleClearRecents}>
                Clear Recent Files
              </button>
              <div class="mobile-drawer-divider"></div>
            </Show>

            <button class="mobile-drawer-item" onClick={() => { setDrawerOpen(false); setPrefsOpen(true); }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
              </svg>
              <span>Preferences</span>
            </button>
            <Show when={offered('oculith.about')}>
              <button class="mobile-drawer-item" onClick={() => runMenuCommand('oculith.about')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
                <span>About</span>
              </button>
            </Show>
          </div>
        </div>
      </div>

      {/* Mobile preferences full-screen page */}
      <Show when={prefsOpen()}>
        <MobilePreferences onClose={() => setPrefsOpen(false)} onThemeChange={(theme) => setDarkMode(theme === 'dark')} />
      </Show>

      {/* The editor's dialogs, as on the desktop and tablets (App.jsx). A
          question asked here and not shown would leave what asked it (a
          save, the close before it) waiting for an answer. */}
      <DialogHost />
      <TaskProgressLayer />
      <LoadingOverlay />
    </div>
  );
}

function MobilePreferences(props) {
  const { t } = useTranslation('preferences');
  const { t: tRibbon } = useTranslation('ribbon');

  function update(key, value) {
    state.preferences[key] = value;
    savePreferences();
  }

  function handleThemeChange(value) {
    update('theme', value);
    applyTheme(value);
    const resolved = value === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : value;
    props.onThemeChange?.(resolved);
  }

  function handleLanguageChange(value) {
    update('language', value);
    changeLanguage(value);
  }

  return (
    <div class="mobile-prefs-page">
      <div class="mobile-prefs-header">
        <button class="mobile-topbar-btn" onClick={props.onClose} aria-label="Back">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <span class="mobile-prefs-title">Preferences</span>
      </div>

      <div class="mobile-prefs-body">
        <div class="mobile-prefs-section">
          <div class="mobile-prefs-section-title">{t('general.theme')}</div>
          <select value={state.preferences.theme || 'system'} onChange={e => handleThemeChange(e.target.value)}>
            <option value="system">{tRibbon('theme.system')}</option>
            <option value="light">{tRibbon('theme.light')}</option>
            <option value="dark">{tRibbon('theme.dark')}</option>
            <option value="blue">{tRibbon('theme.blue')}</option>
            <option value="highContrast">{tRibbon('theme.highContrast')}</option>
          </select>
        </div>

        <div class="mobile-prefs-section">
          <div class="mobile-prefs-section-title">{t('general.language')}</div>
          <select value={state.preferences.language || 'auto'} onChange={e => handleLanguageChange(e.target.value)}>
            <For each={LANGUAGES}>
              {(lang) => <option value={lang.code}>{lang.code === 'auto' ? 'Auto-detect' : lang.name}</option>}
            </For>
          </select>
        </div>

        <div class="mobile-prefs-section">
          <div class="mobile-prefs-section-title">{t('general.author')}</div>
          <input type="text" value={state.preferences.authorName || ''} onInput={e => update('authorName', e.target.value)} placeholder="Author name" />
        </div>

        <div class="mobile-prefs-section">
          <div class="mobile-prefs-section-title">{t('annotations.generalDefaults')}</div>
          <div class="mobile-prefs-row">
            <label>{t('annotations.defaultAnnotationColor')}</label>
            <input type="color" value={state.preferences.defaultAnnotationColor || '#ff0000'} onInput={e => update('defaultAnnotationColor', e.target.value)} />
          </div>
          <div class="mobile-prefs-row">
            <label>{t('annotations.defaultLineWidth')}</label>
            <input type="number" min="1" max="20" step="any" value={state.preferences.defaultLineWidth || 3} onInput={e => update('defaultLineWidth', typedNumber(e.target.value) || 3)} />
          </div>
          <div class="mobile-prefs-row">
            <label>{t('annotations.highlightOpacity')}</label>
            <input type="range" min="10" max="100" value={state.preferences.highlightOpacity || 30} onInput={e => update('highlightOpacity', parseInt(e.target.value))} />
            <span class="mobile-prefs-range-value">{state.preferences.highlightOpacity || 30}%</span>
          </div>
        </div>

        <div class="mobile-prefs-section">
          <div class="mobile-prefs-section-title">{t('behavior.startup')}</div>
          <label class="mobile-prefs-toggle">
            <span>{t('behavior.restoreLastSession')}</span>
            <input type="checkbox" checked={state.preferences.restoreLastSession ?? true} onChange={e => update('restoreLastSession', e.target.checked)} />
          </label>
        </div>

        <div class="mobile-prefs-section">
          <div class="mobile-prefs-section-title">{t('behavior.deletion')}</div>
          <label class="mobile-prefs-toggle">
            <span>{t('behavior.confirmBeforeDeleting')}</span>
            <input type="checkbox" checked={state.preferences.confirmBeforeDelete ?? true} onChange={e => update('confirmBeforeDelete', e.target.checked)} />
          </label>
        </div>
      </div>
    </div>
  );
}
