import { Show, For } from 'solid-js';
import { render } from 'solid-js/web';
import { useTranslation } from '../../i18n/useTranslation.js';
import { currentSnackbar, hideSnackbar, runSnackbarAction } from '../../ui/chrome/snackbar.js';

// The snackbar (ui/chrome/snackbar.js): bottom centre, above the bottom bar,
// with its actions as 48 px buttons on a touch screen and a close button.
// In the tablet layout the buttons are the touch target (48 dp, 80 dp in
// glove mode) whatever the pointer, and the bar stays clear of the tool
// strip at the side.

const coarse = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches;

const tabletLayout = () => typeof document !== 'undefined' && document.documentElement.classList.contains('tablet-ui');

/** The widest the bar may be, centred, without reaching a tool strip of
 *  `stripWidth` px at either side of a window `width` px wide. */
export function snackbarMaxWidth(width, stripWidth = 0) {
  const side = stripWidth > 0 ? stripWidth + 16 : 16;
  return Math.max(200, Math.min(640, width - 2 * side));
}

export default function Snackbar() {
  const { t } = useTranslation('common');
  const tablet = tabletLayout();
  const touch = tablet || coarse();
  const target = tablet ? 'var(--tt, 48px)' : '48px';
  // Measured when a snackbar shows: the strip changes side and width.
  const maxWidth = () => {
    if (!tablet) return 'min(640px, calc(100vw - 32px))';
    const strip = document.querySelector('.tablet-strip')?.getBoundingClientRect();
    return `${snackbarMaxWidth(window.innerWidth, strip && strip.height > strip.width ? strip.width : 0)}px`;
  };
  const bar = {
    position: 'fixed', left: '0', right: '0', margin: '0 auto', width: 'max-content',
    bottom: touch ? 'calc(var(--tt, 48px) + 16px)' : '46px',
    display: 'flex', 'align-items': 'center', gap: '8px', padding: '4px 4px 4px 16px',
    // Fixed dark surface in both themes: the action colour keeps 4.5:1 on it.
    background: '#1f2329', color: '#ffffff',
    'border-radius': 'var(--ox-r-md, 7px)', 'box-shadow': 'var(--ox-shadow-2, 0 2px 8px rgba(0,0,0,.35))',
    'z-index': 1600, 'font-family': 'var(--ox-font, inherit)', 'font-size': touch ? 'calc(16px * var(--ui-text-scale, 1))' : 'var(--ox-fs-sm, 12px)',
  };
  const action = {
    font: 'inherit', 'font-weight': 700, cursor: 'pointer', border: '0', background: 'transparent',
    color: '#ffb366', padding: '0 12px', 'border-radius': 'var(--ox-r-sm, 5px)',
    'min-height': touch ? target : '28px', 'min-width': touch ? target : '0',
  };
  return (
    <Show when={currentSnackbar()}>
      {(s) => (
        <div id="snackbar" role="status" aria-live="polite" style={{ ...bar, 'max-width': maxWidth() }}>
          <span id="snackbar-text" style={{ 'padding-right': '8px' }}>{s().text}</span>
          <For each={s().actions}>{(a, i) => (
            <button type="button" class="snackbar-action" data-action={a.id || ''} style={action}
              onClick={() => runSnackbarAction(i())}>{a.label}</button>
          )}</For>
          <button type="button" class="snackbar-close" aria-label={t('close')} style={{ ...action, color: 'inherit', 'font-weight': 400 }}
            onClick={() => hideSnackbar()}>&times;</button>
        </div>
      )}
    </Show>
  );
}

let mounted = false;
export function mountSnackbar() {
  if (mounted || typeof document === 'undefined') return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'snackbar-host';
  document.body.appendChild(host);
  render(() => <Snackbar />, host);
}
