import ManagedNote from './ManagedNote.jsx';
import { isManaged } from '../../../core/managed-config.js';
import { Show } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { isTauri } from '../../../core/platform.js';
import { meldLegeStart, WEB_SESSIE_SLEUTEL } from '../../../core/sessie-herstel.js';
import { LANGUAGES } from '../../../i18n/config.js';
import { updaterConfigured } from '../../../ui/chrome/update-check-policy.js';
import { androidSelfUpdate } from '../../../core/capabilities.js';
import PrefSelect from './PrefSelect.jsx';
import LanguageSelect from './LanguageSelect.jsx';

export default function GeneralTab(props) {
  const { t } = useTranslation('preferences');
  const { t: tRibbon } = useTranslation('ribbon');
  const { t: tCommon } = useTranslation('common');
  const { t: tDialogs } = useTranslation('dialogs');
  const p = props.prefs;
  const languageOptions = LANGUAGES.map(lang => ({
    value: lang.code,
    label: lang.code === 'auto' ? 'Auto-detect' : `${lang.englishName} (${lang.name})`
  }));

  const themeOptions = [
    { value: 'default', label: tRibbon('theme.default') },
    { value: 'light', label: tRibbon('theme.light') },
    { value: 'warm-ember', label: tRibbon('theme.warmEmber') },
    { value: 'highContrast', label: tRibbon('theme.highContrast') },
  ];

  return (
    <>
      <fieldset class="pref-fieldset">
        <legend>{t('general.language')}</legend>
        <div class="pref-row">
          <label>{t('general.interfaceLanguage')}</label>
          <LanguageSelect value={p.language[0]} setValue={p.language[1]} options={languageOptions} style={{ width: '220px' }} />
        </div>
      </fieldset>
      <fieldset class="pref-fieldset">
        <legend>{t('general.theme')}</legend>
        <div class="pref-row">
          <label>{t('general.applicationTheme')}</label>
          <PrefSelect value={p.theme[0]} setValue={p.theme[1]} options={themeOptions} style={{ width: '140px' }} />
        </div>
      </fieldset>
      <fieldset class="pref-fieldset">
        <legend>{t('general.startup')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            {/* In de browser bewaart de app geen sessie; een aanvinkbaar vakje
                dat nooit iets doet is erger dan een uitleg (#456). */}
            <input type="checkbox" disabled={!isTauri()}
              checked={p.restoreLastSession[0]()} onChange={e => p.restoreLastSession[1](e.target.checked)} />
            <span>{t('general.restoreLastSession')}</span>
          </label>
        </div>
        <Show when={meldLegeStart({ inTauri: isTauri() })}>
          <div class="pref-row"><span class="pref-hint">{tCommon(WEB_SESSIE_SLEUTEL)}</span></div>
        </Show>
        {/* Only a signed release has an update channel (on Android: a build
            with the manifest key); elsewhere the box would do nothing, so it
            is not shown (update-check-policy.js, capabilities.js). */}
        <Show when={isTauri() && (updaterConfigured() || androidSelfUpdate())}>
          <div class="pref-row pref-checkbox-row">
            <label class="pref-checkbox-label">
              <input type="checkbox" id="prefs-check-updates-on-start"
                checked={p.checkForUpdatesOnStart[0]()} disabled={isManaged('checkForUpdatesOnStart')} onChange={e => p.checkForUpdatesOnStart[1](e.target.checked)} />
              <span>{t('general.checkForUpdatesOnStart')}</span>
            </label>
            <ManagedNote pref="checkForUpdatesOnStart" />
          </div>
        </Show>
      </fieldset>
      <fieldset class="pref-fieldset">
        <legend>{t('general.screenshot')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.interceptPrintScreen[0]()} onChange={e => p.interceptPrintScreen[1](e.target.checked)} />
            <span>{t('general.interceptPrintScreen')}</span>
          </label>
        </div>
      </fieldset>
      <fieldset class="pref-fieldset">
        <legend>{t('general.author')}</legend>
        <div class="pref-row">
          <label>{t('general.defaultAuthorName')}</label>
          <input type="text" value={p.authorName[0]()} onInput={e => p.authorName[1](e.target.value)} />
        </div>
      </fieldset>
    </>
  );
}
