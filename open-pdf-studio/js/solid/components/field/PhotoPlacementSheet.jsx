// Change on the "Photo added" snackbar (annotations/photo-pin.js): a bottom
// sheet with the three places a photo can go, as 56 px rows with an icon and
// a one-line explanation, and Cancel. The current place is marked; another
// converts the photo in place (one undo step). Back, Esc and the scrim close
// it. It carries the modal-dialog classes, so Back closes it like a dialog.

import { For, onMount, onCleanup } from 'solid-js';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { placementOptions, changePlacement } from '../../../annotations/photo-pin.js';

const ICONS = { onto: 'square-dashed-mouse-pointer', pin: 'message-square', callout: 'image' };

export default function PhotoPlacementSheet(props) {
  const { t } = useTranslation('common');
  const placed = props.data?.placed || null;
  const close = () => closeDialog('photo-placement');
  const pick = (mode) => {
    close();
    if (placed && mode !== placed.mode) changePlacement(placed, mode).catch((e) => console.warn('[photo] change', e));
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  onMount(() => window.addEventListener('keydown', onKey, true));
  onCleanup(() => window.removeEventListener('keydown', onKey, true));

  const scrim = { position: 'fixed', inset: '0', background: 'rgba(0,0,0,.32)', 'z-index': 1700 };
  const sheet = {
    position: 'fixed', left: '0', right: '0', bottom: '0', margin: '0 auto', width: 'min(640px, 100vw)',
    background: 'var(--ox-surface-1, #fff)', color: 'var(--ox-text, #222)',
    'border-radius': 'var(--ox-r-md, 7px) var(--ox-r-md, 7px) 0 0', 'box-shadow': 'var(--ox-shadow-3, 0 -4px 16px rgba(0,0,0,.3))',
    padding: '8px 0 12px', 'z-index': 1701, 'font-family': 'var(--ox-font, inherit)', 'font-size': 'calc(16px * var(--ui-text-scale, 1))',
    top: 'auto', border: '0', 'max-height': 'none', transform: 'none',
  };
  const row = (active) => ({
    display: 'flex', 'align-items': 'center', gap: '16px', width: '100%', 'min-height': '56px', padding: '8px 20px',
    border: '0', background: active ? 'var(--ox-accent-soft, rgba(255,122,0,.14))' : 'transparent', color: 'inherit',
    font: 'inherit', 'text-align': 'left', cursor: 'pointer',
  });
  return (
    <>
      <div class="modal-overlay photo-placement-scrim" style={scrim} onClick={close} />
      <div class="modal-dialog photo-placement-sheet" id="photo-placement-sheet" role="dialog" aria-modal="true"
        aria-label={t('capture.placement.title')} style={sheet}>
        <div style={{ display: 'flex', 'justify-content': 'center', padding: '4px 0 8px' }} aria-hidden="true">
          <span style={{ width: '32px', height: '4px', 'border-radius': '2px', background: 'var(--ox-line-2, #999)' }} />
        </div>
        <div style={{ padding: '0 20px 8px', 'font-weight': 600 }}>{t('capture.placement.title')}</div>
        <For each={placementOptions(placed)}>{(mode) => (
          <button type="button" class="photo-placement-option" data-placement={mode} style={row(mode === placed?.mode)}
            aria-current={mode === placed?.mode ? 'true' : undefined} onClick={() => pick(mode)}>
            <span style={{ width: '24px', height: '24px', flex: 'none' }} innerHTML={lucide(ICONS[mode])} />
            <span style={{ display: 'flex', 'flex-direction': 'column', gap: '2px', 'min-width': '0' }}>
              <span style={{ 'font-weight': 600 }}>{t(`capture.placement.${mode}`)}</span>
              <span style={{ 'font-size': 'calc(14px * var(--ui-text-scale, 1))', color: 'var(--ox-text-2, var(--theme-text-secondary, #555))' }}>
                {t(`capture.placement.${mode}Hint`)}</span>
            </span>
          </button>
        )}</For>
        <div style={{ display: 'flex', 'justify-content': 'flex-end', padding: '8px 12px 0' }}>
          <button type="button" class="modal-close-btn" id="photo-placement-cancel" onClick={close}
            style={{ 'min-height': '48px', 'min-width': '96px', font: 'inherit', 'font-weight': 600, border: '0',
              background: 'transparent', color: 'inherit', cursor: 'pointer', 'border-radius': 'var(--ox-r-sm, 5px)' }}>
            {t('cancel')}</button>
        </div>
      </div>
    </>
  );
}
