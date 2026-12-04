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
// - palms: touch is ignored while a pen is down or near, and shortly after;
// - pointercancel ends the stroke in progress without leaving a markup.

import { state, getActiveDocument, getAnnotationBounds } from '../core/state.js';
import { resolvePointerCoords } from '../tools/tool-context.js';
import {
  pointerRole, penEraseMode, createPalmGuard, createTouchGestures, fingerDraws, MULTI_TAP_AFTER_PEN_MS,
} from './pointer-policy.js';
import { cancelPointerGesture } from '../tools/tool-dispatcher.js';
import { hideMenu } from '../bridge.js';
import { showInkPrediction, clearInkPrediction } from './ink-prediction.js';
import * as nav from './touch-navigation.js';
import { isTabletLayout } from '../core/tablet-layout.js';
import { createPenButton } from './pen-button.js';
import { setSnapPointer } from '../tools/snap-engine.js';
import { showLoupe, hideLoupe } from './touch-loupe.js';

// Tools whose points a finger places with a loupe (touch-loupe.js).
const LOUPE_TOOLS = new Set(['measureDistance', 'measureArea', 'measurePerimeter', 'measurePolylength',
  'measureAngle', 'count', 'calibrationPick', 'polyline', 'cloudPolyline', 'raceway']);
let loupeFor = null; // the touch pointer id the loupe follows

const synthetic = new WeakSet();
const longPressMenus = new WeakSet(); // contextmenu events of a long press
// Tools that place a point per tap. A finger places its point when it lifts,
// not when it lands: a second finger (a pinch, a two-finger tap) that turns
// the touch into a gesture then leaves no stray point behind.
const POINT_TOOLS = new Set(['measureArea', 'measurePerimeter', 'measurePolylength', 'measureAngle',
  'polyline', 'cloudPolyline', 'count', 'calibrationPick', 'spline', 'splineArrow', 'raceway']);
const deferredPoints = new Map(); // touch pointer id -> the pointerdown it held back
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

const now = () => performance.now();
// When the event happened (not when a busy main thread got to it): tap and
// long-press timing is measured on these.
const eventTime = (e) => (e.timeStamp > 0 ? e.timeStamp : now());
const prefs = () => state.preferences || {};
const tablet = isTabletLayout();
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
  const wasDrawing = fingerDraws(p, { tablet });
  p.penSeen = true;
  import('../core/preferences.js').then((m) => m.savePreferences()).catch(() => {});
  if (wasDrawing && !fingerDraws(p, { tablet })) {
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
  // Select and Hand: a tap selects (or opens) the markup under the finger.
  // A tap on the markup that is already the selection opens it for editing,
  // as a double-click does on the desktop (its text, a note's popup, ...).
  // Placing a photo (annotations/photo-pin.js): a finger tap places it even
  // when fingers pan, since the tap is all the tool needs.
  if (state.currentTool === 'photoPin' && hasDoc()) {
    const base = { pointerId: id, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
      screenX: x, screenY: y, pressure: 0.5, button: 0, target };
    redispatch(base, 'pointerdown', { buttons: 1 });
    redispatch(base, 'pointerup', { buttons: 0, pressure: 0 });
    return;
  }
  if (['select', 'hand'].includes(state.currentTool) && hasDoc()) {
    const doc = getActiveDocument();
    const before = doc?.selectedAnnotations?.length === 1 ? doc.selectedAnnotation : null;
    const base = { pointerId: id, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
      screenX: x, screenY: y, pressure: 0.5, button: 0, target };
    redispatch(base, 'pointerdown', { buttons: 1 });
    redispatch(base, 'pointerup', { buttons: 0, pressure: 0 });
    const after = doc?.selectedAnnotations?.length === 1 ? doc.selectedAnnotation : null;
    if (before && after === before && !state.isDragging && !state.isResizing) {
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

function editSelectedAt(x, y) {
  if (state.isDragging || state.isResizing) return;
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
  if (loupeFor != null) { loupeFor = null; hideLoupe(); }
  for (const [id, p] of touchDrawing) {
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
  const doc = getActiveDocument();
  const selected = doc?.selectedAnnotations || [];
  if (!selected.length || !onDrawingSurface(e.target)) return false;
  let coords;
  try { coords = resolvePointerCoords(e); } catch { return false; }
  if (!coords?.canvas) return false;
  const reach = HANDLE_REACH_PX / (doc.scale || 1);
  return selected.some((a) => {
    if (a.page != null && coords.pageNum != null && a.page !== coords.pageNum) return false;
    const b = getAnnotationBounds(a);
    return !!b && coords.x >= b.x - reach && coords.x <= b.x + b.width + reach
      && coords.y >= b.y - reach && coords.y <= b.y + b.height + reach;
  });
}

// ── Listeners ───────────────────────────────────────────────────────────────
function onPointerDown(e) {
  if (synthetic.has(e)) return;
  if (e.pointerType) setSnapPointer(e.pointerType);
  const role = pointerRole(e, prefs(), { tool: state.currentTool, tablet });
  if (role === 'pen') notePenSeen(e);
  if (role === 'mouse') {
    if (onDrawingSurface(e.target)) activeStroke = e.pointerId;
    return;
  }
  if (role === 'pen') {
    palm.pen('down', now());
    // The pen wins: a pan or pinch in progress ends, the fingers are ignored.
    if (gestures.count) { gestures.reset(); for (const id of touchOwned) swallowed.add(id); touchOwned.clear(); }
    if (touchDrawing.size) {
      for (const id of touchDrawing.keys()) swallowed.add(id);
      if (activeStroke != null && touchDrawing.has(activeStroke)) { cancelPointerGesture(); activeStroke = null; }
      touchDrawing.clear();
    }
    if (!onDrawingSurface(e.target)) return;
    penButton.stroke();
    swallowed.delete(e.pointerId);
    activeStroke = e.pointerId;
    penPoint = { id: e.pointerId, before: keys ? keys.pointsInProgress() : 0 };
    if (penEraseMode(e) && hasDoc()) startErase(e);
    return;
  }
  // Touch.
  if (!onDrawingSurface(e.target)) return;
  touchSeenAt = now();
  if (palm.blocksTouch(now())) { swallowed.add(e.pointerId); block(e); return; }
  // A finger on the selected markup moves or resizes it (onSelectedMarkup).
  if (role === 'touch-navigate' && gestures.count === 0 && touchDrawing.size === 0 && hasDoc() && onSelectedMarkup(e)) {
    touchDrawing.set(e.pointerId, { x: e.clientX, y: e.clientY, onSelection: { x: e.clientX, y: e.clientY, t: now() } });
    activeStroke = e.pointerId;
    return; // reaches the select tool like a pen
  }
  if (role === 'touch-draw' && gestures.count === 0 && touchDrawing.size === 0 && hasDoc()) {
    touchDrawing.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (LOUPE_TOOLS.has(state.currentTool)) { loupeFor = e.pointerId; showLoupe(e.clientX, e.clientY); }
    if (POINT_TOOLS.has(state.currentTool)) {
      // The point comes on the lift (see POINT_TOOLS).
      deferredPoints.set(e.pointerId, e);
      block(e);
      return;
    }
    activeStroke = e.pointerId;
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
  if (d) { d.x = e.clientX; d.y = e.clientY; }
  if (loupeFor === id) showLoupe(e.clientX, e.clientY);
  if (deferredPoints.has(id)) block(e);
}

function onPointerUp(e) {
  if (synthetic.has(e)) return;
  const id = e.pointerId;
  if (loupeFor === id) { loupeFor = null; hideLoupe(); }
  if (e.pointerType === 'pen') { palm.pen('up', now()); clearInkPrediction(); penUpAt = { x: e.clientX, y: e.clientY }; penGoneSoon(); }
  if (swallowed.has(id)) { swallowed.delete(id); block(e); if (activeStroke === id) activeStroke = null; return; }
  if (e.pointerType === 'pen') {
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
    touchDrawing.delete(id);
    if (deferredPoints.has(id)) {
      // The finger lifted alone: now its point, where it lifted.
      deferredPoints.delete(id);
      block(e);
      redispatch(e, 'pointerdown', { button: 0, buttons: 1 });
      redispatch(e, 'pointerup', { button: 0, buttons: 0 });
    }
  }
  if (penPoint?.id === id) penPoint = null;
  if (activeStroke === id) activeStroke = null;
}

function onPointerCancel(e) {
  if (synthetic.has(e)) return;
  const id = e.pointerId;
  if (loupeFor === id) { loupeFor = null; hideLoupe(); }
  if (e.pointerType === 'pen') { palm.pen('cancel', now()); clearInkPrediction(); }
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
  if (activeStroke == null) return false;
  const id = activeStroke;
  activeStroke = null;
  swallowed.add(id);
  touchDrawing.delete(id);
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
  window.addEventListener('pointermove', onPenMoveBubble);
  window.addEventListener('ocudraw:pen-button', (e) => penButton.button(!!e.detail?.down));
}
