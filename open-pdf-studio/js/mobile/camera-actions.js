// A photo from the tablet's camera (field-bridge.js takePhoto), onto a
// markup or onto the sheet as a photo callout or a photo pin; where it goes
// is decided by annotations/photo-pin.js. The photo is stored like an
// attached photo (annotations/capture.js: ann.capturePhotos, saved in the
// PDF), downscaled to the Capture size preference.
//
// The camera app can run long enough for Android to end the editor. The
// target (the drawing, and the markup's id or "place" with the place and the
// markup that was selected) is remembered before the camera opens; on the
// next start the photo the plugin kept goes where it was meant to go, once
// its drawing is open again: onto that markup, or on the sheet, a callout
// pointing at the markup that was selected.

import i18next from '../i18n/config.js';
import { state, getActiveDocument } from '../core/state.js';
import { captureMaxEdge, exifDateToIso, CAPTURE_MAX_PHOTOS, capturePhotos } from '../annotations/capture.js';
import { startRestoredNow } from '../core/start-restored.js';

const tr = (key, options = {}) => i18next.t(`capture.${key}`, { ns: 'common', ...options });
const TARGET_KEY = 'ocudraw.cameraTarget';

function status(message) {
  import('../ui/chrome/status-bar.js').then((m) => m.updateStatusMessage(message, 5000)).catch(() => {});
}

function warn(message) {
  import('../bridge.js').then((m) => m.showMessage(message, tr('title'))).catch(() => status(message));
}

function remember(target) {
  try {
    if (target) localStorage.setItem(TARGET_KEY, JSON.stringify(target));
    else localStorage.removeItem(TARGET_KEY);
  } catch { /* no storage: the photo still arrives in this run */ }
}

function remembered() {
  try { return JSON.parse(localStorage.getItem(TARGET_KEY) || 'null'); } catch { return null; }
}

/** The capture model entry for a native camera photo (pure; tested). */
export async function photoEntry(native, preparePhoto) {
  const prepared = await preparePhoto(native.bytes, native.name);
  const date = exifDateToIso(native.exifDate);
  return date ? { ...prepared, date } : prepared;
}

/**
 * Opens the camera with `target` remembered for a restart. Resolves to the
 * native photo, or null on cancel or failure (the user is told why).
 */
async function shoot(target) {
  remember(target);
  try {
    const { takePhoto } = await import('./field-bridge.js');
    return await takePhoto({ maxEdge: captureMaxEdge(state.preferences) });
  } catch (e) {
    warn(tr('cameraFailed', { error: e?.message || String(e) }));
    return null;
  } finally {
    remember(null);
  }
}

/**
 * Takes a photo and adds it to `ann`. Resolves to the number of photos
 * added (0 on cancel or failure; the user is told why).
 */
export async function takePhotoOnto(ann, { announce = false } = {}) {
  const actions = await import('../annotations/capture-actions.js');
  if (!ann || !actions.canEditCapture(ann)) { status(tr('locked')); return 0; }
  if (capturePhotos(ann).length >= CAPTURE_MAX_PHOTOS) { warn(tr('tooManyPhotos', { count: CAPTURE_MAX_PHOTOS })); return 0; }
  const doc = getActiveDocument();
  const native = await shoot({ file: doc?.filePath || '', annotationId: ann.id });
  if (!native) return 0;
  // The markup may have been deleted, or the drawing closed, meanwhile.
  if (!doc || !state.documents.includes(doc) || !doc.annotations?.includes(ann)) return 0;
  try {
    const photo = await photoEntry(native, actions.preparePhoto);
    const added = actions.addPhotosToAnnotation(ann, [photo]);
    if (added && announce) {
      const { announcePhotosOnto } = await import('../annotations/photo-pin.js');
      await announcePhotosOnto(doc, ann, [photo]);
    } else if (added) status(tr('photosAdded', { count: added }));
    return added;
  } catch (e) {
    warn(e?.message || String(e));
    return 0;
  }
}

/**
 * Take Photo onto the sheet: the photo first, then it is put there at once
 * as a photo callout or a photo pin (`mode`). `ontoId`: the markup that was
 * selected (a callout points at it; Change can put the photo on it).
 * Resolves true once it is on the sheet.
 */
export async function takePhotoToPlace({ mode = 'callout', ontoId = null } = {}) {
  const doc = getActiveDocument();
  if (!doc) return false;
  const native = await shoot({ file: doc.filePath || '', place: true, mode, ontoId });
  if (!native || !state.documents.includes(doc) || getActiveDocument() !== doc) return false;
  try {
    const actions = await import('../annotations/capture-actions.js');
    const photo = await photoEntry(native, actions.preparePhoto);
    const { startPhotoPlacement } = await import('../annotations/photo-pin.js');
    return startPhotoPlacement([photo], doc, { mode, ontoId });
  } catch (e) {
    warn(e?.message || String(e));
    return false;
  }
}

const RECOVER_WAIT_MS = 5 * 60_000;

/**
 * How a recovered photo for the sheet is placed (pure; tested): the place it
 * was taken for and the markup that was selected then, as remembered before
 * the camera opened. Null when the photo was for a markup itself.
 */
export function recoveredPlacement(target) {
  if (!target?.place) return null;
  // 'picture' was the plain image before the photo callout replaced it.
  return { mode: target.mode === 'callout' || target.mode === 'picture' ? 'callout' : 'pin', ontoId: target.ontoId || null };
}

/**
 * Whether the recovered photo's drawing should be opened by us: it is not
 * open, it has a path, and the start's restore work (the crash-recovery
 * question included) is done (pure; tested).
 */
export function shouldOpenTarget(target, documents, startRestored, alreadyTried) {
  if (alreadyTried || !target?.file || !startRestored) return false;
  return !documents.some((d) => d?.filePath && d.filePath === target.file);
}

async function openTarget(file) {
  const [{ createTab }, { loadPDFIfNeeded }] = await Promise.all([
    import('../ui/chrome/tabs.js'), import('../pdf/loader.js'),
  ]);
  const { index } = createTab(file);
  await loadPDFIfNeeded(file, index);
}

/**
 * At start: a photo taken while the editor was ended goes onto its markup
 * once that markup's drawing is open again (crash recovery reopens it).
 */
export async function recoverCameraPhoto() {
  const target = remembered();
  const { recoverPhoto } = await import('./field-bridge.js');
  const native = await recoverPhoto();
  remember(null);
  if (!native) return false;
  const actions = await import('../annotations/capture-actions.js');
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    let opened = false;
    const tryPlace = async () => {
      if (done) return;
      if (shouldOpenTarget(target, state.documents, startRestoredNow(), opened)) {
        opened = true;
        try { await openTarget(target.file); } catch (e) { console.warn('camera recovery: drawing did not open', e); }
      }
      const doc = target ? state.documents.find((d) => d?.filePath && d.filePath === target.file) : null;
      // A photo for the sheet is placed once the start's restore work is done
      // and its drawing is the one in front: as the place it was taken for,
      // about the markup that was selected then.
      if (target?.place && startRestoredNow() && doc && doc.pdfDoc && getActiveDocument() === doc) {
        done = true;
        clearInterval(timer);
        try {
          const { startPhotoPlacement } = await import('../annotations/photo-pin.js');
          const ok = await startPhotoPlacement([await photoEntry(native, actions.preparePhoto)], doc, recoveredPlacement(target));
          if (ok) status(tr('photoRecoveredPlace'));
          resolve(ok);
        } catch (e) {
          warn(e?.message || String(e));
          resolve(false);
        }
        return;
      }
      const ann = doc?.annotations?.find((a) => a.id === target.annotationId);
      if (ann && actions.canEditCapture(ann)) {
        done = true;
        clearInterval(timer);
        try {
          actions.addPhotosToAnnotation(ann, [await photoEntry(native, actions.preparePhoto)]);
          status(tr('photoRecovered'));
          resolve(true);
        } catch (e) {
          warn(e?.message || String(e));
          resolve(false);
        }
        return;
      }
      if (Date.now() - started > RECOVER_WAIT_MS) {
        done = true;
        clearInterval(timer);
        warn(tr('photoRecoveredNoMarkup'));
        resolve(false);
      }
    };
    const timer = setInterval(tryPlace, 2000);
    tryPlace();
  });
}
