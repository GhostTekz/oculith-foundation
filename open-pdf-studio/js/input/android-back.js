// The Android back button and back gesture (MainActivity.kt asks the page
// through window.__ocuBack, which answers at once): step back one level at
// a time, and only leave the app with nothing open.
//
//   1. an open dialog closes (as its close button does);
//   2. text being typed on the sheet is kept and its editor closes (as Done
//      does); an open note closes, its text kept;
//   3. an open menu or tablet pop-over (the strip's More tiles, a tool
//      option, the selection bar's colour, align or More menu) closes;
//   4. "Select more" (tablet multi-select) ends;
//   5. an open drawer or pane (Markups, Properties) closes;
//   6. Move mode for a just-placed photo ends;
//      a shape being placed point by point is finished, as Esc does;
//   7. the drawing on screen closes; with unsaved changes the usual
//      Save / Don't Save / Cancel question comes first;
//   8. nothing open: 'exit' (the shell sends the app to the background).

import { state } from '../core/state.js';

/** What counts as an open menu: context and panel menus, and the tablet pop-overs (TabletPopover.jsx). */
export const MENU_SELECTOR = '.context-menu.visible, .ws-menu-layer, .tablet-pop-layer, #tablet-selection-menu';
/** The drawers and tablet panes Back closes before the drawing. */
export const DRAWER_SELECTOR = '.ws-host.open, .tml-pane, #tablet-properties';

/** What back does now (pure: `page` describes what is open). */
export function backStep(page) {
  if (page.dialog) return 'dialog';
  if (page.typing) return 'typing';
  if (page.menu) return 'menu';
  if (page.selectMore) return 'selectMore';
  if (page.drawer) return 'drawer';
  if (page.photo) return 'photo';
  if (page.placing) return 'placing';
  if (page.documents > 0) return 'document';
  return 'exit';
}

// Text entry on the sheet: the markup text editor, the PDF text editor, an
// open note.
const TYPING = '.inline-text-editor, .pdf-text-editor, .sticky-popup';

/** Close the innermost text entry, keeping what was typed. */
function finishTyping() {
  const notes = document.querySelectorAll('.sticky-popup');
  const editor = document.querySelector('.inline-text-editor, .pdf-text-editor');
  if (editor) {
    // Both editors commit when they lose the focus.
    if (document.activeElement === editor) editor.blur();
    else if (state.isEditingText) import('../tools/text-editing.js').then((m) => m.finishTextEditing()).catch(() => {});
    else { editor.focus(); editor.blur(); }
    return;
  }
  notes[notes.length - 1]?.querySelector('.sticky-popup-close')?.click();
}

function escape() {
  const init = { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true };
  (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', init));
  document.dispatchEvent(new KeyboardEvent('keyup', init));
}

function pageNow() {
  return {
    dialog: !!document.querySelector('.modal-overlay, .modal-dialog'),
    menu: !!document.querySelector(MENU_SELECTOR),
    typing: !!document.querySelector(TYPING),
    // The tablet Markups list counts as a drawer: Back closes it before the drawing.
    selectMore: !!document.getElementById('tablet-select-more'),
    drawer: !!document.querySelector(DRAWER_SELECTOR),
    photo: state.currentTool === 'photoMove',
    placing: !!((state.measurePoints && state.measurePoints.length) || state.isDrawingPolyline
      || state.isDrawingCloudPolyline || state.isDrawingDimension || state.measurePhase === 'holes'),
    documents: state.documents.length,
  };
}

export function goBack() {
  const step = backStep(pageNow());
  switch (step) {
    case 'dialog': {
      const dialogs = document.querySelectorAll('.modal-dialog');
      const close = dialogs[dialogs.length - 1]?.querySelector('.modal-close-btn');
      if (close) close.click(); else escape();
      break;
    }
    case 'menu':
      import('../bridge.js').then((m) => m.hideMenu?.()).catch(() => {});
      // A tablet pop-over closes on Esc (TabletPopover.jsx listens on window).
      escape();
      break;
    case 'typing':
      finishTyping();
      break;
    case 'selectMore':
      import('../solid/stores/tabletSelection.js').then((m) => m.setSelectMoreMode(false)).catch(() => escape());
      break;
    case 'drawer':
      if (document.getElementById('tablet-properties')) {
        import('../solid/stores/tabletSelection.js').then((m) => m.closeTabletProperties()).catch(() => escape());
        break;
      }
      if (document.querySelector('.tml-pane')) {
        import('../solid/components/tablet/TabletMarkupsPane.jsx').then((m) => m.toggleTabletMarkups(false)).catch(() => escape());
        break;
      }
      import('../solid/components/tablet/TabletShell.jsx').then((m) => m.closeDrawers()).catch(() => escape());
      break;
    case 'photo':
      import('../annotations/photo-pin.js').then((m) => m.cancelPhotoPlacement()).catch(() => escape());
      break;
    case 'placing':
      import('../tools/keyboard-handlers.js').then((m) => m.finishDrawingInProgress()).catch(() => escape());
      break;
    case 'document':
      import('../ui/chrome/tabs.js').then((m) => m.closeTab(state.activeDocumentIndex)).catch(() => {});
      break;
    default:
      break;
  }
  return step === 'exit' ? 'exit' : 'handled';
}

export function installAndroidBack() {
  if (typeof window === 'undefined') return;
  window.__ocuBack = goBack;
}
