// The Android back button and back gesture (MainActivity.kt asks the page
// through window.__ocuBack, which answers at once): step back one level at
// a time. On a tablet it never closes a drawing: with nothing left to step
// back from, the app goes to the background with everything open.
//
//   1. an open dialog closes (as its close button does);
//   2. text being typed on the sheet is kept and its editor closes (as Done
//      does); an open note closes, its text kept;
//   3. an open menu or tablet pop-over (the strip's More tiles, a tool
//      option, the selection bar's colour, align or More menu) closes;
//   4. "Select more" (tablet multi-select) ends;
//   5. an open drawer or pane closes, the one on top first: the sheet index
//      over the drawing, a side drawer with its scrim, Properties, Markups;
//      the sheet index pinned beside the drawing is part of the layout and
//      stays;
//   6. Move mode for a just-placed photo ends;
//      a shape being placed point by point is finished, as Esc does;
//      a step of "name the sheets" (marking the title block, reading the
//      pages) is cancelled, as its Cancel button does;
//   6b. in the phone viewer, a markup tool (Freehand, Text, Select text…)
//      is left for Select, as Esc does: Back never closes the drawing
//      under a tool in use;
//   7. one step back in the jump history (core/jump-history.js): the view
//      before the last jump, in this drawing or the one the jump came from;
//   8. on a tablet: 'exit'. The shell sends the app to the background
//      (MainActivity.kt: moveTaskToBack), as Android does for the root of a
//      task since Android 12, and every drawing stays open as it is, with
//      its sheet, zoom and unsaved changes. Closing a drawing is an explicit
//      action there: the tab's close, the menu.
//      In the phone viewer the drawing on screen closes; with unsaved
//      changes the usual Save / Don't Save / Cancel question comes first;
//   9. nothing open: 'exit'.

import { state } from '../core/state.js';
import { NAVIGATION_TOOLS } from './pointer-policy.js';

/** What counts as an open menu: context and panel menus, and the tablet pop-overs (TabletPopover.jsx). */
export const MENU_SELECTOR = '.context-menu.visible, .ws-menu-layer, .tablet-pop-layer, #tablet-selection-menu, '
  + '.mobile-drawer-overlay.open, .mobile-tools-overlay, .mobile-goto-overlay, .mobile-prefs-page, .mobile-app.fullscreen';
/** The drawers and tablet panes Back closes before the drawing. */
export const DRAWER_SELECTOR = '.ws-host.open, .tml-pane, #tablet-properties, .tsi-pane[data-pinned="false"]';

/** What back does now (pure: `page` describes what is open). */
export function backStep(page) {
  if (page.dialog) return 'dialog';
  if (page.typing) return 'typing';
  if (page.menu) return 'menu';
  if (page.selectMore) return 'selectMore';
  if (page.drawer) return 'drawer';
  if (page.photo) return 'photo';
  if (page.placing) return 'placing';
  if (page.naming) return 'naming';
  // The phone viewer: a tool in use is left before anything else steps back.
  if (page.tool && !page.tablet && page.documents > 0) return 'tool';
  if (page.jump && page.documents > 0) return 'jump';
  // A tablet's drawings stay open: Back leaves the app, it closes nothing.
  if (page.documents > 0 && !page.tablet) return 'document';
  return 'exit';
}

/** A side drawer, over the drawing with its scrim (TabletShell.jsx). */
export const SIDE_DRAWER_SELECTOR = '.ws-host-left.open, .ws-host-right.open';

/**
 * Which of the open drawers and panes Back closes (pure): what lies on top
 * first. The sheet index over the drawing, then a side drawer with its scrim
 * over the drawing, then the Properties pane, then the Markups pane beside
 * it, then any other drawer. The sheet index pinned beside the drawing is
 * not among them (it is part of the layout).
 */
export function drawerToClose(open) {
  if (open.sheetIndex) return 'sheetIndex';
  if (open.sideDrawer) return 'sideDrawer';
  if (open.properties) return 'properties';
  if (open.markups) return 'markups';
  return 'drawers';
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

// The jump history, loaded when Back is installed (pageNow() answers at once),
// and whether this is the tablet editor (decided once, from the device).
let jumps = null;
let tablet = false;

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
    // Marking the title block or reading the pages (not the offer, which waits).
    naming: !!document.querySelector('#sheet-naming-bar:not([data-step="offer"])'),
    tool: !!state.currentTool && !NAVIGATION_TOOLS.includes(state.currentTool),
    jump: !!jumps?.canJumpBack(),
    tablet,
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
      switch (drawerToClose({
        sheetIndex: !!document.querySelector('.tsi-pane[data-pinned="false"]'),
        sideDrawer: !!document.querySelector(SIDE_DRAWER_SELECTOR),
        properties: !!document.getElementById('tablet-properties'),
        markups: !!document.querySelector('.tml-pane'),
      })) {
        case 'sheetIndex':
          import('../solid/stores/sheetIndexStore.js').then((m) => m.toggleSheetIndex(false)).catch(() => escape());
          break;
        case 'properties':
          import('../solid/stores/tabletSelection.js').then((m) => m.closeTabletProperties()).catch(() => escape());
          break;
        case 'markups':
          import('../solid/components/tablet/TabletMarkupsPane.jsx').then((m) => m.toggleTabletMarkups(false)).catch(() => escape());
          break;
        default: // a side drawer, or any other open drawer
          import('../solid/components/tablet/TabletShell.jsx').then((m) => m.closeDrawers()).catch(() => escape());
      }
      break;
    case 'photo':
      import('../annotations/photo-pin.js').then((m) => m.cancelPhotoPlacement()).catch(() => escape());
      break;
    case 'placing':
      import('../tools/keyboard-handlers.js').then((m) => m.finishDrawingInProgress()).catch(() => escape());
      break;
    case 'naming':
      import('../sets/sheet-naming-flow.js').then((m) => m.answerNamingFlow('cancel')).catch(() => escape());
      break;
    case 'tool':
      import('../tools/manager.js').then((m) => m.setTool('select')).catch(() => escape());
      break;
    case 'jump':
      // What the Back button on the bottom bar does.
      jumps?.jumpBack();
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
  import('../core/jump-history.js').then((m) => { jumps = m; }).catch(() => {});
  import('../core/tablet-layout.js').then((m) => { tablet = m.isTabletLayout(); }).catch(() => {});
}
