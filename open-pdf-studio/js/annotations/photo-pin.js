// Where a photo from Take Photo or Attach Photo goes. Context decides, with
// no question asked. There are three places: a photo callout (a framed
// photo with an arrow to its point, photo-callout.js), a photo pin (an
// observation issue pin drawn as a camera bubble, photo-pin-draw.js) and
// onto a markup (kept with it, behind a badge).
//   - On a tablet the photo is shown on the sheet: a photo callout, put
//     there at once. With one markup selected that may change, its arrow
//     tip is on that markup and its box beside it; otherwise it stands in
//     the middle of the view. Another place picked in Change or in the Take
//     Photo menu is remembered, apart for "a markup is selected" and
//     "nothing is selected", and used from then on.
//   - On the desktop: onto the one selected markup that may change;
//     otherwise the last placement used (a pin by default) in the middle of
//     the view.
// The new pin or callout is selected and "just placed" (just-placed.js): a
// pulsing ring and "Drag to move". A drag moves it (with a finger too, even
// when fingers pan), and a tap elsewhere on the sheet moves it there. A
// snackbar says "Photo added to the drawing" with Move (the next touch
// anywhere picks it up, photo-move-tool.js), Change (a bottom sheet with
// the three places, converting it in place) and Undo. The first time, a
// callout says where the photo is. The Take Photo button's menu (its caret,
// or a long press) picks the placement for the next photo.

import { createEffect, createRoot } from 'solid-js';
import i18next from '../i18n/config.js';
import { state, getActiveDocument, getAnnotationBounds } from '../core/state.js';
import { isTabletLayout } from '../core/tablet-layout.js';
import { CAPTURE_MAX_PHOTOS, capturePhotos, isCaptureEditable, photoTarget } from './capture.js';
import { trackUndoHistory, undoStackOf } from '../core/undo-stacks.js';
import { captureDocumentEditable, capturePlacementTarget } from './capture-target.js';
import { isLayerLocked } from './annotatie-lagen.js';
import { newIssue, isPhotoPin } from './issue-pin.js';
import { PHOTO_PIN_COLOR, photoPinBoxAt } from './photo-pin-draw.js';
import { keepInside, photoSpot } from './photo-callout.js';

export const PHOTO_PIN_KIND = 'observation';
export const PHOTO_MOVE_TOOL = 'photoMove';
/** How long the snackbar (and with it the just-placed state) stays. */
export const PLACED_MS = 8000;
export const PHOTO_PIN_SIZE = 30;
export const PLACEMENTS = Object.freeze(['onto', 'pin', 'callout']);
// The remembered place: with nothing selected, and (on a tablet) with a markup selected.
const PLACEMENT_KEY = 'ocudraw.photoPlacement';
const SELECTED_KEY = 'ocudraw.photoPlacementSelected';
// A markup no larger than this (page units) is a point to a callout's arrow.
const POINT_SIZE = 12;

const tr = (key, options = {}) => i18next.t(`capture.${key}`, { ns: 'common', ...options });

/** The record of a new photo pin (pure; tested). */
export function photoPinIssue(annotations, title, now = new Date()) {
  return { ...newIssue(PHOTO_PIN_KIND, annotations, { now }), title: String(title || '').slice(0, 160), look: 'photo' };
}

const stored = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

/**
 * The place a photo goes when the menu picked none (tested). `withMarkup`:
 * one markup that may change is selected.
 * - On a tablet: the place remembered for that case, a photo callout when
 *   none was ever picked.
 * - On the desktop: onto the markup; with none, the remembered pin or
 *   callout (a pin by default).
 */
export function lastPlacement(withMarkup = false, tablet = deps.tablet()) {
  const v = stored(PLACEMENT_KEY);
  // 'picture' was the plain image before the photo callout replaced it.
  if (!tablet) return withMarkup ? 'onto' : (v === 'callout' || v === 'picture' ? 'callout' : 'pin');
  if (!withMarkup) return v === 'pin' ? 'pin' : 'callout';
  const w = stored(SELECTED_KEY);
  return PLACEMENTS.includes(w) ? w : 'callout';
}

/** Remembers a place picked in Change or in the menu, for the case it was picked in. */
export function rememberPlacement(mode, withMarkup = false, tablet = deps.tablet()) {
  try {
    if (withMarkup && tablet) {
      if (PLACEMENTS.includes(mode)) localStorage.setItem(SELECTED_KEY, mode);
    } else if (mode === 'pin' || mode === 'callout') localStorage.setItem(PLACEMENT_KEY, mode);
  } catch { /* no storage */ }
}

// A placement picked in the Take Photo menu for the next photo only.
let chosen = null;
/** The Take Photo / Attach Photo menu: where the next photo goes (`withMarkup`: a markup was selected). */
export function choosePlacement(mode, withMarkup = false) {
  if (!PLACEMENTS.includes(mode)) return;
  chosen = mode;
  rememberPlacement(mode, withMarkup);
}
/** The menu's pick, once. */
export function takeChosenPlacement() {
  const c = chosen;
  chosen = null;
  return c;
}

/**
 * Where a photo goes (pure; tested): { kind: 'onto'|'pin'|'callout', target }.
 * `target` is the one selected markup that may change (null when none);
 * `choice` a pick from the menu; `last` the place for this case when the
 * menu picked none (lastPlacement). "Onto" without a markup falls back.
 */
export function photoRoute(selected, choice = null, last = 'pin') {
  const target = photoTarget(selected);
  const onSheet = (m) => (m === 'pin' || m === 'callout' ? m : null);
  const want = PLACEMENTS.includes(choice) ? choice : last;
  if (want === 'onto' && target) return { kind: 'onto', target };
  return { kind: onSheet(want) || onSheet(last) || 'callout', target };
}

/**
 * What a new callout about the selected markup `ann` points at (pure;
 * tested): { bounds, line } in page units for calloutBeside. A note, a pin
 * or a very small markup is a point; a line or arrow gives its line. Null
 * for a photo callout or a photo pin (a callout does not point at another
 * photo) and for a markup without bounds: the callout then stands in the
 * middle of the view.
 */
export function calloutSubject(ann, bounds) {
  if (!ann || ann.type === 'photoCallout' || isPhotoPin(ann)) return null;
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return null;
  // A box drawn from right to left or from the bottom up: its top left corner and its size.
  const box = { x: Math.min(bounds.x, bounds.x + bounds.width), y: Math.min(bounds.y, bounds.y + bounds.height), width: Math.abs(bounds.width), height: Math.abs(bounds.height) };
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 };
  if (ann.type === 'comment' || Math.max(box.width, box.height) <= POINT_SIZE) return { bounds: point, line: null };
  let line = null;
  if ([ann.startX, ann.startY, ann.endX, ann.endY].every(Number.isFinite)) line = [{ x: ann.startX, y: ann.startY }, { x: ann.endX, y: ann.endY }];
  else if (ann.type === 'polyline' && Array.isArray(ann.points) && ann.points.length >= 2 && ann.points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))) line = ann.points.map((p) => ({ x: p.x, y: p.y }));
  return { bounds: box, line };
}

/** The placements the Change sheet offers: 'onto' only with a markup to put it on. */
export function placementOptions(placed) {
  return PLACEMENTS.filter((m) => m !== 'onto' || !!placed?.ontoId);
}

/** A photo callout's width in page units: `share` of the view's width (a quarter by default) (pure; tested). */
export function calloutWidth(viewCssWidth, cssPerUnit, share = 0.25) {
  return Math.max(40, (viewCssWidth > 0 ? viewCssWidth : 800) * share / (cssPerUnit > 0 ? cssPerUnit : 1));
}


// The editor around the placement; the unit tests replace these.
const deps = {
  tablet: () => isTabletLayout(),
  bounds: (ann) => getAnnotationBounds(ann),
  // The camera and the file picker, onto a markup or to be placed (the entry points below).
  takeOnto: (ann, opts) => import('../mobile/camera-actions.js').then((m) => m.takePhotoOnto(ann, opts)),
  takeToPlace: (opts) => import('../mobile/camera-actions.js').then((m) => m.takePhotoToPlace(opts)),
  attachOnto: (ann, opts) => import('./capture-actions.js').then((m) => m.attachPhotosTo(ann, opts)),
  attachToPlace: (opts) => import('./capture-actions.js').then((m) => m.attachPhotosToPlace(opts)),
  setTool: (name) => import('../tools/manager.js').then((m) => m.setTool(name)),
  title: () => tr('photoPinTitle'),
  warnFull: () => import('../bridge.js').then((m) =>
    m.showMessage(tr('tooManyPhotos', { count: CAPTURE_MAX_PHOTOS }), tr('title'))),
  // Where the photo goes: the middle of the view on the sheet in front.
  centre: async (doc) => {
    const page = doc.currentPage || 1;
    const { visibleCenterOnPage } = await import('./clipboard.js');
    const c = visibleCenterOnPage(page);
    return { page, x: c?.x ?? 200, y: c?.y ?? 200 };
  },
  justPlaced: (doc, ids, opts) => {
    import('../solid/components/PhotoPlaceBar.jsx').then((m) => m.mountPhotoPlaceBar()).catch(() => {});
    return import('./just-placed.js').then((m) => m.startJustPlaced(doc, ids, tr('dragToMove'), opts));
  },
  coach: (doc, ann) => import('../solid/components/PhotoPlaceBar.jsx').then((m) => m.showPhotoCoach(doc, ann)).catch(() => {}),
  move: async (doc, anns, page, x, y) => {
    const { commitAnnotationMutation } = await import('./mutations.js');
    const sheet = await deps.pageSize(doc, page).catch(() => null);
    if (getActiveDocument() !== doc || !captureDocumentEditable(doc)
        || !anns.every((ann) => editablePhoto(doc, ann))) return;
    for (const ann of anns) commitAnnotationMutation(ann, (a) => movePlaced(a, page, x, y, sheet));
  },
  // Each adds the placed form and resolves to the new (or changed) markups.
  addPin: async (doc, { page, x, y, issue, photos }) => {
    const [{ createAnnotation }, { recordAdd }, { issueContents }] = await Promise.all([
      import('./factory.js'), import('../core/undo-manager.js'), import('./issue-pin.js'),
    ]);
    const box = photoPinBoxAt(x, y, PHOTO_PIN_SIZE);
    const ann = createAnnotation({
      type: 'comment', page, ...box, icon: 'comment', color: PHOTO_PIN_COLOR, fillColor: PHOTO_PIN_COLOR, popupOpen: false,
      issue, text: issueContents(issue), subject: tr('photoPinTitle'), capturePhotos: photos,
    });
    doc.annotations.push(ann);
    recordAdd(ann);
    doc.selectedAnnotations = [ann];
    doc.selectedAnnotation = ann;
    return [ann];
  },
  // One photo callout holding the photos: the box in the middle of the
  // spot, the arrow tip a short way off to the lower left.
  addCallout: async (doc, { page, x, y, photos, anchorAt = false, on = null }) => {
    const [{ createAnnotation }, { recordAdd }, cal] = await Promise.all([
      import('./factory.js'), import('../core/undo-manager.js'), import('./photo-callout.js'),
    ]);
    const viewW = document.getElementById('pdf-container')?.clientWidth || 800;
    const first = photos[0];
    const ratio = first?.width > 0 && first?.height > 0 ? first.width / first.height : 4 / 3;
    const width = calloutWidth(viewW, doc.scale || 1, cal.lastCalloutShare());
    // About a markup (`on`): the box beside it inside the view, the tip on
    // it. New otherwise: the box in the middle of the view. Changed from a
    // pin: the arrow tip where the pin pointed.
    // The arrow tip never starts under the snackbar or a bar.
    const { box, anchor } = on
      ? cal.calloutBeside(on.bounds, width, ratio, { sheet: await deps.pageSize(doc, page).catch(() => null), safe: await deps.safeView(doc, page).catch(() => null), line: on.line })
      : anchorAt
      ? cal.calloutAtAnchor({ x, y }, width, ratio, await deps.pageSize(doc, page).catch(() => null))
      : await (async () => { const pl = cal.calloutPlacement({ x, y }, width, ratio); return cal.shiftIntoView(pl.box, pl.anchor, await deps.safeView(doc, page).catch(() => null)); })();
    const ann = createAnnotation({
      type: 'photoCallout', page, ...box, arrowX: anchor.x, arrowY: anchor.y,
      color: PHOTO_PIN_COLOR, lineWidth: 1.5, leader: true, arrowStyle: 'arrow', caption: true,
      subject: tr('calloutTitle'), capturePhotos: photos,
    });
    doc.annotations.push(ann);
    recordAdd(ann);
    doc.selectedAnnotations = [ann];
    doc.selectedAnnotation = ann;
    return [ann];
  },
  // The part of the view a new callout may use, in page units: the drawing
  // area less the snackbar's band at the bottom and the bars over it.
  safeView: async (doc, page) => {
    try {
      const mod = await import('../pdf/weergave-ruimte.js');
      const el = document.getElementById('pdf-container');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      let bottom = r.bottom;
      const tt = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tt')) || 48;
      // The snackbar sits tt + 16 px above the window's bottom, about 64 px tall.
      bottom = Math.min(bottom, window.innerHeight - (tt + 16) - 64 - 12);
      let right = r.right;
      let left = r.left;
      // A tool strip or Markups pane over the drawing: its side is not used.
      for (const bar of document.querySelectorAll('.tablet-strip, .tml-pane')) {
        const b = bar.getBoundingClientRect();
        if (!(b.width > 0 && b.height > 0) || b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom) continue;
        if (b.top > r.top + r.height / 2 && b.width > r.width / 2) bottom = Math.min(bottom, b.top);
        else if (b.left > r.left + r.width / 2) right = Math.min(right, b.left);
        else if (b.right < r.left + r.width / 2) left = Math.max(left, b.right);
      }
      const top = r.top + 8;
      const a = mod.clientNaarPagina(page, left, top, doc);
      const b = mod.clientNaarPagina(page, right, bottom, doc);
      if (!a || !b) return null;
      return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
    } catch { return null; }
  },
  pageSize: async (doc, page) => {
    const { paginaMaat } = await import('../pdf/weergave-ruimte.js');
    const m = paginaMaat(page, doc);
    return m ? { width: m.breedte, height: m.hoogte } : null;
  },
  addOnto: async (doc, ann, photos) => {
    const actions = await import('./capture-actions.js');
    return actions.addPhotosToAnnotation(ann, photos) ? [ann] : [];
  },
  remove: async (doc, anns) => {
    const { deleteAnnotationsWithUndo } = await import('./mutations.js');
    deleteAnnotationsWithUndo(doc, anns);
  },
  removePhotos: async (doc, ann, ids) => {
    const { commitAnnotationMutation } = await import('./mutations.js');
    const set = new Set(ids);
    commitAnnotationMutation(ann, (a) => {
      a.capturePhotos = (a.capturePhotos || []).filter((p) => !set.has(p.id));
      if (!a.capturePhotos.length) delete a.capturePhotos;
    });
  },
  transaction: async (fn) => {
    const undo = await import('../core/undo-manager.js');
    undo.beginUndoTransaction();
    try { return await fn(); } finally { undo.endUndoTransaction(); }
  },
  undo: async (placed) => {
    const m = await import('../core/undo-manager.js');
    // Undo flushes property changes. Do that before checking which entry
    // it would pop, then call it without another await in between.
    m.flushPropertyChange();
    if (!currentPlacement(placed) || !placed.entry) return false;
    await m.undo();
    return true;
  },
  refresh: () => {
    import('./capture-actions.js').then((c) => c.bumpCapture()).catch(() => {});
    import('./rendering.js').then((m) => {
      if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
    }).catch(() => {});
    import('../ui/panels/annotations-list.js').then((m) => m.updateAnnotationsList()).catch(() => {});
  },
  snackbar: (opts) => import('../ui/chrome/snackbar.js').then((m) => m.showSnackbar({ ms: PLACED_MS, ...opts })),
  snackbarGone: (fn, id) => import('../ui/chrome/snackbar.js').then((m) =>
    m.currentSnackbar()?.id === id ? m.onSnackbarHidden(fn) : null),
  hideSnackbar: (id) => import('../ui/chrome/snackbar.js').then((m) => m.hideSnackbar(id)),
  openSheet: (placed) => import('../solid/stores/dialogStore.js').then((m) => {
    if (currentPlacement(placed)) m.openDialog('photo-placement', { placed });
  }),
  name: (ann, doc) => import('../utils/helpers.js').then((m) => m.getAnnotationDisplayName(ann, doc.annotations)).catch(() => ''),
};
export const _forTests = { deps };

// The last placement, for the snackbar's Change and Undo.
let lastPlaced = null;
export const lastPhotoPlacement = () => lastPlaced;

// Move starts after the snackbar closes. Keep only ids and weak references
// while the pointer tool is armed, never a closed PDF or the photo bytes.
let carried = null;

function editablePhoto(doc, ann) {
  return isCaptureEditable(ann) && !isLayerLocked(doc, ann);
}

function currentPlacement(placed) {
  const doc = getActiveDocument();
  return !!placed && doc === placed.doc && captureDocumentEditable(doc)
    && doc.pdfDoc === placed.pdf && undoStackOf(doc).at(-1) === placed.entry
    && placed.anns.every((ann) => editablePhoto(doc, ann));
}

/**
 * A placed photo's new spot (pure; tested): a pin's tip at (x, y) on
 * `page`; a callout's arrow tip there, its box keeping its offset and kept
 * inside the sheet (`sheet`: { width, height }, when known).
 */
export function movePlaced(ann, page, x, y, sheet = null) {
  ann.page = page;
  if (ann.type === 'photoCallout') {
    const ax = ann.arrowX ?? ann.x, ay = ann.arrowY ?? ann.y;
    const moved = keepInside({ x: ann.x + (x - ax), y: ann.y + (y - ay), width: ann.width, height: ann.height }, sheet);
    ann.x = moved.x;
    ann.y = moved.y;
    ann.arrowX = x;
    ann.arrowY = y;
  } else if (ann.type === 'image') {
    ann.x = x - (ann.width || 0) / 2;
    ann.y = y - (ann.height || 0) / 2;
  } else {
    const w = ann.width || PHOTO_PIN_SIZE;
    const box = photoPinBoxAt(x, y, w);
    ann.x = box.x;
    ann.y = box.y;
  }
  return ann;
}

/** What a callout about the markup `ontoId` of `doc` points at (calloutSubject), or null. */
function subjectOf(doc, ontoId) {
  const target = ontoId ? doc.annotations.find((a) => a.id === ontoId) : null;
  if (!target) return null;
  let bounds = null;
  try { bounds = deps.bounds(target); } catch { bounds = null; }
  const on = calloutSubject(target, bounds);
  return on ? { ...on, page: target.page || doc.currentPage || 1 } : null;
}

/**
 * Puts `photos` (prepared capture photos) on the sheet of `doc` at once as
 * `mode` ('pin' or 'callout'); selected and just placed, with the snackbar.
 * `ontoId`: the markup that was selected. A callout points at it, its box
 * beside it (a photo callout or photo pin is not pointed at); a pin, and a
 * callout with no markup, go in the middle of the view. Change can still put
 * the photos on that markup. Resolves true once they are on the sheet.
 */
export async function startPhotoPlacement(photos, doc = getActiveDocument(), { mode = lastPlacement(), ontoId = null } = {}) {
  const current = capturePlacementTarget(doc);
  if (!current?.() || !photos?.length) return false;
  const kind = mode === 'callout' || mode === 'picture' ? 'callout' : 'pin';
  const list = photos.slice(0, CAPTURE_MAX_PHOTOS);
  const on = kind === 'callout' ? subjectOf(doc, ontoId) : null;
  const at = on
    ? { page: on.page, x: on.bounds.x + on.bounds.width / 2, y: on.bounds.y + on.bounds.height / 2 }
    : await deps.centre(doc);
  if (!current()) return false;
  if (state.currentTool !== 'select') await deps.setTool('select');
  const anns = await deps.transaction(() => current() ? addForm(doc, kind, { ...at, photos: list, on }) : []);
  if (!anns.length) return false;
  deps.refresh();
  await announce({ doc, mode: kind, anns, photos: list, ...at, ontoId, about: !!on });
  return true;
}

/** Ends Move mode (Back, Esc, another tool). */
export async function cancelPhotoPlacement() {
  if (state.currentTool !== PHOTO_MOVE_TOOL) return false;
  carried = null;
  await deps.setTool('select');
  return true;
}

/** The markups of the last placement, while it is just placed (null otherwise). */
async function placedNow() {
  const placed = lastPlaced;
  if (!currentPlacement(placed) || placed.mode === 'onto') return null;
  const { activeJustPlaced } = await import('./just-placed.js');
  if (!activeJustPlaced(placed.doc)) return null;
  const ids = new Set(placed.anns.map((a) => String(a.id)));
  const anns = placed.doc.annotations.filter((a) => ids.has(String(a.id)));
  return anns.length ? { placed, anns } : null;
}

/**
 * A tap elsewhere on the sheet while a photo is just placed: it moves there.
 * Not a callout put about a markup: it points where it belongs. Resolves
 * true when it moved.
 */
export async function moveJustPlacedTo(page, x, y) {
  const now = await placedNow();
  if (!now || now.placed.about) return false;
  const { justPlacedMoved } = await import('./just-placed.js');
  if (justPlacedMoved() || !currentPlacement(now.placed)) return false;
  await deps.move(now.placed.doc, now.anns, page, x, y);
  Object.assign(now.placed, { page, x, y });
  deps.refresh();
  return true;
}

/** Move on the snackbar: the next touch anywhere picks the photo up (photo-move-tool.js). */
export async function startMoveMode(placed = lastPlaced) {
  if (!currentPlacement(placed) || placed.mode === 'onto') return false;
  carried = {
    doc: new WeakRef(placed.doc), pdf: new WeakRef(placed.pdf),
    ids: new Set(placed.anns.map((a) => a.id)),
  };
  if (!movingMarkups().length) { carried = null; return false; }
  await deps.setTool(PHOTO_MOVE_TOOL);
  return true;
}

/** The markups Move mode carries (photo-move-tool.js). */
export function movingMarkups() {
  const doc = getActiveDocument();
  if (!carried || doc !== carried.doc.deref() || !captureDocumentEditable(doc)
      || doc.pdfDoc !== carried.pdf.deref()) return [];
  return doc.annotations.filter((a) => carried.ids.has(a.id) && editablePhoto(doc, a));
}

async function addForm(doc, mode, { page, x, y, photos, ontoId, anchorAt = false, on = null }) {
  if (mode === 'onto') {
    const target = doc.annotations.find((a) => a.id === ontoId);
    return target ? deps.addOnto(doc, target, photos) : [];
  }
  if (mode === 'callout') return deps.addCallout(doc, { page: on?.page || page, x, y, photos, anchorAt, on });
  return deps.addPin(doc, { page, x, y, issue: photoPinIssue(doc.annotations, deps.title()), photos });
}

// Attaching to a markup can load this module after the edit. A newer
// command may already be on top by the time the announcement arrives.
function addedPhoto(entry, placed) {
  if (entry.type === 'compound') return entry.commands.some((cmd) => addedPhoto(cmd, placed));
  const markup = entry.type === 'addAnnotation' ? entry.annotation : entry.newState;
  return !!markup && placed.anns.some((a) => a.id === markup.id)
    && placed.photos.some((photo) => markup.capturePhotos?.some((p) => p.id === photo.id)
      && !entry.oldState?.capturePhotos?.some((p) => p.id === photo.id));
}

async function announce(placed) {
  const doc = placed.doc;
  placed.pdf = doc.pdfDoc;
  placed.entry = undoStackOf(doc).at(-1);
  if (!currentPlacement(placed) || (placed.entry && !addedPhoto(placed.entry, placed))) return;
  let text;
  if (placed.mode === 'onto') {
    const target = doc.annotations.find((a) => a.id === placed.ontoId);
    text = tr('snackAddedTo', { name: (target && await deps.name(target, doc)) || tr('snackMarkup') });
  } else {
    text = tr('snackAddedDrawing');
  }
  if (!currentPlacement(placed)) return;
  // The snackbar hides before dispatching its button. Each action must
  // carry its own target and check that it still belongs to this edit.
  const actions = [
    ...(placed.mode === 'onto' ? [] : [{ id: 'move', label: tr('move'), run: () => startMoveMode(placed) }]),
    { id: 'change', label: tr('change'), run: () => currentPlacement(placed) && deps.openSheet(placed) },
    { id: 'undo', label: tr('undo'), run: () => undoPlacement(placed) },
  ];
  const id = await deps.snackbar({ text, actions });
  lastPlaced = placed;
  let dispose, off;
  off = await deps.snackbarGone((gone) => {
    if (gone !== id) return;
    off?.();
    dispose?.();
    if (lastPlaced !== placed) return;
    lastPlaced = null;
    if (placed.mode !== 'onto') import('./just-placed.js').then((m) => {
      if (!lastPlaced) m.endJustPlaced();
    }).catch(() => {});
  }, id);
  if (!off || lastPlaced !== placed) {
    off?.();
    if (lastPlaced === placed) lastPlaced = null;
    return;
  }
  // Close immediately on another tab or an unrelated edit. A drag or tap
  // moving this photo keeps the controls and targets the move's own Undo.
  createRoot((stop) => {
    dispose = stop;
    createEffect(() => {
      trackUndoHistory();
      const history = undoStackOf(doc);
      const top = history.at(-1);
      if (top?.type === 'modifyAnnotation' && placed.mode !== 'onto' && history.at(-2) === placed.entry
          && placed.anns.some((a) => a.id === top.id)
          && ['x', 'y', 'page', 'arrowX', 'arrowY'].some((k) => top.oldState?.[k] !== top.newState?.[k])) {
        placed.entry = top;
      }
      if (!currentPlacement(placed)) deps.hideSnackbar(id);
    });
  });
  if (placed.mode !== 'onto' && currentPlacement(placed)) {
    await deps.justPlaced(doc, placed.anns.map((a) => a.id), { tapMoves: !placed.about });
    if (lastPlaced === placed) deps.coach(doc, placed.anns[0]);
  }
}

/** The anchor of photos put onto a markup: the top right of its box. */
function anchorOf(ann) {
  const pts = Array.isArray(ann.points) && ann.points.length ? ann.points : null;
  const x0 = pts ? Math.min(...pts.map((p) => p.x)) : (ann.x ?? ann.x1 ?? 0);
  const y0 = pts ? Math.min(...pts.map((p) => p.y)) : (ann.y ?? ann.y1 ?? 0);
  const x1 = pts ? Math.max(...pts.map((p) => p.x)) : x0 + (ann.width || 0);
  return { page: ann.page || 1, x: x1, y: y0 };
}

/** Photos put straight onto a markup (its own command path): announced like a placement. */
export async function announcePhotosOnto(doc, target, photos) {
  if (!doc || !target || !photos?.length) return;
  await announce({ doc, mode: 'onto', anns: [target], photos, ...anchorOf(target), ontoId: target.id });
}

/** Snackbar Undo: takes the placement back (one undo step). */
export async function undoPlacement(placed) {
  if (!currentPlacement(placed) || (lastPlaced && lastPlaced !== placed)) return false;
  lastPlaced = null;
  if (await deps.undo(placed) === false) return false;
  deps.refresh();
  return true;
}

/**
 * Change: the placed photos become `to` ('onto', 'pin' or 'callout') at the
 * same spot, as one undo step; photos taken off a markup become a callout
 * that points at it. The pick is remembered for its case (a markup was
 * selected, or none). Resolves to the new placement (or null).
 */
export async function changePlacement(placed, to) {
  if (!placed || !PLACEMENTS.includes(to) || to === placed.mode) return null;
  if (to === 'onto' && !placed.ontoId) return null;
  const doc = placed.doc;
  if (!currentPlacement(placed)) return null;
  if (to === 'onto') {
    const target = doc.annotations.find(a => a.id === placed.ontoId);
    if (!editablePhoto(doc, target)) return null;
    // The ordinary append helper caps the list. Change removes the original
    // pin or callout, so a partial append would permanently lose photos.
    if (capturePhotos(target).length + placed.photos.length > CAPTURE_MAX_PHOTOS) {
      await deps.warnFull();
      return null;
    }
  } else if (!capturePlacementTarget(doc)) return null;
  const photoIds = placed.photos.map((p) => p.id);
  // Where it points now (it may have been moved): the new form points there.
  const liveFirst = placed.mode === 'onto' ? null : doc.annotations.find((a) => a.id === placed.anns[0]?.id);
  const spot = liveFirst ? { page: liveFirst.page, ...photoSpot(liveFirst) } : {};
  let about = false;
  const anns = await deps.transaction(async () => {
    if (!currentPlacement(placed)) return [];
    if (placed.mode === 'onto') {
      const target = doc.annotations.find((a) => a.id === placed.ontoId);
      if (target) await deps.removePhotos(doc, target, photoIds);
    } else {
      const ids = new Set(placed.anns.map((a) => a.id));
      const live = doc.annotations.filter((a) => ids.has(a.id));
      if (live.length) await deps.remove(doc, live);
    }
    // Off the markup, as a callout: about that markup again.
    const on = to === 'callout' && placed.mode === 'onto' ? subjectOf(doc, placed.ontoId) : null;
    about = !!on;
    return addForm(doc, to, { ...placed, ...spot, anchorAt: !!liveFirst, on });
  });
  if (!anns.length) return null;
  rememberPlacement(to, !!placed.ontoId);
  deps.refresh();
  const next = { ...placed, ...spot, mode: to, anns, about: about && to === 'callout' };
  await announce(next);
  return next;
}

/**
 * Take Photo ('camera') or Attach Photo ('files') by the route for
 * `selected` (the selected markups): onto the markup, or on the sheet with
 * the markup kept for the arrow and for Change. Always announced with the
 * snackbar. Every entry point but a markup's own photo list goes through
 * here.
 */
export async function photoByRoute(source, selected) {
  const r = photoRoute(selected, takeChosenPlacement(), lastPlacement(!!photoTarget(selected)));
  const camera = source === 'camera';
  if (r.kind === 'onto') return (camera ? deps.takeOnto : deps.attachOnto)(r.target, { announce: true });
  return (camera ? deps.takeToPlace : deps.attachToPlace)({ mode: r.kind, ontoId: r.target?.id || null });
}

/**
 * A photo from a markup's own menu or selection bar. On a tablet by the
 * route, as everywhere else; on the desktop onto that markup, as before.
 */
export async function photoForMarkup(ann, source) {
  if (!ann) return 0;
  if (deps.tablet()) return photoByRoute(source, [ann]);
  return (source === 'camera' ? deps.takeOnto : deps.attachOnto)(ann);
}
