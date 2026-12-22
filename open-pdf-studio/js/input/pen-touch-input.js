// Pen and touch on the drawing surface (#pdf-container), wired to the rules
// in pointer-policy.js. One set of capture listeners on window sees every
// pointer event before the tool dispatcher, the viewport and the panels:
//
// - mouse: untouched (desktop behaviour stays exactly as it was);
// - pen: reaches the tools and draws; the eraser end and the barrel button
//   held erase (the eraser tool for that stroke, then the tool comes back);
//   its hover keeps palm rejection armed;
// - touch: pans and pinch-zooms, taps select (Select and Hand tools), a long
//   press opens the context menu, two- and three-finger taps undo and redo.
//   With "Draw with finger" on, one finger draws like the pen and a second
//   finger turns the stroke into a pinch;
// - a note being typed on a tablet: a finger pans and zooms the drawing
//   under it and a tap ends the note; a pen or mouse press ends it too;
// - palms: touch is ignored while a pen is down or near, and shortly after;
// - pointercancel ends the stroke in progress without leaving a markup.

import { state, getActiveDocument, getAnnotationBounds } from '../core/state.js';
import { resolvePointerCoords } from '../tools/tool-context.js';
import {
  pointerRole, penEraseMode, createPalmGuard, createTouchGestures, fingerDraws, MULTI_TAP_AFTER_PEN_MS,
  TAP_SLOP_PX, TAP_MAX_MS,
  noteTypingRole, noteTypingGesture,
} from './pointer-policy.js';
import { linkAtPoint, followLink, tapFollowsLink, createPenLinkTap, blocksNativeLinkClick } from '../pdf/link-tap.js';
import { findAnnotationAt } from '../annotations/geometry.js';
import { activeDrawingToolPreset } from '../tools/tool-chest-presets.js';
import { onLeavingSheet } from '../core/document-lifecycle.js';
import { cancelPointerGesture } from '../tools/tool-dispatcher.js';
import { hideMenu } from '../bridge.js';
import { showInkPrediction, clearInkPrediction } from './ink-prediction.js';
import * as nav from './touch-navigation.js';
import { isTabletLayout } from '../core/tablet-layout.js';
import { isMobile } from '../core/platform.js';
import { createPenButton } from './pen-button.js';
import { setSnapPointer, snapRadiusPx } from '../tools/snap-engine.js';
import { hasSnapGeometryAt, ensureSnapGeometryNear } from '../tools/pdf-snap-extractor.js';
import { statusText } from '../tools/snap-kind-label.js';
import { showLoupe, hideLoupe } from './touch-loupe.js';
import { selectMoreMode } from '../solid/stores/tabletSelection.js';
import { wantsPenSelectMore, penSelectMoreDown, penSelectMoreUp } from './select-more-pen.js';
import { typingNote, closeTypingNote } from '../solid/stores/stickyNotePopupStore.js';

// Tools whose points a finger or a pen places with a loupe (touch-loupe.js).
const LOUPE_TOOLS = new Set(['measureDistance', 'measureArea', 'measurePerimeter', 'measurePolylength',
  'measureAngle', 'count', 'calibrationPick', 'polyline', 'cloudPolyline', 'raceway']);
// Markups whose grips a finger or a pen drags with a loupe (the measured points).
const LOUPE_GRIP_TYPES = new Set(['measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle',
  'measureRadius', 'measureArc', 'measureVolume', 'measureRaceway']);
// The contact the loupe follows: { id, x, y, target, grip } (grip: shown only
// while that contact drags a measurement's grip).
let loupe = null;
let loupeFrame = 0;

const synthetic = new WeakSet();
const longPressMenus = new WeakSet(); // contextmenu events of a long press
// Tools that place a point per tap. A finger places its point when it lifts,
// not when it lands: a second finger (a pinch, a two-finger tap) that turns
// the touch into a gesture then leaves no stray point behind.
const POINT_TOOLS = new Set(['measureArea', 'measurePerimeter', 'measurePolylength', 'measureAngle',
  'polyline', 'cloudPolyline', 'count', 'calibrationPick', 'spline', 'splineArrow', 'raceway',
  'radius', 'diameter', 'measureRadius3', 'measureArc', 'measureVolume', 'addHole']);
const deferredPoints = new Map(); // touch pointer id -> the tool awaiting the lift
function deferFingerPoint(tool) {
  if (POINT_TOOLS.has(tool)) return true;
  // Length, Line and Arrow also accept a drag from their first point.
  // Keep that preview live, but don't let the start of a pinch commit
  // their second point, even if point one is waiting for snap geometry.
  if (tool === 'measureDistance') return !!state.dimPoints?.length;
  if (tool === 'line' || tool === 'arrow') return !!(state.isDrawing || activeDrawingToolPreset(tool));
  return false;
}
// Tools whose points snap to the drawing: a point of theirs is not placed
// before the drawing's snap geometry around it is read (holdForGeometry).
const SNAP_WAIT_TOOLS = new Set([...LOUPE_TOOLS, ...POINT_TOOLS, 'line', 'arrow']);
// Pens and fingers waiting for that geometry, oldest first:
// { id, down, queue, lifted, ready, tool } (holdForGeometry).
const held = [];
let penPoint = null;               // { id, before }: a pen down that may place a point
let keys = null;                   // keyboard-handlers.js, once loaded
import('../tools/keyboard-handlers.js').then((m) => { keys = m; }).catch(() => {});
const palm = createPalmGuard();
const touchOwned = new Set();     // touch pointers the gesture recognizer has
const touchDrawing = new Map();   // touch pointers drawing (Draw with finger): id -> {x, y}
const swallowed = new Set();      // pointers whose remaining events are dropped
let activeStroke = null;          // pointerId of the stroke on the surface (any type)
let eraseOverride = null;         // { id, prevTool } while a pen button erases
let touchSeenAt = -Infinity;      // last touch on the surface (native contextmenu filter)
let eraseEndedAt = -Infinity;     // a pen button's contextmenu can follow the release
let installed = false;
let penGoneTimer = 0;             // clears the pen's hover preview once it is gone
let penUpAt = null;               // where the pen lifted ({x, y})
const penLinkTap = createPenLinkTap(); // a pen's tap on a link with Select or Hand (tablet)
let linkFollowedAt = -Infinity;   // when the pen last followed a link (native click guard)

const now = () => performance.now();
// When the event happened (not when a busy main thread got to it): tap and
// long-press timing is measured on these.
const eventTime = (e) => (e.timeStamp > 0 ? e.timeStamp : now());
const prefs = () => state.preferences || {};
const tablet = isTabletLayout();
// A touch device (a tablet, or a phone running the small viewer): in Auto a
// finger draws with a drawing tool until a pen is seen (pointer-policy.js).
// A phone has no pen; without this its drawing tools did nothing by finger.
const touchDevice = (() => { try { return isMobile(); } catch { return false; } })();
// A pen side button the page does not see as a pointer button (pen-button.js).
const penButton = createPenButton({
  getTool: () => state.currentTool,
  setTool: (tool) => { import('../tools/manager.js').then((m) => m.setTool(tool)).catch(() => {}); },
});

/**
 * The first real pen on this install: remembered (prefs.penSeen), so that
 * Auto finger-draw turns into pen-only for good. On a tablet in Auto the
 * 'ocudraw:pen-detected' event lets the layout say so.
 */
function notePenSeen(e) {
  const p = state.preferences;
  if (!p || p.penSeen || !e.isTrusted) return;
  const wasDrawing = fingerDraws(p, { tablet: touchDevice });
  p.penSeen = true;
  import('../core/preferences.js').then((m) => m.savePreferences()).catch(() => {});
  if (wasDrawing && !fingerDraws(p, { tablet: touchDevice })) {
    window.dispatchEvent(new CustomEvent('ocudraw:pen-detected'));
  }
}
const hasDoc = () => !!getActiveDocument()?.pdfDoc;

// Controls inside the page area that keep their own pointer handling.
const NOT_SURFACE = 'input, textarea, select, button, a[href], [contenteditable=""], [contenteditable="true"], '
  + '.inline-text-editor, .canvas-scrollbar, .compare-view';

/** Whether the event is on the page area (and not on a control inside it). */
export function onDrawingSurface(target) {
  if (!target || typeof target.closest !== 'function') return false;
  if (!target.closest('#pdf-container')) return false;
  return !target.closest(NOT_SURFACE);
}

function block(e) {
  if (e.cancelable) e.preventDefault();
  e.stopImmediatePropagation();
}

function redispatch(e, type, init = {}) {
  const ev = new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, view: window,
    pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
    pressure: e.pressure, tiltX: e.tiltX, tiltY: e.tiltY, width: e.width, height: e.height,
    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    button: e.button, buttons: e.buttons,
    ...init,
  });
  synthetic.add(ev);
  (init.target || e.target).dispatchEvent(ev);
  return ev;
}

// ── Pen buttons: a stroke with the eraser ───────────────────────────────────
function startErase(e) {
  eraseOverride = { id: e.pointerId, prevTool: state.currentTool };
  if (state.currentTool !== 'eraser') state.currentTool = 'eraser';
  block(e);
  redispatch(e, 'pointerdown', { button: 0, buttons: 1 });
}

function endErase(restoreOnly = false) {
  const o = eraseOverride;
  eraseOverride = null;
  if (!o) return;
  eraseEndedAt = now();
  if (!restoreOnly) cancelPointerGesture();
  if (state.currentTool === 'eraser' && o.prevTool !== 'eraser') state.currentTool = o.prevTool;
}

// ── Pen hover preview ───────────────────────────────────────────────────────
// A hovering pen shows where it lands (the tool's snap marker). When the pen
// leaves, or lifts on a device that reports no hover, the marker goes too.
function clearPenPreview() {
  penGoneTimer = 0;
  if (state.isDrawing || !state.lastSnapResult) return;
  state.lastSnapResult = null;
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return;
  import('../annotations/rendering.js').then((m) => {
    if (doc.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
  });
}

function penGoneSoon() {
  clearTimeout(penGoneTimer);
  penGoneTimer = setTimeout(clearPenPreview, 400);
}

// ── Touch gestures ──────────────────────────────────────────────────────────
// The surface cancels the browser's touch handling (onTouchStart), so a tap
// sends no compatibility mouse events or click: send them here, as a tap
// elsewhere would, so outside-click closers and click handlers still work.
function compatMouse(target, x, y) {
  for (const type of ['mousedown', 'mouseup', 'click']) {
    const ev = new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true, view: window, detail: 1,
      clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: type === 'mousedown' ? 1 : 0,
    });
    synthetic.add(ev);
    target.dispatchEvent(ev);
  }
}

function tapAt(x, y, id) {
  const target = document.elementFromPoint(x, y);
  if (!target) return;
  // A finger tap away from a text box being edited ends its editing, as a
  // click away does (tool-dispatcher), whatever the tool: with a finger the
  // tap never reached the page's pointer handling when the tool pans.
  if (state.isEditingText && !target.closest?.('.inline-text-editor')) {
    import('../tools/text-editing.js').then((m) => m.finishTextEditing()).catch(() => {});
    return;
  }
  if (!onDrawingSurface(target)) return;
  // A link in the PDF under the finger is followed, whatever the tool (a
  // tablet; pdf/link-tap.js). Beside a small link, in its wider touch
  // target, a markup under the finger comes first with Select and Hand.
  if (tablet && hasDoc()) {
    const link = linkAtPoint(x, y);
    if (link && (link.direct || !markupAt(target, x, y))) { followLink(link.el); return; }
  }
  // Select and Hand: a tap selects (or opens) the markup under the finger.
  // A tap on the markup that is already the selection opens it for editing,
  // as a double-click does on the desktop (its text, a note's popup, ...).
  if (['select', 'hand'].includes(state.currentTool) && hasDoc()) {
    const doc = getActiveDocument();
    const before = doc?.selectedAnnotations?.length === 1 ? doc.selectedAnnotation : null;
    // "Select more" on a tablet: the tap adds the markup to the selection
    // (as a Shift+click does) or takes a selected one out.
    const adding = selectMoreMode();
    const countBefore = doc?.selectedAnnotations?.length || 0;
    const base = { pointerId: id, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
      screenX: x, screenY: y, pressure: 0.5, button: 0, target, shiftKey: adding };
    redispatch(base, 'pointerdown', { buttons: 1 });
    redispatch(base, 'pointerup', { buttons: 0, pressure: 0 });
    if (adding) {
      if ((doc?.selectedAnnotations?.length || 0) === countBefore) deselectAt(doc, base);
      return;
    }
    const after = doc?.selectedAnnotations?.length === 1 ? doc.selectedAnnotation : null;
    // A photo pin opens its photos on the tap itself (select-tool.js), so a
    // second tap must not also open its record.
    if (before && after === before && !state.isDragging && !state.isResizing && before.issue?.look !== 'photo') {
      const dbl = new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, screenX: x, screenY: y, button: 0, detail: 2 });
      synthetic.add(dbl);
      // To the page's markup canvas (where the double-click handler is), not
      // the element on top of it (the text layer).
      const canvas = document.elementsFromPoint(x, y).find((n) => n.id === 'annotation-canvas'
        || n.classList?.contains('annotation-canvas')) || target;
      canvas.dispatchEvent(dbl);
      return;
    }
  }
  compatMouse(target, x, y);
}

// Whether a tap here would select a markup (Select and Hand).
function markupAt(target, x, y) {
  if (!['select', 'hand'].includes(state.currentTool)) return false;
  try {
    const c = resolvePointerCoords({ clientX: x, clientY: y, target });
    return !!c?.canvas && !!findAnnotationAt(c.x, c.y, c.pageNum ?? null);
  } catch { return false; }
}

// A finger that draws lifted after a still, short tap on a link, with a tool
// for which such a tap makes nothing or a dot (pdf/link-tap.js): the link is
// followed and the dot is not drawn. `d` is the finger's touchDrawing entry.
function followLinkOnDrawTap(e, d) {
  if (!tablet || !d || d.t0 == null || activeStroke !== e.pointerId || !hasDoc()) return false;
  const tool = state.currentTool;
  if (!tapFollowsLink({ role: 'touch-draw', tool, preset: !!activeDrawingToolPreset(tool) })) return false;
  const far = Math.max(d.far || 0, Math.hypot(e.clientX - d.x0, e.clientY - d.y0));
  if (far >= TAP_SLOP_PX || eventTime(e) - d.t0 > TAP_MAX_MS) return false;
  const link = linkAtPoint(d.x0, d.y0);
  if (!link) return false;
  cancelPointerGesture();
  block(e);
  followLink(link.el);
  return true;
}

// A pen's still, short tap with Select or Hand on a link (createPenLinkTap):
// follow it as a finger's tap does (tapAt). A markup under the pen comes
// first beside a small link; inside the link's own rectangle the link wins.
function followPenLink(x, y, target) {
  if (!hasDoc() || !['select', 'hand'].includes(state.currentTool)) return;
  const link = linkAtPoint(x, y);
  if (!link || (!link.direct && markupAt(target, x, y))) return;
  linkFollowedAt = now();
  followLink(link.el);
}

// The browser's own click on a link right after the pen followed it is not
// followed a second time (one tap, one follow).
function onLinkClick(e) {
  if (blocksNativeLinkClick({ isTrusted: e.isTrusted, onLink: !!e.target?.closest?.('.pdf-link'), at: now(), followedAt: linkFollowedAt })) block(e);
}

// "Select more": a tap on a selected markup takes it out of the selection.
function deselectAt(doc, e) {
  let coords;
  try { coords = resolvePointerCoords(e); } catch { return; }
  if (!doc || !coords?.canvas) return;
  const list = doc.selectedAnnotations || [];
  // A fingertip on the outline counts (half of the handles' reach).
  const reach = 12 / (doc.scale || 1);
  const hit = [...list].reverse().find((a) => {
    if (a.page != null && coords.pageNum != null && a.page !== coords.pageNum) return false;
    const b = getAnnotationBounds(a);
    return !!b && coords.x >= b.x - reach && coords.x <= b.x + b.width + reach && coords.y >= b.y - reach && coords.y <= b.y + b.height + reach;
  });
  if (!hit) return;
  const rest = list.filter((a) => a !== hit);
  doc.selectedAnnotations = rest;
  doc.selectedAnnotation = rest[0] || null;
  import('../ui/panels/properties-panel.js').then((m) => {
    if (rest.length > 1) {
      m.showMultiSelectionProperties();
      import('../annotations/rendering.js').then((r) => (doc.viewMode === 'continuous' ? r.redrawContinuous() : r.redrawAnnotations()));
    } else if (rest.length === 1) m.showProperties(rest[0]);
    else m.hideProperties();
  }).catch(() => {});
}

function editSelectedAt(x, y) {
  if (state.isDragging || state.isResizing) return;
  if (getActiveDocument()?.selectedAnnotation?.issue?.look === 'photo') return;
  const target = document.elementFromPoint(x, y);
  if (!target) return;
  const dbl = new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, view: window,
    clientX: x, clientY: y, screenX: x, screenY: y, button: 0, detail: 2 });
  synthetic.add(dbl);
  const canvas = document.elementsFromPoint(x, y).find((n) => n.id === 'annotation-canvas'
    || n.classList?.contains('annotation-canvas')) || target;
  canvas.dispatchEvent(dbl);
}

function longPressAt(x, y) {
  const target = document.elementFromPoint(x, y);
  if (!target) return;
  const ev = new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, composed: true, view: window,
    clientX: x, clientY: y, screenX: x, screenY: y, button: 2, buttons: 0,
  });
  synthetic.add(ev);
  longPressMenus.add(ev);
  target.dispatchEvent(ev);
}

/**
 * Whether a contextmenu event is a finger's long press. It opens the menu
 * whatever tool is active: a drawing tool does not give way to the Hand tool,
 * as it does on a right-click.
 */
export function isLongPressMenu(e) {
  return longPressMenus.has(e);
}

function onGesture(a) {
  // A note is being typed (tablet): pan and pinch move the drawing under
  // it; a tap ends the note; nothing else happens (noteTypingGesture).
  if (tablet && typingNote() != null) {
    const what = noteTypingGesture(a.type);
    if (what === 'ignore') return;
    if (what === 'close') { closeTypingNote(); return; }
  }
  switch (a.type) {
    case 'pan-start': nav.panStart(a.x, a.y); break;
    case 'pan': nav.panMove(a.dx, a.dy, a.x, a.y); break;
    case 'pan-end': nav.panEnd(); break;
    case 'pinch-start': nav.pinchStart(a.cx, a.cy); break;
    case 'pinch': nav.pinchMove(a.scale, a.cx, a.cy, a.dx, a.dy); break;
    case 'pinch-end': void nav.pinchEnd(); break;
    case 'tap': tapAt(a.x, a.y, a.id); break;
    case 'long-press': longPressAt(a.x, a.y); break;
    // Undo and redo by fingers say so (the tablet layout shows it, with the
    // way back), so a gesture never removes work silently.
    case 'undo':
      // Placing points: the two-finger tap takes back the last point, not
      // the markup before.
      if (keys && keys.pointsInProgress() > 0) { keys.undoLastPoint(); break; }
      if (hasDoc()) import('../core/undo-manager.js').then((m) => { m.undo(); window.dispatchEvent(new CustomEvent('ocudraw:gesture-undo', { detail: { kind: 'undo' } })); });
      break;
    case 'redo': if (hasDoc()) import('../core/undo-manager.js').then((m) => { m.redo(); window.dispatchEvent(new CustomEvent('ocudraw:gesture-undo', { detail: { kind: 'redo' } })); }); break;
    default: break;
  }
}

const gestures = createTouchGestures({
  onAction: onGesture,
  // Not while the writing hand settles after the pen (palm rejection).
  multiTap: () => prefs().touchUndoGestures !== false && palm.sincePen(now()) > MULTI_TAP_AFTER_PEN_MS,
});

// A finger drawing (Draw with finger) and a second finger lands: the stroke
// is dropped and both fingers go to the gesture recognizer.
function fingerStrokeToGesture() {
  deferredPoints.clear();
  endLoupe();
  for (const [id, p] of touchDrawing) {
    dropHeldContact(id); // nor does a finger held for the geometry (no stray stroke later)
    if (activeStroke === id) { cancelPointerGesture(); activeStroke = null; }
    touchDrawing.delete(id);
    touchOwned.add(id);
    gestures.down(id, p.x, p.y, now());
  }
}

// With Select, a finger pans the page, except on the selected markup (or a
// handle of it, within half a touch target): there it moves or resizes the
// markup, as the pen and the mouse do. Without this a markup could only be
// moved with a pen.
const HANDLE_REACH_PX = 24;
function onSelectedMarkup(e) {
  if (state.currentTool !== 'select') return false;
  // "Select more": a tap on a selected markup takes it out of the selection.
  if (selectMoreMode()) return false;
  const doc = getActiveDocument();
  const selected = doc?.selectedAnnotations || [];
  if (!selected.length || !onDrawingSurface(e.target)) return false;
  let coords;
  try { coords = resolvePointerCoords(e); } catch { return false; }
  if (!coords?.canvas) return false;
  const reach = HANDLE_REACH_PX / (doc.scale || 1);
  return selected.some((a) => {
    if (a.page != null && coords.pageNum != null && a.page !== coords.pageNum) return false;
    // A photo callout: its arrow tip too (the tip grip lies outside the box).
    if (a.type === 'photoCallout' && a.leader !== false && a.arrowX != null
      && Math.abs(coords.x - a.arrowX) <= reach && Math.abs(coords.y - a.arrowY) <= reach) return true;
    const b = getAnnotationBounds(a);
    return !!b && coords.x >= b.x - reach && coords.x <= b.x + b.width + reach
      && coords.y >= b.y - reach && coords.y <= b.y + b.height + reach;
  });
}

// ── A point waits for the drawing's snap geometry ──────────────────────────
// The geometry of a sheet is read when the page is idle or on first use. A
// pen or finger has no hover before its first tap, so a tap right after a
// sheet is shown could find none and land unsnapped, silently. Such a
// point waits instead: the whole sheet's geometry when it comes within
// SNAP_WAIT_BUDGET_MS, else the geometry around the point
// (pdf-snap-extractor.js ensureSnapGeometryNear); then the tool gets the
// pointer's events, in order, and snaps as always. The mouse hovers before
// it clicks, which reads the geometry; it is left as it was.

/** What a point at this event lacks: { page, x, y, reach } (page space), or null. */
function missingSnapGeometry(e) {
  const p = prefs();
  if (p.enableObjectSnap === false || !p.snapToPdfContent || !SNAP_WAIT_TOOLS.has(state.currentTool) || !hasDoc()) return null;
  let c;
  try { c = resolvePointerCoords(e); } catch { return null; }
  if (!c?.canvas || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return null;
  const scale = getActiveDocument()?.scale || 1.5; // as the dispatcher snaps
  const r = snapRadiusPx(p.objectSnapRadius, e.pointerType) / scale;
  // performSnap reads points within r and edges within 2r (crossings).
  if (hasSnapGeometryAt(c.pageNum, c.x, c.y, 2 * r)) return null;
  return { page: c.pageNum, x: c.x, y: c.y, reach: 4 * r };
}

async function waitForSnapGeometry(need) {
  // Busy only when it shows: most waits end within a frame or two.
  const busy = setTimeout(() => {
    document.documentElement.classList.add('snap-reading');
    import('../ui/chrome/status-bar.js')
      .then((m) => m.updateStatusMessage(statusText('snapReading', 'Reading the drawing to snap to…'), 2000))
      .catch(() => {});
  }, 120);
  try {
    await ensureSnapGeometryNear(need.page, need.x, need.y, need.reach);
  } catch { /* the point still goes down, as it would have */ } finally {
    clearTimeout(busy);
    document.documentElement.classList.remove('snap-reading');
  }
}

// The held pointers land in the order they went down: one whose geometry
// comes first still waits for those before it, and a pointer that needs no
// geometry waits too while others are held (it would land before them).
// Only the newest can still be down: when another pointer goes down while
// it is, it is dropped, as a stroke in progress would be (a second finger
// makes a pinch, the pen wins over a finger). A pointer that goes to the
// tools without waiting (mouse, pen eraser, Select more, a finger on the
// selection) drops them all: a point placed before it must not land after.
// So do Escape (cancelActiveStroke) and a change of tool: a held pointer
// lands only into the tool it went down with. And only on the sheet it went
// down on: once another drawing is shown (another tab, or this one loaded
// again) or another page, it would mark a sheet the user never tapped. It
// is dropped instead.
//
// A held pointer lands on the spot of the drawing it touched, not on its old
// place on the screen: the view may have been panned, zoomed or turned
// while the geometry was read. Each of its events keeps the page point it
// was made at (the tools' own conversion, view rotation included); at
// landing that point is taken back to the screen through the view as it is
// then, and the event goes to the tool there, where it snaps as always, at
// the zoom of that moment. With the view as it was, the events go out
// exactly as they came in. An event whose page point could not be told when
// it was made lands only while the view is as it was (viewKey); after a
// change of view the whole pointer is dropped. So is a pointer that is
// still down when the view has moved under it.

/**
 * The sheet under a pointer event: the drawing shown (the document and the
 * PDF it holds, as the panels tell a drawing from the next: panel-read.js)
 * and the page at the event's place.
 */
function sheetAt(e) {
  const doc = getActiveDocument();
  let page = null;
  try { page = resolvePointerCoords(e)?.pageNum ?? null; } catch { /* no page there */ }
  return { doc, pdf: doc?.pdfDoc, page };
}

/** Whether the sheet a held pointer went down on is still the one under it. */
function onItsSheet(h) {
  const now = sheetAt(h.down);
  return !!now.pdf && now.doc === h.sheet.doc && now.pdf === h.sheet.pdf && now.page === h.sheet.page;
}

/** The page point of a pointer event, or null when there is none to tell. */
function pagePointOf(e) {
  let c;
  try { c = resolvePointerCoords(e); } catch { return null; }
  if (!c?.canvas || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return null;
  return { x: c.x, y: c.y };
}

/**
 * What the screen-to-page conversion reads of the view, for an event at
 * `target`: zoom, turn, page, either view's offset and the place of the
 * element the event went to. Two equal keys: the same view.
 */
function viewKey(target) {
  const doc = getActiveDocument();
  const vp = typeof window === 'undefined' ? null : window.__pdfViewport;
  const r = typeof target?.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null;
  return [doc?.viewMode, doc?.scale, doc?.viewRotation, doc?.currentPage,
    vp?.active ? [vp.zoom, vp.offsetX, vp.offsetY].join(',') : '',
    r ? [r.left, r.top, r.width, r.height].join(',') : ''].join('|');
}

/** A held pointer's event with the spot it was made at. */
function heldEvent(type, e) {
  const at = pagePointOf(e);
  return { type, e, at, view: at ? null : viewKey(e.target) };
}

/**
 * Where a held event goes to the tool now: `{}` at its own place (the view
 * is as it was), `{ clientX, clientY, screenX, screenY }` where its page
 * point is on the screen now, or null when that cannot be told.
 */
function landingPlace(q) {
  const e = q.e;
  if (!q.at) return q.view === viewKey(e.target) ? {} : null;
  if (e.target?.isConnected === false) return null;
  const now = pagePointOf(e);
  if (!now) return null;
  if (now.x === q.at.x && now.y === q.at.y) return {};
  let to = null;
  try { to = pageToClientNear({ x: e.clientX, y: e.clientY, target: e.target }, q.at.x, q.at.y); } catch { /* dropped */ }
  if (!to || !Number.isFinite(to.x) || !Number.isFinite(to.y)) return null;
  return { clientX: to.x, clientY: to.y, screenX: e.screenX + (to.x - e.clientX), screenY: e.screenY + (to.y - e.clientY) };
}

/** Hold a pointer's down (and what follows) until the geometry is read. */
function holdForGeometry(e, need, { lifted = false } = {}) {
  block(e);
  const down = heldEvent('pointerdown', e);
  const h = { id: e.pointerId, down: e, at: down, queue: lifted ? [{ ...down, type: 'pointerup' }] : [], lifted, ready: !need,
    tool: state.currentTool, sheet: sheetAt(e) };
  held.push(h);
  if (need) {
    void waitForSnapGeometry(need).then(() => { h.ready = true; landHeld(); });
  }
}

/** Replay the held pointers whose turn has come, oldest first. */
function landHeld() {
  while (held.length && held[0].ready) {
    const h = held.shift();
    if (state.currentTool !== h.tool) continue;
    // Every event's place first: a pointer lands whole or not at all.
    const downAt = onItsSheet(h) ? landingPlace(h.at) : null;
    const places = downAt ? h.queue.map(landingPlace) : [];
    // A pointer still down lands only under itself: with the view moved
    // beneath it, what it does next would go to the tool far from its down.
    const apart = !h.lifted && !!downAt && (downAt.clientX !== undefined || places.some((place) => place && place.clientX !== undefined));
    if (!downAt || apart || places.some((place) => !place)) {
      // The rest of a dropped pointer that is still down reaches no tool.
      if (!h.lifted) { swallowed.add(h.id); if (penPoint?.id === h.id) penPoint = null; }
      continue;
    }
    // The first end of a line may have landed while this finger waited.
    // Give the second end the same pinch protection as a warm tap.
    if (!h.lifted && h.down.pointerType === 'touch' && deferFingerPoint(h.tool)) {
      if (activeStroke === h.id) activeStroke = null;
      deferredPoints.set(h.id, h.tool);
      continue;
    }
    // A pen still down: what its down places counts from now, not from
    // when it touched (points held before it may have landed since).
    if (!h.lifted && penPoint?.id === h.id && keys) penPoint.before = keys.pointsInProgress();
    redispatch(h.down, 'pointerdown', { button: 0, buttons: 1, ...downAt });
    for (const [i, q] of h.queue.entries()) {
      redispatch(q.e, q.type, { ...(q.type === 'pointermove' ? { button: -1, buttons: 1 } : { button: 0, buttons: 0 }), ...places[i] });
    }
  }
}

/** The held pointer this pointer's events go to: the newest, while it is down. */
function heldContact(id) {
  const h = held[held.length - 1];
  return h && !h.lifted && h.id === id ? h : null;
}

/** Drop a held pointer (it places nothing); those after it may land now. */
function dropHeld(h) {
  const i = held.indexOf(h);
  if (i < 0) return;
  held.splice(i, 1);
  if (i === 0) landHeld();
}

function dropHeldContact(id) {
  const h = heldContact(id);
  if (h) dropHeld(h);
}

/** Another pointer goes down: a held pointer that is still down is dropped. */
function dropHeldInProgress() {
  const h = held[held.length - 1];
  if (h && !h.lifted) dropHeld(h);
}

function dropAllHeld() {
  held.length = 0;
}

// ── Loupe ───────────────────────────────────────────────────────────────────
// Painted once per frame, after the tool has handled the move of that frame
// (so the snap marker is this frame's): the tool dispatcher queues its frame
// from the canvas listener, and the loupe queues its own after it, from a
// bubbling listener on window (onLoupeMoveBubble) or right after a move the
// tool got from here.
function startLoupe(e, grip = false) {
  loupe = { id: e.pointerId, x: e.clientX, y: e.clientY, target: e.target, grip };
  queueLoupe();
}

function endLoupe() {
  loupe = null;
  if (loupeFrame) { cancelAnimationFrame(loupeFrame); loupeFrame = 0; }
  hideLoupe();
}

function queueLoupe() {
  if (!loupeFrame) loupeFrame = requestAnimationFrame(paintLoupe);
}

/** A grip of a measurement being dragged now. */
function draggingMeasureGrip() {
  if (!state.isResizing) return false;
  const a = getActiveDocument()?.selectedAnnotation;
  return !!a && LOUPE_GRIP_TYPES.has(a.type);
}

/**
 * The client position of a page point near the contact: the page-to-client
 * mapping around the contact (zoom, view rotation, either view), from the
 * same conversion the tools use, three points apart.
 */
function pageToClientNear(c, px, py) {
  const at = (x, y) => resolvePointerCoords({ clientX: x, clientY: y, target: c.target });
  const p0 = at(c.x, c.y);
  const p1 = at(c.x + 16, c.y);
  const p2 = at(c.x, c.y + 16);
  const a = (p1.x - p0.x) / 16, b = (p2.x - p0.x) / 16;
  const cc = (p1.y - p0.y) / 16, d = (p2.y - p0.y) / 16;
  const det = a * d - b * cc;
  if (!(Math.abs(det) > 1e-12)) return null;
  const dx = px - p0.x, dy = py - p0.y;
  return { x: c.x + (d * dx - b * dy) / det, y: c.y + (-cc * dx + a * dy) / det };
}

const loupeTimes = [];
/** The last paint times of the loupe in ms (newest last, up to 240). */
export function loupePaintTimes() { return loupeTimes.slice(); }

function paintLoupe() {
  loupeFrame = 0;
  const c = loupe;
  if (!c) return;
  const t0 = performance.now();
  if (c.grip && !draggingMeasureGrip()) { hideLoupe(); return; }
  let snap = null;
  const r = state.lastSnapResult;
  if (r?.snapped) {
    try {
      const at = pageToClientNear(c, r.x, r.y);
      if (at) snap = { x: at.x, y: at.y, type: r.type, apparent: !!r.apparent };
    } catch { /* no page under the contact */ }
  }
  showLoupe(c.x, c.y, snap, {
    hand: prefs().tabletHand === 'left' ? 'left' : 'right',
    glove: document.documentElement.classList.contains('tablet-glove'),
  });
  loupeTimes.push(performance.now() - t0);
  if (loupeTimes.length > 240) loupeTimes.shift();
}

function onLoupeMoveBubble(e) {
  if (loupe && loupe.id === e.pointerId && !synthetic.has(e)) queueLoupe();
}

// ── Listeners ───────────────────────────────────────────────────────────────
// A pen tap held back for Select more (select-more-pen.js), by pointer id.
let penSelectMore = null;

function onPointerDown(e) {
  if (synthetic.has(e)) return;
  if (e.pointerType) setSnapPointer(e.pointerType);
  const role = pointerRole(e, prefs(), { tool: state.currentTool, tablet: touchDevice });
  if (role === 'pen') notePenSeen(e);
  // A note is being typed (tablet): the drawing under it stays live for a
  // finger's pan and zoom (below); a pen or a mouse press on the drawing
  // ends the note and is used up, so it draws nothing (noteTypingRole).
  const noteTyped = tablet && typingNote() != null && onDrawingSurface(e.target);
  if (noteTyped && noteTypingRole(e) === 'close') {
    if (role === 'pen') palm.pen('down', now());
    swallowed.add(e.pointerId);
    block(e);
    closeTypingNote();
    return;
  }
  if (role === 'mouse') {
    if (onDrawingSurface(e.target)) { dropAllHeld(); activeStroke = e.pointerId; }
    return;
  }
  if (role === 'pen') {
    palm.pen('down', now());
    // The pen wins: a pan or pinch in progress ends, the fingers are ignored.
    if (gestures.count) { gestures.reset(); for (const id of touchOwned) swallowed.add(id); touchOwned.clear(); }
    if (touchDrawing.size) {
      for (const id of touchDrawing.keys()) {
        swallowed.add(id);
        deferredPoints.delete(id);
        dropHeldContact(id);
      }
      endLoupe();
      if (activeStroke != null && touchDrawing.has(activeStroke)) { cancelPointerGesture(); activeStroke = null; }
      touchDrawing.clear();
    }
    penLinkTap.cancel();
    if (!onDrawingSurface(e.target)) return;
    penButton.stroke();
    swallowed.delete(e.pointerId);
    activeStroke = e.pointerId;
    penPoint = { id: e.pointerId, before: keys ? keys.pointsInProgress() : 0 };
    if (penEraseMode(e) && hasDoc()) { dropAllHeld(); startErase(e); return; }
    // Select more: the pen's tap adds or takes out, as a finger's does.
    if (wantsPenSelectMore({ tablet, selectMore: selectMoreMode(), tool: state.currentTool, hasDoc: hasDoc() })) {
      dropAllHeld();
      block(e);
      penSelectMore = penSelectMoreDown(getActiveDocument(), e, redispatch);
      return;
    }
    // A still, short tap with Select or Hand follows a link (pdf/link-tap.js).
    if (tablet && hasDoc()) penLinkTap.down(e.pointerId, e.clientX, e.clientY, eventTime(e), state.currentTool);
    // The pen's hand hides the spot too (on a tablet; a pen tablet beside
    // the screen does not).
    if (tablet && hasDoc()) {
      if (LOUPE_TOOLS.has(state.currentTool)) startLoupe(e);
      else if (state.currentTool === 'select') startLoupe(e, true);
    }
    dropHeldInProgress();
    const need = missingSnapGeometry(e);
    if (need || held.length) holdForGeometry(e, need);
    return;
  }
  // Touch.
  if (!onDrawingSurface(e.target)) return;
  touchSeenAt = now();
  if (palm.blocksTouch(now())) { swallowed.add(e.pointerId); block(e); return; }
  // A note is being typed: the finger navigates whatever the tool. It never
  // draws, and never moves the selected markup (the note's own pin).
  if (noteTyped) {
    if (touchDrawing.size) fingerStrokeToGesture();
    block(e);
    touchOwned.add(e.pointerId);
    gestures.down(e.pointerId, e.clientX, e.clientY, eventTime(e), Math.max(e.width || 0, e.height || 0));
    return;
  }
  // A finger on the selected markup moves or resizes it (onSelectedMarkup).
  if (role === 'touch-navigate' && gestures.count === 0 && touchDrawing.size === 0 && hasDoc() && onSelectedMarkup(e)) {
    touchDrawing.set(e.pointerId, { x: e.clientX, y: e.clientY, onSelection: { x: e.clientX, y: e.clientY, t: now() } });
    dropAllHeld();
    activeStroke = e.pointerId;
    startLoupe(e, true); // shows once a measurement's grip is being dragged
    return; // reaches the select tool like a pen
  }
  if (role === 'touch-draw' && gestures.count === 0 && touchDrawing.size === 0 && hasDoc()) {
    // Where and when it landed: a still, short tap on a link may follow it (followLinkOnDrawTap).
    touchDrawing.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: eventTime(e), far: 0 });
    if (LOUPE_TOOLS.has(state.currentTool)) startLoupe(e);
    if (deferFingerPoint(state.currentTool)) {
      // The point comes on the lift (see POINT_TOOLS).
      deferredPoints.set(e.pointerId, state.currentTool);
      block(e);
      return;
    }
    activeStroke = e.pointerId;
    const need = missingSnapGeometry(e);
    if (need || held.length) holdForGeometry(e, need);
    return; // reaches the tools like a pen
  }
  if (touchDrawing.size) fingerStrokeToGesture();
  // A finger on the page closes an open context menu, as a click there does.
  if (gestures.count === 0) hideMenu();
  block(e);
  touchOwned.add(e.pointerId);
  gestures.down(e.pointerId, e.clientX, e.clientY, eventTime(e), Math.max(e.width || 0, e.height || 0));
}

function onPointerMove(e) {
  if (synthetic.has(e)) return;
  const id = e.pointerId;
  if (e.pointerType === 'pen') penLinkTap.move(id, e.clientX, e.clientY);
  if (loupe && loupe.id === id) { loupe.x = e.clientX; loupe.y = e.clientY; }
  // A pen tap of Select more is a tap: its moves drag nothing.
  if (penSelectMore?.id === id) { block(e); return; }
  const h = heldContact(id);
  if (h) {
    if (e.pointerType === 'pen') palm.pen('move', now());
    h.queue.push(heldEvent('pointermove', e));
    block(e);
    if (loupe?.id === id) queueLoupe();
    return;
  }
  // The pen's presence counts even for a stroke that was dropped.
  if (e.pointerType === 'pen') {
    palm.pen(e.buttons ? 'move' : 'hover', now());
    // A pen that hovers on after lifting keeps its marker; the hover event
    // some devices repeat at the lift point does not count.
    if (penGoneTimer && (!penUpAt || Math.hypot(e.clientX - penUpAt.x, e.clientY - penUpAt.y) > 3)) {
      clearTimeout(penGoneTimer); penGoneTimer = 0;
    }
  }
  if (swallowed.has(id)) { block(e); return; }
  if (e.pointerType === 'pen') {
    if (eraseOverride?.id === id) {
      block(e);
      redispatch(e, 'pointermove', { button: -1, buttons: 1 });
    }
    return;
  }
  if (e.pointerType !== 'touch') return;
  if (touchOwned.has(id)) {
    block(e);
    gestures.move(id, e.clientX, e.clientY);
    return;
  }
  const d = touchDrawing.get(id);
  if (d) {
    d.x = e.clientX; d.y = e.clientY;
    if (d.t0 != null) d.far = Math.max(d.far, Math.hypot(e.clientX - d.x0, e.clientY - d.y0));
  }
  if (deferredPoints.has(id)) {
    // The point comes on the lift; meanwhile the tool sees the finger as a
    // hovering pen (its snap marker and preview follow it), and so does
    // the loupe.
    block(e);
    if (deferredPoints.get(id) === state.currentTool) redispatch(e, 'pointermove', { button: -1, buttons: 0 });
    if (loupe?.id === id) queueLoupe();
  }
}

function onPointerUp(e) {
  if (synthetic.has(e)) return;
  const id = e.pointerId;
  const penLink = e.pointerType === 'pen' && !swallowed.has(id) ? penLinkTap.up(id, e.clientX, e.clientY, eventTime(e)) : null;
  if (e.pointerType === 'pen' && !penLink) penLinkTap.cancel();
  if (penLink) {
    // After the tool has had the tap (the pointerup goes on to it first).
    const target = e.target;
    setTimeout(() => followPenLink(penLink.x, penLink.y, target), 0);
  }
  if (loupe?.id === id) endLoupe();
  const h = heldContact(id);
  if (h) { h.queue.push(heldEvent('pointerup', e)); h.lifted = true; block(e); }
  if (e.pointerType === 'pen') { palm.pen('up', now()); clearInkPrediction(); penUpAt = { x: e.clientX, y: e.clientY }; penGoneSoon(); }
  if (swallowed.has(id)) { swallowed.delete(id); block(e); if (activeStroke === id) activeStroke = null; return; }
  if (e.pointerType === 'pen') {
    if (penSelectMore?.id === id) {
      block(e);
      const pending = penSelectMore;
      penSelectMore = null;
      if (activeStroke === id) activeStroke = null;
      penSelectMoreUp(pending, getActiveDocument(), e, { redispatch, deselectAt });
      return;
    }
    if (eraseOverride?.id === id) {
      block(e);
      redispatch(e, 'pointerup', { button: 0, buttons: 0 });
      endErase(true);
    }
  } else if (e.pointerType === 'touch') {
    if (touchOwned.has(id)) {
      block(e);
      touchOwned.delete(id);
      gestures.up(id, e.clientX, e.clientY, eventTime(e));
    }
    // A tap (no drag) on the selected markup: open it for editing, as a
    // second tap does (tapAt), after the select tool has had the tap.
    const sel = touchDrawing.get(id)?.onSelection;
    if (sel && Math.hypot(e.clientX - sel.x, e.clientY - sel.y) < 10 && now() - sel.t < 500) {
      const [x, y] = [e.clientX, e.clientY];
      setTimeout(() => editSelectedAt(x, y), 0);
    }
    if (followLinkOnDrawTap(e, touchDrawing.get(id))) activeStroke = null;
    touchDrawing.delete(id);
    if (deferredPoints.has(id)) {
      // The finger lifted alone: now its point, where it lifted (once the
      // drawing's snap geometry there is read, and after the points held
      // before it).
      const tool = deferredPoints.get(id);
      deferredPoints.delete(id);
      block(e);
      if (tool !== state.currentTool) return;
      const need = missingSnapGeometry(e);
      if (need || held.length) holdForGeometry(e, need, { lifted: true });
      else {
        redispatch(e, 'pointerdown', { button: 0, buttons: 1 });
        redispatch(e, 'pointerup', { button: 0, buttons: 0 });
      }
    }
  }
  if (penPoint?.id === id) penPoint = null;
  if (activeStroke === id) activeStroke = null;
}

function onPointerCancel(e) {
  if (synthetic.has(e)) return;
  const id = e.pointerId;
  if (loupe?.id === id) endLoupe();
  const h = heldContact(id);
  if (h) {
    // Its down never reached the tool, so it placed no point to take back.
    if (penPoint?.id === id) penPoint = null;
    dropHeld(h);
    block(e);
  }
  if (e.pointerType === 'pen') { palm.pen('cancel', now()); clearInkPrediction(); penLinkTap.cancel(); }
  if (penSelectMore?.id === id) {
    penSelectMore = null;
    if (activeStroke === id) activeStroke = null;
    block(e);
    redispatch(e, 'pointercancel', { shiftKey: true });
    return;
  }
  if (swallowed.has(id)) { swallowed.delete(id); return; }
  if (touchOwned.has(id)) {
    touchOwned.delete(id);
    gestures.cancel(id);
    block(e);
    return;
  }
  touchDrawing.delete(id);
  deferredPoints.delete(id);
  // A pen the system cancelled after its down placed a point: take it back.
  if (penPoint?.id === id) {
    if (keys && keys.pointsInProgress() > penPoint.before) keys.undoLastPoint();
    penPoint = null;
  }
  if (activeStroke === id) {
    activeStroke = null;
    if (eraseOverride?.id === id) endErase();
    else cancelPointerGesture();
  }
}

// A pen leaving hover range (relatedTarget null) ends its presence.
function onPointerOut(e) {
  if (e.pointerType === 'pen' && !e.relatedTarget && !palm.penDown()) {
    palm.pen('leave', now());
    clearPenPreview();
  }
}

// The browser's own long-press menu for a finger, and a pen's while it draws,
// never reach the app: the long press above opens the app's menu itself.
function onContextMenu(e) {
  if (synthetic.has(e)) return;
  if (!onDrawingSurface(e.target)) return;
  const fromTouch = touchOwned.size > 0 || touchDrawing.size > 0 || now() - touchSeenAt < 1500;
  const fromPen = palm.penDown() || eraseOverride != null || now() - eraseEndedAt < 800;
  if (fromTouch || fromPen) block(e);
}

// Touch on the surface never scrolls, selects text or long-presses natively.
function onTouchStart(e) {
  if (onDrawingSurface(e.target) && e.cancelable) e.preventDefault();
}

// The pen's predicted tail, after the dispatcher queued this frame's move.
function onPenMoveBubble(e) {
  if (e.pointerType !== 'pen' || synthetic.has(e) || !e.buttons) return;
  if (!(state.isDrawing && state.currentTool === 'draw' && activeStroke === e.pointerId)) { clearInkPrediction(); return; }
  const surface = state.activeContinuousCanvas || document.getElementById('annotation-canvas');
  const style = state._inkStyle;
  requestAnimationFrame(() => {
    if (state.isDrawing && activeStroke === e.pointerId) showInkPrediction(e, surface, style || state._inkStyle);
  });
}

/**
 * Escape during a stroke: drop it (no markup) and ignore the rest of that
 * pointer. Returns false when no pointer is drawing on the surface.
 */
export function cancelActiveStroke() {
  dropAllHeld(); // taps already lifted but still waiting for the geometry too
  if (activeStroke == null) return false;
  const id = activeStroke;
  activeStroke = null;
  swallowed.add(id);
  touchDrawing.delete(id);
  if (loupe?.id === id) endLoupe();
  clearInkPrediction();
  if (eraseOverride?.id === id) endErase();
  else cancelPointerGesture();
  return true;
}

/** Whether a pointer is drawing on the surface right now. */
export function strokeInProgress() {
  return activeStroke != null;
}

export function installPenTouchInput() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const capture = { capture: true };
  window.addEventListener('pointerdown', onPointerDown, capture);
  window.addEventListener('pointermove', onPointerMove, capture);
  window.addEventListener('pointerup', onPointerUp, capture);
  window.addEventListener('pointercancel', onPointerCancel, capture);
  window.addEventListener('pointerout', onPointerOut, capture);
  window.addEventListener('contextmenu', onContextMenu, capture);
  window.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
  window.addEventListener('click', onLinkClick, capture);
  window.addEventListener('pointermove', onPenMoveBubble);
  window.addEventListener('pointermove', onLoupeMoveBubble);
  window.addEventListener('ocudraw:pen-button', (e) => penButton.button(!!e.detail?.down, e.detail));
}

// Page navigation can arrive with the button still down. Consume the
// ensuing release, even for a tool that never sets isDrawing (e.g. lasso).
onLeavingSheet(() => {
  state.activeContinuousCanvas = null;
  state.activeContinuousPage = null;
  // A Hand or middle-button pan can scroll through several sheets. Its
  // release must still reach the pan handler.
  if (state.isPanning || state.isMiddleButtonPanning) return;
  for (const id of deferredPoints.keys()) {
    swallowed.add(id);
    touchDrawing.delete(id);
  }
  deferredPoints.clear();
  if (loupe) endLoupe();
  penSelectMore = null;
  penPoint = null;
  penLinkTap.cancel();
  if (!cancelActiveStroke() && (state.isDragging || state.isResizing || state.isRubberBanding || state.isDrawing)) {
    cancelPointerGesture();
  }
});
