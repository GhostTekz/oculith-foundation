import { Show } from 'solid-js';
import { render } from 'solid-js/web';
import { useTranslation } from '../../i18n/useTranslation.js';
import { pendingPhotoPlacement, cancelPhotoPlacement } from '../../annotations/photo-pin.js';

// A photo waits for its place (annotations/photo-pin.js): a bar over the
// bottom of the page says to tap the sheet, with Cancel. Mounted on first
// use. With a coarse pointer (a tablet) Cancel is at least 48 px.

const coarse = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches;

export default function PhotoPlaceBar() {
  const { t } = useTranslation('common');
  const touch = coarse();
  const bar = {
    position: 'fixed', left: '0', right: '0', margin: '0 auto', width: 'max-content', bottom: touch ? 'calc(var(--tt, 48px) + 16px)' : '46px',
    'max-width': 'calc(100vw - 32px)', display: 'flex', 'align-items': 'center', gap: 'var(--ox-sp-2, 8px)',
    padding: touch ? '4px 4px 4px 14px' : '4px 4px 4px 10px',
    background: 'var(--ox-surface-2, #f5f5f5)', color: 'var(--ox-text, #222)',
    border: '1px solid var(--ox-line-2, #888)', 'border-radius': 'var(--ox-r-md, 7px)',
    'box-shadow': 'var(--ox-shadow-2, 0 2px 6px rgba(0,0,0,.3))', 'z-index': 1500,
    'font-family': 'var(--ox-font, inherit)', 'font-size': touch ? 'var(--ox-fs-md, 14px)' : 'var(--ox-fs-sm, 12px)',
    'user-select': 'none',
  };
  const button = {
    padding: '0 16px', font: 'inherit', 'font-weight': 600, cursor: 'pointer', color: 'var(--ox-text, #222)',
    background: 'transparent', border: '0', 'box-shadow': 'inset 0 0 0 1px var(--ox-line-2, #999)',
    'border-radius': 'var(--ox-r-sm, 5px)', 'min-height': touch ? '48px' : '26px', 'min-width': touch ? '48px' : '0',
  };
  return (
    <Show when={pendingPhotoPlacement()}>
      <div id="photo-place-bar" role="toolbar" aria-label={t('capture.placeHint')} style={bar}>
        <span>{t('capture.placeHint')}</span>
        <button type="button" id="photo-place-cancel" style={button} onClick={() => cancelPhotoPlacement()}>
          {t('capture.cancelPlace')}
        </button>
      </div>
    </Show>
  );
}

let mounted = false;
export function mountPhotoPlaceBar() {
  if (mounted || typeof document === 'undefined') return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'photo-place-bar-host';
  document.body.appendChild(host);
  render(() => <PhotoPlaceBar />, host);
}
