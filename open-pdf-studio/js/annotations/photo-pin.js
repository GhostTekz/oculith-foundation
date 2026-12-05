// Where a photo from Take Photo or Attach Photo goes. Context decides, with
// no question asked:
//   - one markup selected that may change: onto that markup;
//   - otherwise the last placement used (a pin by default), put on the sheet
//     at once, in the middle of the view: a photo pin (an observation issue
//     pin drawn as a camera bubble, photo-pin-draw.js) or a photo callout (a
//     framed photo with an arrow to its point, photo-callout.js).
// The new pin or callout is selected and "just placed" (just-placed.js): a
// pulsing ring and "Drag to move". A drag moves it (with a finger too, even
// when fingers pan), and a tap elsewhere on the sheet moves it there. A
// snackbar says "Photo added to the drawing" with Move (the next touch
// anywhere picks it up, photo-move-tool.js), Change (a bottom sheet with
// the three places, converting it in place) and Undo. The first time, a
// callout says where the photo is. The Take Photo button's menu (its caret,
// or a long press) picks the placement for the next photo.

import i18next from '../i18n/config.js';
import { state, getActiveDocument } from '../core/state.js';
import { CAPTURE_MAX_PHOTOS, photoTarget } from './capture.js';
import { newIssue } from './issue-pin.js';
import { PHOTO_PIN_COLOR, photoPinBoxAt } from './photo-pin-draw.js';
import { keepInside, photoSpot } from './photo-callout.js';

export const PHOTO_PIN_KIND = 'observation';
export const PHOTO_MOVE_TOOL = 'photoMove';
/** How long the snackbar (and with it the just-placed state) stays. */
export const PLACED_MS = 8000;
export const PHOTO_PIN_SIZE = 30;
export const PLACEMENTS = Object.freeze(['onto', 'pin', 'callout']);
const PLACEMENT_KEY = 'ocudraw.photoPlacement';

const tr = (key, options = {}) => i18next.t(`capture.${key}`, { ns: 'common', ...options });

/** The record of a new photo pin (pure; tested). */
export function photoPinIssue(annotations, title, now = new Date()) {
  return { ...newIssue(PHOTO_PIN_KIND, annotations, { now }), title: String(title || '').slice(0, 160), look: 'photo' };
}

/** The placement used when no markup is selected: 'pin' (default) or 'callout' (a photo callout). */
export function lastPlacement() {
  try {
    const v = localStorage.getItem(PLACEMENT_KEY);
    // 'picture' was the plain image before the photo callout replaced it.
    return v === 'callout' || v === 'picture' ? 'callout' : 'pin';
  } catch { return 'pin'; }
}

export function rememberPlacement(mode) {
  if (mode !== 'pin' && mode !== 'callout') return;
  try { localStorage.setItem(PLACEMENT_KEY, mode); } catch { /* no storage */ }
}

// A placement picked in the Take Photo menu for the next photo only.
let chosen = null;
/** The Take Photo / Attach Photo menu: where the next photo goes. */
export function choosePlacement(mode) {
  if (!PLACEMENTS.includes(mode)) return;
  chosen = mode;
  rememberPlacement(mode);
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
 * `choice` a pick from the menu; `last` the remembered placement.
 */
export function photoRoute(selected, choice = null, last = 'pin') {
  const target = photoTarget(selected);
  if (choice === 'onto') return target ? { kind: 'onto', target } : { kind: last, target: null };
  if (choice === 'pin' || choice === 'callout') return { kind: choice, target };
  return target ? { kind: 'onto', target } : { kind: last, target: null };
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
  setTool: (name) => import('../tools/manager.js').then((m) => m.setTool(name)),
  title: () => tr('photoPinTitle'),
  // Where the photo goes: the middle of the view on the sheet in front.
  centre: async (doc) => {
    const page = doc.currentPage || 1;
    const { visibleCenterOnPage } = await import('./clipboard.js');
    const c = visibleCenterOnPage(page);
    return { page, x: c?.x ?? 200, y: c?.y ?? 200 };
  },
  justPlaced: (doc, ids) => {
    import('../solid/components/PhotoPlaceBar.jsx').then((m) => m.mountPhotoPlaceBar()).catch(() => {});
    return import('./just-placed.js').then((m) => m.startJustPlaced(doc, ids, tr('dragToMove')));
  },
  coach: (doc, ann) => import('../solid/components/PhotoPlaceBar.jsx').then((m) => m.showPhotoCoach(doc, ann)).catch(() => {}),
  move: async (doc, anns, page, x, y) => {
    const { commitAnnotationMutation } = await import('./mutations.js');
    const sheet = await deps.pageSize(doc, page).catch(() => null);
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
  addCallout: async (doc, { page, x, y, photos, anchorAt = false }) => {
    const [{ createAnnotation }, { recordAdd }, cal] = await Promise.all([
      import('./factory.js'), import('../core/undo-manager.js'), import('./photo-callout.js'),
    ]);
    const viewW = document.getElementById('pdf-container')?.clientWidth || 800;
    const first = photos[0];
    const ratio = first?.width > 0 && first?.height > 0 ? first.width / first.height : 4 / 3;
    const width = calloutWidth(viewW, doc.scale || 1, cal.lastCalloutShare());
    // New: the box in the middle of the view. Changed from a pin: the arrow
    // tip where the pin pointed.
    // The arrow tip never starts under the snackbar or a bar.
    const { box, anchor } = anchorAt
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
  undo: () => import('../core/undo-manager.js').then((m) => m.undo()),
  refresh: () => {
    import('./capture-actions.js').then((c) => c.bumpCapture()).catch(() => {});
    import('./rendering.js').then((m) => {
      if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
    }).catch(() => {});
    import('../ui/panels/annotations-list.js').then((m) => m.updateAnnotationsList()).catch(() => {});
  },
  snackbar: (opts) => import('../ui/chrome/snackbar.js').then((m) => m.showSnackbar({ ms: PLACED_MS, ...opts })),
  snackbarGone: (fn) => import('../ui/chrome/snackbar.js').then((m) => m.onSnackbarHidden(fn)),
  openSheet: (placed) => import('../solid/stores/dialogStore.js').then((m) => m.openDialog('photo-placement', { placed })),
  name: (ann, doc) => import('../utils/helpers.js').then((m) => m.getAnnotationDisplayName(ann, doc.annotations)).catch(() => ''),
};
export const _forTests = { deps };

// The last placement, for the snackbar's Change and Undo.
let lastPlaced = null;
export const lastPhotoPlacement = () => lastPlaced;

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

/**
 * Puts `photos` (prepared capture photos) on the sheet of `doc` at once, in
 * the middle of the view, as `mode` ('pin' or 'callout'); selected and just
 * placed, with the snackbar. `ontoId`: the markup that was selected, which
 * Change can still put them on. Resolves to the new markups.
 */
export async function startPhotoPlacement(photos, doc = getActiveDocument(), { mode = lastPlacement(), ontoId = null } = {}) {
  if (!doc || !state.documents.includes(doc) || !photos?.length) return false;
  const kind = mode === 'callout' || mode === 'picture' ? 'callout' : 'pin';
  const list = photos.slice(0, CAPTURE_MAX_PHOTOS);
  const at = await deps.centre(doc);
  if (state.currentTool !== 'select') await deps.setTool('select');
  const anns = await deps.transaction(() => addForm(doc, kind, { ...at, photos: list }));
  if (!anns.length) return false;
  deps.refresh();
  await announce({ doc, mode: kind, anns, photos: list, ...at, ontoId });
  return true;
}

/** Ends Move mode (Back, Esc, another tool). */
export async function cancelPhotoPlacement() {
  if (state.currentTool !== PHOTO_MOVE_TOOL) return false;
  await deps.setTool('select');
  return true;
}

/** The markups of the last placement, while it is just placed (null otherwise). */
async function placedNow() {
  const placed = lastPlaced;
  if (!placed || placed.mode === 'onto') return null;
  const { activeJustPlaced } = await import('./just-placed.js');
  if (!activeJustPlaced(placed.doc)) return null;
  const ids = new Set(placed.anns.map((a) => String(a.id)));
  const anns = placed.doc.annotations.filter((a) => ids.has(String(a.id)));
  return anns.length ? { placed, anns } : null;
}

/** A tap elsewhere on the sheet while a photo is just placed: it moves there. Resolves true when it did. */
export async function moveJustPlacedTo(page, x, y) {
  const now = await placedNow();
  if (!now) return false;
  const { justPlacedMoved } = await import('./just-placed.js');
  if (justPlacedMoved()) return false;
  await deps.move(now.placed.doc, now.anns, page, x, y);
  Object.assign(now.placed, { page, x, y });
  deps.refresh();
  return true;
}

/** Move on the snackbar: the next touch anywhere picks the photo up (photo-move-tool.js). */
export async function startMoveMode() {
  if (!movingMarkups().length) return false;
  await deps.setTool(PHOTO_MOVE_TOOL);
  return true;
}

/** The markups Move mode carries (photo-move-tool.js). */
export function movingMarkups() {
  const placed = lastPlaced;
  if (!placed || placed.mode === 'onto') return [];
  const ids = new Set(placed.anns.map((a) => String(a.id)));
  return placed.doc.annotations.filter((a) => ids.has(String(a.id)));
}

async function addForm(doc, mode, { page, x, y, photos, ontoId, anchorAt = false }) {
  if (mode === 'onto') {
    const target = doc.annotations.find((a) => a.id === ontoId);
    return target ? deps.addOnto(doc, target, photos) : [];
  }
  if (mode === 'callout') return deps.addCallout(doc, { page, x, y, photos, anchorAt });
  return deps.addPin(doc, { page, x, y, issue: photoPinIssue(doc.annotations, deps.title()), photos });
}

async function announce(placed) {
  lastPlaced = placed;
  let text;
  if (placed.mode === 'onto') {
    const target = placed.doc.annotations.find((a) => a.id === placed.ontoId);
    text = tr('snackAddedTo', { name: (target && await deps.name(target, placed.doc)) || tr('snackMarkup') });
  } else {
    text = tr('snackAddedDrawing');
  }
  const actions = [
    ...(placed.mode === 'onto' ? [] : [{ id: 'move', label: tr('move'), run: () => startMoveMode() }]),
    { id: 'change', label: tr('change'), run: () => deps.openSheet(placed) },
    { id: 'undo', label: tr('undo'), run: () => undoPlacement(placed) },
  ];
  const id = await deps.snackbar({ text, actions });
  if (placed.mode !== 'onto') {
    await deps.justPlaced(placed.doc, placed.anns.map((a) => a.id));
    // The just-placed state ends with the snackbar (Move keeps the photo it carries).
    let off = null;
    off = await deps.snackbarGone?.((gone) => {
      if (gone !== id) return;
      off?.();
      if (lastPlaced === placed) import('./just-placed.js').then((m) => m.endJustPlaced()).catch(() => {});
    });
    deps.coach(placed.doc, placed.anns[0]);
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
  if (!placed || lastPlaced !== placed) return false;
  lastPlaced = null;
  await deps.undo();
  deps.refresh();
  return true;
}

/**
 * Change: the placed photos become `to` ('onto', 'pin' or 'callout') at the
 * same spot, as one undo step. Resolves to the new placement (or null).
 */
export async function changePlacement(placed, to) {
  if (!placed || !PLACEMENTS.includes(to) || to === placed.mode) return null;
  if (to === 'onto' && !placed.ontoId) return null;
  const doc = placed.doc;
  if (!doc || !state.documents.includes(doc)) return null;
  const photoIds = placed.photos.map((p) => p.id);
  // Where it points now (it may have been moved): the new form points there.
  const liveFirst = placed.mode === 'onto' ? null : doc.annotations.find((a) => a.id === placed.anns[0]?.id);
  const spot = liveFirst ? { page: liveFirst.page, ...photoSpot(liveFirst) } : {};
  const anns = await deps.transaction(async () => {
    if (placed.mode === 'onto') {
      const target = doc.annotations.find((a) => a.id === placed.ontoId);
      if (target) await deps.removePhotos(doc, target, photoIds);
    } else {
      const ids = new Set(placed.anns.map((a) => a.id));
      const live = doc.annotations.filter((a) => ids.has(a.id));
      if (live.length) await deps.remove(doc, live);
    }
    return addForm(doc, to, { ...placed, ...spot, anchorAt: !!liveFirst });
  });
  if (to !== 'onto') rememberPlacement(to);
  deps.refresh();
  const next = { ...placed, ...spot, mode: to, anns };
  await announce(next);
  return next;
}
