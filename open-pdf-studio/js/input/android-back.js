// The Android back button and back gesture (MainActivity.kt asks the page
// through window.__ocuBack, which answers at once): step back one level at
// a time, and only leave the app with nothing open.
//
//   1. an open dialog closes (as its close button does);
//   2. an open menu closes;
//   3. an open drawer closes;
//   4. Move mode for a just-placed photo ends;
//      a shape being placed point by point is finished, as Esc does;
//   5. the drawing on screen closes; with unsaved changes the usual
//      Save / Don't Save / Cancel question comes first;
//   6. nothing open: 'exit' (the shell sends the app to the background).

import { state } from '../core/state.js';

/** What back does now (pure: `page` describes what is open). */
export function backStep(page) {
  if (page.dialog) return 'dialog';
  if (page.menu) return 'menu';
  if (page.drawer) return 'drawer';
  if (page.photo) return 'photo';
  if (page.placing) return 'placing';
  if (page.documents > 0) return 'document';
  return 'exit';
}

function escape() {
  const init = { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true };
  (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', init));
  document.dispatchEvent(new KeyboardEvent('keyup', init));
}

function pageNow() {
  return {
    dialog: !!document.querySelector('.modal-overlay, .modal-dialog'),
    menu: !!document.querySelector('.context-menu.visible, .ws-menu-layer'),
    drawer: !!document.querySelector('.ws-host.open'),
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
      escape();
      break;
    case 'drawer':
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
