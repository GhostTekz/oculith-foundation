import { createSignal, createMemo, Show, For, onMount, onCleanup } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { capturePhotos, photoDateText, formatBytes, photoSources } from '../../../annotations/capture.js';
import {
  captureRev, findAnnotation, canEditCapture, removePhoto, savePhotoAs, setPhotoCaption, attachPhotosTo,
} from '../../../annotations/capture-actions.js';
import { getAnnotationDisplayName } from '../../../utils/helpers.js';
import { isMobile } from '../../../core/platform.js';
import { hasCapability } from '../../../core/capabilities.js';
import { swipeStep } from '../../../ui/swipe.js';
import { FITTED, pinchStep, panStep, doubleTap } from '../../../ui/pinch-zoom.js';

/**
 * The photos of a markup or photo pin. On a desktop a movable dialog; on a
 * tablet full screen. Previous and next buttons as well as a swipe, a close
 * button (Back and Esc close too), "3 of 7", the date and the caption (a tap
 * edits it), two fingers pinch zoom and one finger pans a zoomed photo
 * (a double tap zooms in and out), add a photo, and delete: at once, with Undo
 * on a snackbar, no question.
 *
 * Adding a photo on a device with a camera: two buttons side by side, Take
 * photo (the camera, first: the photo in the field is of what is in front of
 * the user now) and From files (a picture that exists already). Each is one
 * tap; no menu or question stands before the camera (capture.js photoSources).
 *
 * props.data: { annotationId, index? }
 */

const fullScreen = () => {
  try {
    return isMobile() || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
  } catch { return false; }
};

export default function CaptureViewerDialog(props) {
  const { t } = useTranslation('common');
  const data = props.data || {};
  const [index, setIndex] = createSignal(Math.max(0, Number(data.index) || 0));
  const [zoom, setZoom] = createSignal(FITTED);
  const zoomed = () => zoom().scale > 1;
  const setZoomed = (on) => { if (!on) setZoom(FITTED); };
  const [editing, setEditing] = createSignal(false);

  const ann = createMemo(() => { captureRev(); return findAnnotation(data.annotationId); });
  const photos = createMemo(() => { captureRev(); return ann() ? capturePhotos(ann()) : []; });
  const at = () => Math.min(index(), Math.max(0, photos().length - 1));
  const current = createMemo(() => photos()[at()] || null);
  const editable = () => !!ann() && canEditCapture(ann());
  const close = () => closeDialog('capture-viewer');
  const go = (delta) => {
    const n = photos().length;
    if (n > 1) { setIndex((at() + delta + n) % n); setZoomed(false); setEditing(false); }
  };

  const onKey = (e) => {
    if (e.target?.closest?.('input, textarea, select')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1); }
    else if (e.key === 'Escape' && fullScreen()) { e.preventDefault(); e.stopPropagation(); close(); }
  };
  onMount(() => window.addEventListener('keydown', onKey, true));
  onCleanup(() => window.removeEventListener('keydown', onKey, true));

  // Delete: at once, with Undo on the snackbar.
  const remove = () => {
    const photo = current();
    const a = ann();
    if (!photo || !a || !editable()) return;
    removePhoto(a, photo.id);
    import('../../../ui/chrome/snackbar.js').then((m) => m.showSnackbar({
      text: t('capture.photoDeleted'),
      actions: [{ id: 'undo', label: t('capture.undo'), run: () => import('../../../core/undo-manager.js').then((u) => u.undo()) }],
    })).catch(() => {});
    if (!capturePhotos(a).length) close();
  };
  const sources = photoSources(hasCapability('camera'));
  const addFrom = {
    camera: () => { const a = ann(); if (a) import('../../../mobile/camera-actions.js').then((m) => m.takePhotoOnto(a)); },
    files: () => { const a = ann(); if (a) attachPhotosTo(a); },
  };
  // The one Add photo button of the desktop dialog: the first way there is.
  const addPhoto = () => addFrom[sources[0]]();
  const saveCaption = (value) => {
    setEditing(false);
    const photo = current();
    if (photo && ann()) setPhotoCaption(ann(), photo.id, value);
  };

  const title = () => {
    const a = ann();
    const label = a ? (a.subject || getAnnotationDisplayName(a)) : '';
    return label ? `${t('capture.viewerTitle')}: ${label}` : t('capture.viewerTitle');
  };

  // On the photo: a swipe goes to the next one; two fingers pinch zoom;
  // one finger pans a zoomed photo; a double tap zooms in and out.
  let imgEl;
  const pts = new Map(); // pointerId -> { x, y } (client)
  let gesture = null; // { kind, start, a0, b0, ids, x0, y0 }
  let down = null;
  let lastTap = 0;
  const box = () => { const r = imgEl?.getBoundingClientRect(); const z = zoom().scale || 1; return r ? { width: r.width / z, height: r.height / z } : null; };
  const centre = () => { const r = imgEl?.parentElement?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 }; };
  const rel = (p) => { const c = centre(); return { x: p.x - c.x, y: p.y - c.y }; };
  const onPointerDown = (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
    if (pts.size === 2) {
      const [ia, ib] = [...pts.keys()];
      gesture = { kind: 'pinch', start: zoom(), ids: [ia, ib], a0: rel(pts.get(ia)), b0: rel(pts.get(ib)) };
      down = null;
    } else if (pts.size === 1) {
      down = { x: e.clientX, y: e.clientY, t: Date.now() };
      gesture = zoomed() ? { kind: 'pan', start: zoom(), x0: e.clientX, y0: e.clientY } : null;
    }
  };
  const onPointerMove = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture?.kind === 'pinch' && pts.size >= 2) {
      const [ia, ib] = gesture.ids;
      if (!pts.has(ia) || !pts.has(ib)) return;
      setZoom(pinchStep(gesture.start, gesture.a0, gesture.b0, rel(pts.get(ia)), rel(pts.get(ib)), box()));
    } else if (gesture?.kind === 'pan') {
      setZoom(panStep(gesture.start, e.clientX - gesture.x0, e.clientY - gesture.y0, box()));
    }
  };
  const onPointerUp = (e) => {
    pts.delete(e.pointerId);
    if (gesture?.kind === 'pinch') { if (pts.size === 0) gesture = null; return; }
    if (!down) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down = null;
    gesture = null;
    if (!zoomed()) {
      const step = swipeStep(dx, dy);
      if (step) { go(step); return; }
    }
    if (Math.hypot(dx, dy) < 10) {
      const now = Date.now();
      if (now - lastTap < 350) { setZoom(doubleTap(zoom(), rel({ x: e.clientX, y: e.clientY }), box())); lastTap = 0; } else lastTap = now;
    }
  };
  const onPointerCancel = (e) => { pts.delete(e.pointerId); if (!pts.size) { gesture = null; down = null; } };

  const Caption = () => (
    <Show when={editing()} fallback={
      <button type="button" id="capture-caption" class="capture-caption" disabled={!editable()} onClick={() => setEditing(true)}
        style={{ font: 'inherit', 'font-size': 'calc(16px * var(--ui-text-scale, 1))', 'text-align': 'left', background: 'transparent', border: '0',
          color: 'inherit', padding: '8px 0', 'min-height': '48px', cursor: editable() ? 'text' : 'default', width: '100%' }}>
        {current()?.caption || (editable() ? t('capture.addCaption') : '')}
      </button>
    }>
      <input id="capture-caption-input" type="text" maxLength={500} value={current()?.caption || ''}
        ref={(el) => setTimeout(() => el?.focus(), 0)}
        onKeyDown={(e) => { if (e.key === 'Enter') saveCaption(e.currentTarget.value); if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); } }}
        onBlur={(e) => saveCaption(e.currentTarget.value)}
        style={{ font: 'inherit', 'font-size': 'calc(16px * var(--ui-text-scale, 1))', width: '100%', 'min-height': '48px', padding: '0 8px' }} />
    </Show>
  );

  const Image = (p) => (
    <Show when={current()} fallback={<span>{t('capture.noPhotos')}</span>}>
      <img id="capture-viewer-image" ref={imgEl} src={current().dataUrl} alt={current().caption || current().name} draggable={false}
        data-zoom={zoom().scale.toFixed(2)}
        style={{ 'max-width': '100%', 'max-height': '100%', 'object-fit': 'contain', 'touch-action': 'none',
          transform: zoomed() ? `translate(${zoom().x}px, ${zoom().y}px) scale(${zoom().scale})` : 'none',
          'transition': gesture ? 'none' : 'transform 150ms', ...(p.style || {}) }} />
    </Show>
  );

  if (fullScreen()) {
    // 48 dp targets, the glove size (--tt) where the tablet sets one.
    const round = {
      width: 'var(--tt, 48px)', height: 'var(--tt, 48px)', 'border-radius': '50%', border: '0', cursor: 'pointer', flex: 'none',
      background: 'rgba(0,0,0,.55)', color: '#fff', display: 'flex', 'align-items': 'center', 'justify-content': 'center',
    };
    const tool = {
      'min-height': 'var(--tt, 48px)', 'min-width': 'var(--tt, 48px)', padding: '0 14px', display: 'inline-flex', 'align-items': 'center', gap: '8px',
      font: 'inherit', 'font-size': 'calc(16px * var(--ui-text-scale, 1))', border: '0', background: 'transparent', color: '#fff', cursor: 'pointer',
      'border-radius': 'var(--ox-r-sm, 5px)',
    };
    return (
      <div class="modal-dialog capture-viewer-full" id="capture-viewer-full" role="dialog" aria-modal="true" aria-label={title()}
        style={{ position: 'fixed', inset: '0', top: '0', left: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none',
          margin: '0', border: '0', 'border-radius': '0', transform: 'none', 'z-index': 1650, background: '#0b0d10', color: '#fff', display: 'flex',
          'flex-direction': 'column', 'font-family': 'var(--ox-font, inherit)' }}>
        {/* The close button keeps the top corner; the row beside it wraps
            in a narrow window instead of running off it. */}
        <div style={{ position: 'relative', display: 'flex', 'align-items': 'center', 'flex-wrap': 'wrap', gap: '8px',
          'min-height': 'var(--tt, 48px)', padding: '8px calc(var(--tt, 48px) + 20px) 8px 12px' }}>
          <span id="capture-viewer-counter" style={{ 'font-size': 'calc(16px * var(--ui-text-scale, 1))', 'font-weight': 600 }}>
            {photos().length ? t('capture.counter', { index: at() + 1, count: photos().length }) : ''}</span>
          <span id="capture-viewer-date" style={{ 'font-size': 'calc(14px * var(--ui-text-scale, 1))', opacity: 0.8 }}>
            {current() ? (photoDateText(current().date) || t('capture.noDate')) : ''}</span>
          <span style={{ flex: '1' }} />
          <div id="capture-actions" role="toolbar" aria-label={t('capture.addPhoto')}
            style={{ display: 'flex', 'align-items': 'center', 'flex-wrap': 'wrap', 'justify-content': 'flex-end', gap: '8px', 'margin-left': 'auto' }}>
            <Show when={sources.length > 1} fallback={
              <button type="button" id="capture-add" data-photo-source={sources[0]} style={tool} disabled={!editable()} onClick={addPhoto}>
                <span innerHTML={lucide('camera')} style={{ width: '22px', height: '22px' }} />{t('capture.addPhoto')}</button>
            }>
              <button type="button" id="capture-add" data-photo-source="camera" style={tool} disabled={!editable()} onClick={addFrom.camera}>
                <span innerHTML={lucide('camera')} style={{ width: '22px', height: '22px' }} />{t('capture.takePhotoNow')}</button>
              <button type="button" id="capture-add-files" data-photo-source="files" style={tool} disabled={!editable()} onClick={addFrom.files}>
                <span innerHTML={lucide('folder-open')} style={{ width: '22px', height: '22px' }} />{t('capture.fromFiles')}</button>
            </Show>
            {/* Delete stands 24 dp from the buttons that add. */}
            <button type="button" id="capture-remove" style={{ ...tool, 'margin-left': '16px' }} disabled={!current() || !editable()} onClick={remove}>
              <span innerHTML={lucide('trash-2')} style={{ width: '22px', height: '22px' }} />{t('capture.removePhoto')}</button>
          </div>
          <button type="button" class="modal-close-btn" id="capture-close" aria-label={t('close')}
            style={{ ...round, position: 'absolute', top: '8px', right: '12px' }} onClick={close}>
            <span innerHTML={lucide('x')} style={{ width: '24px', height: '24px' }} /></button>
        </div>
        <div style={{ position: 'relative', flex: '1', 'min-height': '0', display: 'flex', 'align-items': 'center',
          'justify-content': 'center', overflow: 'hidden', 'touch-action': 'none' }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
          <Image />
          <Show when={photos().length > 1}>
            <button type="button" id="capture-prev" aria-label={t('capture.previous')} onClick={() => go(-1)}
              style={{ ...round, position: 'absolute', left: '12px', top: 'calc(50% - var(--tt, 48px) / 2)' }}>
              <span innerHTML={lucide('chevron-left')} style={{ width: '28px', height: '28px' }} /></button>
            <button type="button" id="capture-next" aria-label={t('capture.next')} onClick={() => go(1)}
              style={{ ...round, position: 'absolute', right: '12px', top: 'calc(50% - var(--tt, 48px) / 2)' }}>
              <span innerHTML={lucide('chevron-right')} style={{ width: '28px', height: '28px' }} /></button>
          </Show>
        </div>
        <div style={{ padding: '4px 16px 12px' }}><Caption /></div>
      </div>
    );
  }

  return (
    <Dialog
      title={title()}
      dialogClass="capture-viewer-dialog"
      onClose={close}
      footer={
        <div class="capture-footer">
          <button class="capture-btn" id="capture-prev" disabled={photos().length < 2} onClick={() => go(-1)}>
            ‹ {t('capture.previous')}</button>
          <button class="capture-btn" id="capture-next" disabled={photos().length < 2} onClick={() => go(1)}>
            {t('capture.next')} ›</button>
          <span class="spacer"></span>
          <button class="capture-btn" id="capture-add" disabled={!editable()} onClick={addPhoto}>{t('capture.addPhoto')}</button>
          <button class="capture-btn" id="capture-save" disabled={!current()} onClick={() => savePhotoAs(current())}>
            {t('capture.savePhoto')}</button>
          <button class="capture-btn danger" id="capture-remove" disabled={!current() || !editable()}
            onClick={remove}>{t('capture.removePhoto')}</button>
          <button class="capture-btn" onClick={close}>{t('close')}</button>
        </div>
      }
    >
      <div class="capture-viewer">
        <div class="capture-viewer-stage" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
          <Image />
        </div>
        <Show when={current()}>
          <div class="capture-viewer-meta">
            <span class="capture-viewer-name" id="capture-viewer-name" title={current().name}>{current().name}</span>
            <span id="capture-viewer-date">{photoDateText(current().date) || t('capture.noDate')}</span>
            <Show when={current().width && current().height}>
              <span>{t('capture.dimensions', { width: current().width, height: current().height })}</span>
            </Show>
            <span>{formatBytes(current().size)}</span>
            <span class="capture-viewer-counter" id="capture-viewer-counter">
              {t('capture.counter', { index: at() + 1, count: photos().length })}</span>
          </div>
          <Caption />
          <Show when={photos().length > 1}>
            <div class="capture-viewer-strip">
              <For each={photos()}>{(photo, i) => (
                <button type="button" class={i() === at() ? 'active' : ''} title={photo.name}
                  aria-label={photo.name} onClick={() => setIndex(i())}>
                  <img src={photo.dataUrl} alt="" />
                </button>
              )}</For>
            </div>
          </Show>
        </Show>
      </div>
    </Dialog>
  );
}
