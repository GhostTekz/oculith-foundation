import { createSignal, createMemo, Show, For, onMount, onCleanup } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { capturePhotos, photoDateText, formatBytes } from '../../../annotations/capture.js';
import {
  captureRev, findAnnotation, canEditCapture, removePhoto, savePhotoAs, setPhotoCaption, attachPhotosTo,
} from '../../../annotations/capture-actions.js';
import { getAnnotationDisplayName } from '../../../utils/helpers.js';
import { isMobile } from '../../../core/platform.js';
import { hasCapability } from '../../../core/capabilities.js';
import { swipeStep } from '../../../ui/swipe.js';

/**
 * The photos of a markup or photo pin. On a desktop a movable dialog; on a
 * tablet full screen. Previous and next buttons as well as a swipe, a close
 * button (Back and Esc close too), "3 of 7", the date and the caption (a tap
 * edits it), a double tap zooms, add a photo, and delete: at once, with Undo
 * on a snackbar, no question.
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
  const [zoomed, setZoomed] = createSignal(false);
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
  const addPhoto = () => {
    const a = ann();
    if (!a) return;
    if (hasCapability('camera')) import('../../../mobile/camera-actions.js').then((m) => m.takePhotoOnto(a));
    else attachPhotosTo(a);
  };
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

  // Swipe and double tap on the photo.
  let down = null;
  let lastTap = 0;
  const onPointerDown = (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; };
  const onPointerUp = (e) => {
    if (!down) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down = null;
    if (!zoomed()) {
      const step = swipeStep(dx, dy);
      if (step) { go(step); return; }
    }
    if (Math.hypot(dx, dy) < 10) {
      const now = Date.now();
      if (now - lastTap < 350) { setZoomed(!zoomed()); lastTap = 0; } else lastTap = now;
    }
  };

  const Caption = () => (
    <Show when={editing()} fallback={
      <button type="button" id="capture-caption" class="capture-caption" disabled={!editable()} onClick={() => setEditing(true)}
        style={{ font: 'inherit', 'font-size': '16px', 'text-align': 'left', background: 'transparent', border: '0',
          color: 'inherit', padding: '8px 0', 'min-height': '48px', cursor: editable() ? 'text' : 'default', width: '100%' }}>
        {current()?.caption || (editable() ? t('capture.addCaption') : '')}
      </button>
    }>
      <input id="capture-caption-input" type="text" maxLength={500} value={current()?.caption || ''}
        ref={(el) => setTimeout(() => el?.focus(), 0)}
        onKeyDown={(e) => { if (e.key === 'Enter') saveCaption(e.currentTarget.value); if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); } }}
        onBlur={(e) => saveCaption(e.currentTarget.value)}
        style={{ font: 'inherit', 'font-size': '16px', width: '100%', 'min-height': '48px', padding: '0 8px' }} />
    </Show>
  );

  const Image = (p) => (
    <Show when={current()} fallback={<span>{t('capture.noPhotos')}</span>}>
      <img id="capture-viewer-image" src={current().dataUrl} alt={current().caption || current().name} draggable={false}
        style={{ 'max-width': '100%', 'max-height': '100%', 'object-fit': 'contain', 'touch-action': 'none',
          transform: zoomed() ? 'scale(2)' : 'none', 'transition': 'transform 150ms', ...(p.style || {}) }} />
    </Show>
  );

  if (fullScreen()) {
    const round = {
      width: '48px', height: '48px', 'border-radius': '24px', border: '0', cursor: 'pointer',
      background: 'rgba(0,0,0,.55)', color: '#fff', display: 'flex', 'align-items': 'center', 'justify-content': 'center',
    };
    const tool = {
      'min-height': '48px', 'min-width': '48px', padding: '0 14px', display: 'inline-flex', 'align-items': 'center', gap: '8px',
      font: 'inherit', 'font-size': '16px', border: '0', background: 'transparent', color: '#fff', cursor: 'pointer',
      'border-radius': 'var(--ox-r-sm, 5px)',
    };
    return (
      <div class="modal-dialog capture-viewer-full" id="capture-viewer-full" role="dialog" aria-modal="true" aria-label={title()}
        style={{ position: 'fixed', inset: '0', top: '0', left: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none',
          margin: '0', border: '0', 'border-radius': '0', transform: 'none', 'z-index': 1650, background: '#0b0d10', color: '#fff', display: 'flex',
          'flex-direction': 'column', 'font-family': 'var(--ox-font, inherit)' }}>
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', padding: '8px 12px' }}>
          <span id="capture-viewer-counter" style={{ 'font-size': '16px', 'font-weight': 600 }}>
            {photos().length ? t('capture.counter', { index: at() + 1, count: photos().length }) : ''}</span>
          <span id="capture-viewer-date" style={{ 'font-size': '14px', opacity: 0.8 }}>
            {current() ? (photoDateText(current().date) || t('capture.noDate')) : ''}</span>
          <span style={{ flex: '1' }} />
          <button type="button" id="capture-add" style={tool} disabled={!editable()} onClick={addPhoto}>
            <span innerHTML={lucide('camera')} style={{ width: '22px', height: '22px' }} />{t('capture.addPhoto')}</button>
          <button type="button" id="capture-remove" style={tool} disabled={!current() || !editable()} onClick={remove}>
            <span innerHTML={lucide('trash-2')} style={{ width: '22px', height: '22px' }} />{t('capture.removePhoto')}</button>
          <button type="button" class="modal-close-btn" id="capture-close" aria-label={t('close')} style={round} onClick={close}>
            <span innerHTML={lucide('x')} style={{ width: '24px', height: '24px' }} /></button>
        </div>
        <div style={{ position: 'relative', flex: '1', 'min-height': '0', display: 'flex', 'align-items': 'center',
          'justify-content': 'center', overflow: 'hidden' }} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
          <Image />
          <Show when={photos().length > 1}>
            <button type="button" id="capture-prev" aria-label={t('capture.previous')} onClick={() => go(-1)}
              style={{ ...round, position: 'absolute', left: '12px', top: 'calc(50% - 24px)' }}>
              <span innerHTML={lucide('chevron-left')} style={{ width: '28px', height: '28px' }} /></button>
            <button type="button" id="capture-next" aria-label={t('capture.next')} onClick={() => go(1)}
              style={{ ...round, position: 'absolute', right: '12px', top: 'calc(50% - 24px)' }}>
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
        <div class="capture-viewer-stage" onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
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
