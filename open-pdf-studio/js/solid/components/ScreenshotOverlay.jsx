import { Show, createEffect, onCleanup } from 'solid-js';
import { active, selectionRect, setSelectionRect, onComplete, onCancel, endScreenshot } from '../stores/screenshotStore.js';
import { getActiveDocument } from '../../core/state.js';

// The single-page view pans and zooms the sheet inside a fixed container
// (window.__pdfViewport: offset and zoom), not by scrolling it: the view
// tools/screenshot.js maps a selection through. Null in the continuous view,
// where the overlay is on the page and scrolls with it.
function pannedView() {
  const vp = window.__pdfViewport;
  const doc = getActiveDocument();
  return doc && doc.viewMode !== 'continuous' && vp?.active && doc.filePath && vp.zoom > 0 ? vp : null;
}

export default function ScreenshotOverlay() {
  let overlayRef;
  let isDragging = false;
  let dragPointer = null;
  let startX = 0, startY = 0;
  // The pointer's last place on screen: a scroll during the drag moves the
  // page under a pointer that stays put, so the far corner is set again from it.
  let lastClientX = 0, lastClientY = 0;
  // The start corner on the sheet (page points, panned view): the sheet may
  // pan or zoom under it during the drag (the wheel), and the box stays on it.
  let anchor = null;
  let frame = 0, viewKey = '', startPage = null;

  // Pointer events, so a pen or finger selects a region as a mouse does. A
  // pen or touch pointer is held by the overlay for the whole drag.
  const handlePointerDown = (e) => {
    if (e.button !== 0) return;
    isDragging = true;
    dragPointer = e.pointerId;
    if (e.pointerType !== 'mouse') {
      try { overlayRef.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    }
    const rect = overlayRef.getBoundingClientRect();
    startX = e.clientX - rect.left;
    startY = e.clientY - rect.top;
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    const vp = pannedView();
    anchor = vp ? { x: (startX - vp.offsetX) / vp.zoom, y: (startY - vp.offsetY) / vp.zoom } : null;
    viewKey = vp ? `${vp.offsetX},${vp.offsetY},${vp.zoom}` : '';
    startPage = vp ? vp.pageNum ?? null : null;
    setSelectionRect({ left: startX, top: startY, width: 0, height: 0 });
    if (anchor) frame = requestAnimationFrame(followView);
  };

  // While dragging in the panned view: when the sheet moved or zoomed, the
  // start corner goes with it and the far corner stays at the pointer.
  const followView = () => {
    frame = 0;
    if (!isDragging || !anchor || !overlayRef) return;
    const vp = pannedView();
    // The view turned to another sheet: a box across two sheets means nothing; drag again.
    if (!vp || (startPage != null && vp.pageNum != null && vp.pageNum !== startPage)) {
      isDragging = false;
      setSelectionRect(null);
      return;
    }
    const key = `${vp.offsetX},${vp.offsetY},${vp.zoom}`;
    if (key !== viewKey) { viewKey = key; stretchTo(lastClientX, lastClientY); }
    frame = requestAnimationFrame(followView);
  };
  onCleanup(() => { if (frame) cancelAnimationFrame(frame); });

  // The start corner stays on the sheet (panned view: from its page point;
  // continuous view: the overlay moves with the page); the far corner is
  // wherever the pointer is on screen now.
  const stretchTo = (clientX, clientY) => {
    const rect = overlayRef.getBoundingClientRect();
    const curX = clientX - rect.left;
    const curY = clientY - rect.top;
    const vp = anchor ? pannedView() : null;
    const sx = vp ? anchor.x * vp.zoom + vp.offsetX : startX;
    const sy = vp ? anchor.y * vp.zoom + vp.offsetY : startY;
    setSelectionRect({
      left: Math.min(sx, curX),
      top: Math.min(sy, curY),
      width: Math.abs(curX - sx),
      height: Math.abs(curY - sy)
    });
  };

  const handlePointerMove = (e) => {
    if (!isDragging || e.pointerId !== dragPointer) return;
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    stretchTo(e.clientX, e.clientY);
  };

  // Scrolling (the wheel) during a drag: the far corner follows the pointer,
  // not the page, so the box grows with the scroll instead of sliding away.
  const handleScroll = () => {
    if (isDragging && overlayRef) stretchTo(lastClientX, lastClientY);
  };
  window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
  onCleanup(() => window.removeEventListener('scroll', handleScroll, { capture: true }));

  const handlePointerUp = (e) => {
    if (!isDragging || e.pointerId !== dragPointer) return;
    isDragging = false;
    const sel = selectionRect();
    if (sel && sel.width > 5 && sel.height > 5) {
      const completeFn = onComplete();
      if (completeFn) completeFn(sel);
    }
    endScreenshot();
  };

  // The browser took the pointer (a system gesture): drop this selection and
  // let the user drag again.
  const handlePointerCancel = (e) => {
    if (!isDragging || e.pointerId !== dragPointer) return;
    isDragging = false;
    setSelectionRect(null);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      const cancelFn = onCancel();
      if (cancelFn) cancelFn();
      endScreenshot();
    }
  };

  // Focus the overlay when it becomes active so it receives keyboard events
  createEffect(() => {
    if (active() && overlayRef) {
      overlayRef.focus();
    }
  });

  return (
    <Show when={active()}>
      <div
        ref={overlayRef}
        style={{
          position: 'absolute',
          top: '0',
          left: '0',
          width: '100%',
          height: '100%',
          'z-index': '500',
          'pointer-events': 'auto',
          cursor: 'crosshair',
          'user-select': 'none',
          'touch-action': 'none'
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onKeyDown={handleKeyDown}
        tabIndex="-1"
      >
        <Show when={!selectionRect()}>
          <div style={{
            position: 'absolute',
            top: '8px',
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(0, 0, 0, 0.75)',
            color: 'white',
            padding: '6px 14px',
            'font-size': 'calc(12px * var(--ui-text-scale, 1))',
            'z-index': '501',
            'pointer-events': 'none',
            'white-space': 'nowrap'
          }}>
            Click and drag to select region. Press Esc to cancel.
          </div>
        </Show>
        <Show when={selectionRect()}>
          {(rect) => (
            <div style={{
              position: 'absolute',
              left: rect().left + 'px',
              top: rect().top + 'px',
              width: rect().width + 'px',
              height: rect().height + 'px',
              border: '2px dashed #0078d7',
              background: 'rgba(0, 120, 215, 0.1)',
              'pointer-events': 'none'
            }} />
          )}
        </Show>
      </div>
    </Show>
  );
}
