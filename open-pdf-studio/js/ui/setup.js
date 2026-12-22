import { state } from '../core/state.js';
import { annotationCanvas } from './dom-elements.js';
import { handlePointerDown, handlePointerMove, handlePointerUp, handleDblClick } from '../tools/tool-dispatcher.js';
import { registerAllTools } from '../tools/tools/index.js';
import { initKeyboardHandlers } from '../tools/keyboard-handlers.js';
import { installeerMiddelmuisPan } from '../tools/middelmuis-pan.js';
import { installPenTouchInput } from '../input/pen-touch-input.js';
import { installTouchFocusRelease } from '../input/touch-focus.js';
import { loadPDFIfNeeded } from '../pdf/loader.js';
import { cacheWebFile, isTauri } from '../core/platform.js';
import { openGesleepteBestanden } from './setup/gesleept-bestand.js';
import { createTab } from './chrome/tabs.js';
import { addImageFromFile } from '../annotations/image-drop.js';

// Sub-module imports
import { setupWheelZoom } from './setup/navigation-events.js';

// Image file extensions
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg'];

function getFileExtension(name) {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.substring(dot).toLowerCase() : '';
}

// Setup drag and drop for PDF and image files
function setupDragDrop() {
  // Prevent default browser drag behavior globally
  document.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
  document.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); });

  if (isTauri()) {
    setupTauriDragDrop();
  } else {
    setupHtmlDragDrop();
  }
}

// Tauri v2: use onDragDropEvent for reliable file paths.
// Also drives the cross-instance tab re-dock UX: when a PDF (e.g. a tab being
// dragged out of ANOTHER app instance) hovers over this window's tab bar we
// show a highlight, and dropping docks it as a new tab.
function setupTauriDragDrop() {
  try {
    const webview = window.__TAURI__?.webviewWindow;
    if (!webview) return;

    const currentWebview = webview.getCurrentWebviewWindow();
    currentWebview.onDragDropEvent(async (event) => {
      const t = event.payload.type;

      // enter / over: while a drag hovers the window, light up the tab bar as
      // the dock target (the "where it will land" preview the user asked for).
      if (t === 'over' || t === 'enter') {
        updateDockHighlight(event.payload.position);
        return;
      }
      if (t === 'leave') {
        clearDockHighlight();
        return;
      }
      if (t !== 'drop') return;

      clearDockHighlight();

      // Self-drop guard: if THIS instance started the drag (dragging its own
      // tab out) and the drop landed back on itself, don't re-open a duplicate
      // — just flag it so the drag-out side keeps the tab in place.
      if (window.__OPDS_DRAGGING_OUT__) {
        window.__OPDS_SELF_DROP__ = true;
        return;
      }

      const paths = event.payload.paths;
      if (!paths || paths.length === 0) return;

      for (const filePath of paths) {
        const ext = getFileExtension(filePath);
        if (ext === '.pdf') {
          const { index } = createTab(filePath);
          await loadPDFIfNeeded(filePath, index);
        } else if (ext === '.dwg' || ext === '.dxf') {
          // Een CAD-tekening opent via het importvenster (#400).
          const { openAlsCadTekening } = await import('../pdf/cad-import.js');
          await openAlsCadTekening(filePath);
        } else if (IMAGE_EXTENSIONS.includes(ext)) {
          await addImageFromFile(filePath);
        }
      }
    });
  } catch (e) {
    console.warn('Failed to setup Tauri drag-drop:', e);
    setupHtmlDragDrop();
  }
}

// Show/hide the tab-bar dock highlight based on whether the drag cursor is
// near the top of the window (over the document tab bar). `position` is in
// physical pixels relative to the window's top-left.
function updateDockHighlight(position) {
  const tabs = document.getElementById('document-tabs');
  if (!tabs) return;
  // Convert the physical cursor Y to CSS px and test against the tab bar rect
  // plus a generous catch margin below it.
  const dpr = window.devicePixelRatio || 1;
  const cssY = (position?.y ?? 0) / dpr;
  const rect = tabs.getBoundingClientRect();
  const overBar = cssY >= rect.top - 8 && cssY <= rect.bottom + 40;
  tabs.classList.toggle('drag-dock-target', overBar);
}

function clearDockHighlight() {
  const tabs = document.getElementById('document-tabs');
  if (tabs) tabs.classList.remove('drag-dock-target');
}

// Terugval voor de browser: daar levert een drop een File-object zonder pad,
// dus gaat het bestand naar de webbestandscache en opent het tabblad op de
// bestandsnaam — precies wat de bestandskiezer ook doet (#456).
function setupHtmlDragDrop() {
  const dropZone = document.body;
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;

    await openGesleepteBestanden(files, {
      openPdf: async (naam, bestand) => {
        cacheWebFile(naam, bestand);
        const { index } = createTab(naam);
        await loadPDFIfNeeded(naam, index);
      },
      openAfbeelding: async (blob) => {
        const { pasteImageFromBlob } = await import('../annotations/clipboard.js');
        await pasteImageFromBlob(blob);
      },
      geenWebvariant: async () => {
        const { meldAlleenBureaublad } = await import('../core/webfuncties.js');
        await meldAlleenBureaublad('CAD');
      },
    });
  });
}

// Setup all event listeners
export function setupEventListeners() {
  // Register all tool handlers
  registerAllTools();

  // Canvas pointer events (single page mode) — pointer events enable setPointerCapture
  if (annotationCanvas) {
    annotationCanvas.addEventListener('pointerdown', handlePointerDown);
    annotationCanvas.addEventListener('pointermove', handlePointerMove);
    annotationCanvas.addEventListener('pointerup', handlePointerUp);
    annotationCanvas.addEventListener('dblclick', handleDblClick);
  }

  // Middelmuis-slepen pant bij elk gereedschap en overal in de weergave
  installeerMiddelmuisPan();

  // Pen draws, fingers pan and zoom, palms are ignored (js/input/).
  installPenTouchInput();
  // The Android back button and gesture step back one level (android-back.js).
  import('../input/android-back.js').then((m) => m.installAndroidBack()).catch(() => {});
  // A finger or pen tap leaves no focus on the button it pressed (touch-focus.js).
  installTouchFocusRelease();

  // Catch pointerup outside canvas to stop stuck drawing/shape state
  document.addEventListener('pointerup', handlePointerUp);

  initKeyboardHandlers();
  setupDragDrop();
  setupWheelZoom();

  // Track the cursor in app-space for the move engine — required for the
  // "hover an annotation and press G/mv" grab (it was exported but never
  // installed, so hover-grab silently did nothing).
  import('../tools/g-move-mode.js').then(m => m.installGMoveMouseTracker());
}
