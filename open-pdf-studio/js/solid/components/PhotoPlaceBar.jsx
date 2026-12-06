import { Show, createSignal, onCleanup } from 'solid-js';
import { render } from 'solid-js/web';
import { useTranslation } from '../../i18n/useTranslation.js';
import { state } from '../../core/state.js';
import { cancelPhotoPlacement, PHOTO_MOVE_TOOL } from '../../annotations/photo-pin.js';

// Around a photo just put on the sheet (annotations/photo-pin.js):
// - the first time, a callout on the photo: "Your photo is here. Drag it
//   where it belongs. Tap it to view." Any touch dismisses it; it shows once;
// - in Move mode, a bar at the top centre: "Touch where the photo goes",
//   with Cancel (Back and Esc cancel too). 48 px tall, 16 px text.

const COACH_KEY = 'ocudraw.photoCoachSeen';
const [coach, setCoach] = createSignal(null); // { x, y } in client px

/** The first time a photo is placed: the callout at the photo. */
export async function showPhotoCoach(doc, ann) {
  try { if (localStorage.getItem(COACH_KEY)) return; } catch { /* no storage: show it */ }
  if (!doc || !ann) return;
  mountPhotoPlaceBar();
  // After the redraw, where the photo is on screen.
  await new Promise((r) => setTimeout(r, 120));
  const { paginaNaarClient } = await import('../../pdf/weergave-ruimte.js');
  const cx = ann.type === 'image' ? ann.x + (ann.width || 0) / 2 : ann.x + (ann.width || 30) / 2;
  const top = ann.y;
  const p = paginaNaarClient(ann.page || 1, cx, top, doc);
  if (!p) return;
  setCoach({ x: p.x, y: p.y });
  try { localStorage.setItem(COACH_KEY, '1'); } catch { /* shown this run only */ }
}

export function hidePhotoCoach() { setCoach(null); }

export default function PhotoPlaceBar() {
  const { t } = useTranslation('common');
  const dismiss = () => setCoach(null);
  window.addEventListener('pointerdown', dismiss, true);
  onCleanup(() => window.removeEventListener('pointerdown', dismiss, true));
  const bar = {
    position: 'fixed', left: '0', right: '0', margin: '0 auto', width: 'max-content', top: 'calc(var(--tt, 48px) + 64px)',
    'max-width': 'calc(100vw - 32px)', 'min-height': '48px', display: 'flex', 'align-items': 'center', gap: '12px',
    padding: '0 0 0 16px', background: 'var(--ox-surface-2, #f5f5f5)', color: 'var(--ox-text, #222)',
    border: '1px solid var(--ox-line-2, #888)', 'border-radius': 'var(--ox-r-md, 7px)',
    'box-shadow': 'var(--ox-shadow-2, 0 2px 6px rgba(0,0,0,.3))', 'z-index': 1500,
    'font-family': 'var(--ox-font, inherit)', 'font-size': 'calc(16px * var(--ui-text-scale, 1))', 'user-select': 'none',
  };
  const button = {
    padding: '0 16px', font: 'inherit', 'font-weight': 600, cursor: 'pointer', color: 'var(--ox-text, #222)',
    background: 'transparent', border: '0', 'box-shadow': 'inset 0 0 0 1px var(--ox-line-2, #999)',
    'border-radius': 'var(--ox-r-sm, 5px)', 'min-height': '48px', 'min-width': '48px',
  };
  const callout = (c) => ({
    position: 'fixed', left: `${Math.max(16, Math.min(c.x - 140, window.innerWidth - 296))}px`, top: `${Math.max(64, c.y - 112)}px`,
    width: '280px', padding: '10px 14px', background: '#1f2329', color: '#fff', 'border-radius': 'var(--ox-r-md, 7px)',
    'box-shadow': '0 4px 14px rgba(0,0,0,.4)', 'z-index': 1550, 'font-family': 'var(--ox-font, inherit)', 'font-size': 'calc(15px * var(--ui-text-scale, 1))',
    'line-height': '1.35', 'pointer-events': 'none',
  });
  return (
    <>
      <Show when={state.currentTool === PHOTO_MOVE_TOOL}>
        <div id="photo-move-bar" role="toolbar" aria-label={t('capture.moveHint')} style={bar}>
          <span id="photo-move-hint">{t('capture.moveHint')}</span>
          <button type="button" id="photo-move-cancel" style={button} onClick={() => cancelPhotoPlacement()}>
            {t('capture.cancelPlace')}
          </button>
        </div>
      </Show>
      <Show when={coach()}>{(c) => (
        <div id="photo-coach" role="status" style={callout(c())}>{t('capture.coach')}</div>
      )}</Show>
    </>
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
