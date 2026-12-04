// "Set by your organisation": a preference a company tablet preset fixes
// (core/managed-config.js). The control beside it is disabled.
import { Show } from 'solid-js';
import { isManaged } from '../../../core/managed-config.js';
import { useTranslation } from '../../../i18n/useTranslation.js';

export default function ManagedNote(props) {
  const { t } = useTranslation('preferences');
  return (
    <Show when={isManaged(props.pref)}>
      <span class="pref-managed-note" data-managed={props.pref}>{t('managed.setByOrganisation')}</span>
    </Show>
  );
}
