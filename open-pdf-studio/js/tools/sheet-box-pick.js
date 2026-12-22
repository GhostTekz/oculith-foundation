// Mark a box on the sheet with a finger, a pen or the mouse, for "name the
// sheets from the title block" (sets/sheet-naming-flow.js). While it is on,
// one pointer drags a box and two fingers still zoom and move the sheet
// (box-pick-gesture.js), whatever tool is active; every finished box is
// handed over in the annotation model space (page points, top left of the
// shown sheet, as region-pick.js gives it), and a new drag replaces it.
//
// The layer lies over the page area but outside #pdf-container, so the
// editor's own pen and touch handling (input/pen-touch-input.js) leaves its
// pointers alone.

import { createBoxPick } from './box-pick-gesture.js';
import { getActiveDocument } from '../core/state.js';

const LAYER_ID = 'sheet-box-pick';
let stopCurrent = null;

/**
 * Start marking boxes. `onBox({ page, rect, pageWidth, pageHeight })` runs
 * for every finished box (rect in model space). Returns the way to stop.
 */
export function startBoxPicking(onBox) {
  stopCurrent?.();
  const host = document.getElementById('pdf-container');
  if (!host) return () => {};
  const layer = document.createElement('div');
  layer.id = LAYER_ID;
  layer.className = 'sheet-box-pick';
  const box = document.createElement('div');
  box.className = 'sheet-box-pick-box';
  box.hidden = true;
  layer.appendChild(box);
  document.body.appendChild(layer);

  const place = () => {
    const r = host.getBoundingClientRect();
    Object.assign(layer.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  place();
  const resize = new ResizeObserver(place);
  resize.observe(host);
  window.addEventListener('resize', place);

  const draw = (rect) => {
    if (!rect) { box.hidden = true; return; }
    const r = layer.getBoundingClientRect();
    box.hidden = false;
    Object.assign(box.style, { left: `${rect.left - r.left}px`, top: `${rect.top - r.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  };

  let nav = null;
  import('../input/touch-navigation.js').then((m) => { nav = m; }).catch(() => {});
  const navigate = (a) => {
    if (!nav) return;
    switch (a.type) {
      case 'pan-start': nav.panStart(a.x, a.y); break;
      case 'pan': nav.panMove(a.dx, a.dy, a.x, a.y); break;
      case 'pan-end': nav.panEnd(); break;
      case 'pinch-start': nav.pinchStart(a.cx, a.cy); break;
      case 'pinch': nav.pinchMove(a.scale, a.cx, a.cy, a.dx, a.dy); break;
      case 'pinch-end': void nav.pinchEnd(); break;
      default: break;
    }
  };

  const finish = async (rect) => {
    const doc = getActiveDocument();
    if (!doc?.pdfDoc) return;
    try {
      const { getCurrentCanvases, selectionToAppRect } = await import('./screenshot.js');
      const canvases = getCurrentCanvases();
      if (!canvases?.container) return;
      const c = canvases.container.getBoundingClientRect();
      const r = selectionToAppRect({ left: rect.left - c.left, top: rect.top - c.top, width: rect.width, height: rect.height }, canvases.container);
      if (!r || !(r.w > 0) || !(r.h > 0)) return;
      onBox({ page: doc.currentPage || 1, rect: { x: r.x, y: r.y, width: r.w, height: r.h }, pageWidth: r.pageW, pageHeight: r.pageH });
    } catch (e) {
      console.warn('[sheet box]', e?.message ?? e);
    }
  };

  const pick = createBoxPick({
    onDraw: draw,
    onBox: (rect) => { draw(rect); void finish(rect); },
    onNavigate: (a) => { box.hidden = true; navigate(a); },
  });
  const time = (e) => (e.timeStamp > 0 ? e.timeStamp : performance.now());
  const down = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try { layer.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    pick.down(e.pointerId, e.pointerType || 'mouse', e.clientX, e.clientY, time(e));
  };
  const move = (e) => pick.move(e.pointerId, e.clientX, e.clientY);
  const up = (e) => pick.up(e.pointerId, e.clientX, e.clientY, time(e));
  const cancel = (e) => pick.cancel(e.pointerId);
  // The mouse wheel zooms as on the page below.
  const wheel = (e) => {
    const target = document.getElementById('pdf-container');
    if (!target) return;
    e.preventDefault();
    box.hidden = true;
    target.dispatchEvent(new WheelEvent('wheel', e));
  };
  // Pointer events already handle both drawing and pinching. Suppress the
  // native touch gesture here too: the WebView can otherwise consume the
  // next tap on Use this to stop a fling after the box drag.
  layer.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  layer.addEventListener('pointerdown', down);
  layer.addEventListener('pointermove', move);
  layer.addEventListener('pointerup', up);
  layer.addEventListener('pointercancel', cancel);
  layer.addEventListener('wheel', wheel, { passive: false });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  const stop = () => {
    if (stopCurrent !== stop) return;
    stopCurrent = null;
    pick.reset();
    resize.disconnect();
    window.removeEventListener('resize', place);
    layer.remove();
  };
  stopCurrent = stop;
  return stop;
}

/** Hide the drawn box (the sheet moved under it). */
export function clearDrawnBox() {
  const box = document.querySelector(`#${LAYER_ID} .sheet-box-pick-box`);
  if (box) box.hidden = true;
}
