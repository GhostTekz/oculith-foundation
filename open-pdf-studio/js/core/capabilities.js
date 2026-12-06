// What the editor offers on this platform: the one place that says which
// desktop features the tablet editor (Android, iOS) leaves out for now. Each
// comes back once it works on a tablet. Menus, the command registry and the
// components that show these features ask here; nothing else tests for
// mobile to hide a feature.

import { isMobile, isPhoneScreen } from './platform.js';

// Feature -> why it is off on a tablet.
const OFF_ON_MOBILE = {
  windowControls: 'one full-screen window; the system owns minimise and close',
  detachedWindows: 'no second window or process: tab tear-off, panel pop-out',
  batch: 'batch runs read and write folders of files',
  folders: 'folder pickers and folder lists (sets, batch, exports to a folder)',
  ocr: 'the OCR engine is a desktop library',
  print: 'the WebView has no print path yet',
  mcp: 'the AI connection is a local server and a desktop bridge',
  extensions: 'extensions install files into the desktop profile',
  updater: 'app stores update the app (an Android build with its own update channel does: androidSelfUpdate)',
  fileAssociations: 'the system decides which app opens a PDF',
  screenshotHotkey: 'a desktop-wide shortcut and clipboard capture',
  cad: 'DWG/DXF import and export run desktop converters on file paths',
};

// Feature -> why only a tablet offers it (the native field plugin,
// src-tauri/src/mobile_field.rs). The desktop has its own way for each.
const ONLY_ON_MOBILE = {
  share: 'the system share sheet (a desktop saves the file and attaches it)',
  camera: 'the system camera app writes a photo for the editor',
  keepAwake: 'a desktop does not dim while a drawing is open',
  setFolder: 'a folder chosen once through the system folder picker (tree URI)',
  systemPrint: "Android's print framework (the desktop has its own print dialog)",
  managedConfig: 'company presets from Android managed configurations',
  sheetNaming: 'naming the sheets by finger from the title block (the desktop has Document > Page Labels)',
  showLinks: 'outlining the links a finger can follow (the desktop shows them on hover)',
};

// Commands that belong to a feature (exact ids, or a prefix ending in '.').
const FEATURE_COMMANDS = {
  batch: ['batch.'],
  ocr: ['document.ocr'],
  print: ['file.print'],
  mcp: ['help.aiConnections'],
  extensions: ['help.extensions'],
  updater: ['help.checkForUpdates'],
  fileAssociations: ['help.fileAssociations'],
  screenshotHotkey: ['file.annotateScreenshot'],
  cad: ['file.exportCad'],
  share: ['file.share'],
  camera: ['tools.markup.takePhoto'],
  systemPrint: ['file.printSystem'],
  sheetNaming: ['document.nameSheets'],
  showLinks: ['view.showLinks'],
};

// Menu-bar menus that belong to a feature.
const FEATURE_MENUS = {
  batch: ['batch'],
};

function onMobile() {
  try { return isMobile(); } catch { return false; } // no window (unit tests)
}

/**
 * An Android build with an update channel (the release build sets
 * VITE_OCULITH_ANDROID_SELF_UPDATE with the manifest key): it updates itself
 * from the Foundation releases (mobile/self-update.js), so Help ▸ Check for
 * Updates is offered there. Not in a Play build.
 */
export function androidSelfUpdate(env = import.meta.env) {
  try {
    return env?.VITE_OCULITH_ANDROID_SELF_UPDATE === 'true' && window.__TAURI__?.os?.type?.() === 'android';
  } catch { return false; }
}

/** Whether `feature` (a key of OFF_ON_MOBILE or ONLY_ON_MOBILE) is offered here. */
export function hasCapability(feature) {
  if (Object.hasOwn(ONLY_ON_MOBILE, feature)) return onMobile();
  if (feature === 'updater' && androidSelfUpdate()) return true;
  return !(onMobile() && Object.hasOwn(OFF_ON_MOBILE, feature));
}

function featureOfCommand(id) {
  for (const [feature, ids] of Object.entries(FEATURE_COMMANDS)) {
    if (ids.some((x) => (x.endsWith('.') ? id.startsWith(x) : id === x))) return feature;
  }
  return null;
}

/** Whether the command `id` is offered here (unregistered otherwise). */
export function commandAvailable(id) {
  const feature = typeof id === 'string' ? featureOfCommand(id) : null;
  return !feature || hasCapability(feature);
}

/** Whether the menu-bar menu `id` is offered here. */
export function menuAvailable(id) {
  for (const [feature, ids] of Object.entries(FEATURE_MENUS)) {
    if (ids.includes(id) && !hasCapability(feature)) return false;
  }
  return true;
}

/**
 * Does this screen run the full editor? The desktop and tablets do; a phone
 * gets the small viewer (MobileApp.jsx).
 */
export function fullEditorUi() {
  try { return !isMobile() || !isPhoneScreen(); } catch { return true; }
}

export const _forTests = { OFF_ON_MOBILE, ONLY_ON_MOBILE, FEATURE_COMMANDS, FEATURE_MENUS, featureOfCommand };
