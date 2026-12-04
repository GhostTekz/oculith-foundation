// Back and Forward after following a sheet link or Go to Sheet, on a
// tablet: two large buttons at the bottom of the sheet (the keyboard's
// Alt+Left / Alt+Right and View > Previous / Next View do the same). They
// show once a link was followed and stay while there is somewhere to go.
import { Show } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lastJumpAt } from '../../../pdf/link-trail.js';
import { isCommandEnabled, runCommand } from '../../commands/registry.js';
import { lucide } from '../../data/lucideIcons.js';
import { toolStripSide } from '../../stores/tabletStore.js';
import { compareActive, compareFocused } from '../../../compare/compare-store.js';

export default function LinkBackBar() {
  const { t } = useTranslation('statusbar');
  const back = () => isCommandEnabled('view.previousView');
  const forward = () => isCommandEnabled('view.nextView');
  return (
    <Show when={lastJumpAt() > 0 && !(compareActive() && compareFocused()) && (back() || forward())}>
      <nav class="link-back-bar" classList={{ 'strip-left': toolStripSide() === 'left' }} aria-label={t('navbar.previousView')}>
        <button type="button" id="link-back" disabled={!back()} onClick={() => runCommand('view.previousView')}>
          <span innerHTML={lucide('circle-arrow-left')} aria-hidden="true" />{t('navbar.previousView')}
        </button>
        <button type="button" id="link-forward" disabled={!forward()} onClick={() => runCommand('view.nextView')}>
          {t('navbar.nextView')}<span innerHTML={lucide('circle-arrow-right')} aria-hidden="true" />
        </button>
      </nav>
    </Show>
  );
}
