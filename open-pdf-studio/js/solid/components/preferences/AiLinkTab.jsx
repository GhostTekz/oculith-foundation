// Settings ▸ AI link: the one place for the AI link (MCP): allow it and its
// port (saved with the other settings), the AI tool log, and the AI
// connections panel (linking AI clients; its changes are written when you
// apply them there). Help ▸ AI Connections and the assistant's links open
// this page.
import { createSignal, For, lazy, onCleanup, onMount, Suspense } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { mcpStatus } from '../../../core/mcp-koppeling.js';
import { isTauri } from '../../../core/platform.js';
import { knopUitInBrowser, meldingTekst } from '../../../core/webfuncties.js';
import { openDialog } from '../../stores/dialogStore.js';
import { addonToolsFailures, subscribe as onAddonToolsChange } from '../../../mcp/addon-tools.js';

const AiConnectionsBody = lazy(() => import('../dialogs/AiConnectionsDialog.jsx').then((m) => ({ default: m.AiConnectionsBody })));

export default function AiLinkTab(props) {
  const { t } = useTranslation('preferences');
  const { t: tCommon } = useTranslation('common');
  const { t: tDialogs } = useTranslation('dialogs');
  const mcpUit = () => knopUitInBrowser('prefs-mcp', isTauri());
  const p = props.prefs;
  // Add-ons whose AI tools could not be registered (mcp/addon-tools.js).
  const [toolFailures, setToolFailures] = createSignal(addonToolsFailures());
  onCleanup(onAddonToolsChange(() => setToolFailures(addonToolsFailures())));

  // Status van de AI-koppeling zoals die nu draait (niet zoals ingevuld).
  const [status, setStatus] = createSignal(null);
  onMount(() => { mcpStatus().then(setStatus); });
  const statusTekst = () => {
    const s = status();
    if (!s) return '';
    const adres = s.poort ? `127.0.0.1:${s.poort}` : '';
    if (s.actief && s.bron === 'startvlag') return t('general.aiLinkViaFlag', { adres });
    if (s.actief) return t('general.aiLinkActive', { adres });
    if (s.fout) return t('general.aiLinkError', { fout: s.fout });
    return t('general.aiLinkOff');
  };

  return (
    <>
      {/* De MCP-server draait op de Rust-kant; in de webversie is er niets om
          aan of uit te zetten (#456). */}
      <fieldset class="pref-fieldset" id="prefs-mcp" disabled={mcpUit()}
        title={mcpUit() ? meldingTekst(tCommon, t('general.aiLink')) : undefined}>
        <legend>{t('general.aiLink')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.mcpEnabled[0]()} onChange={e => p.mcpEnabled[1](e.target.checked)} />
            <span>{t('general.aiLinkAllow')}</span>
          </label>
        </div>
        <div class="pref-row">
          <label>{t('general.aiLinkPort')}</label>
          <input type="number" min="1024" max="65535" style={{ width: '90px' }}
            value={p.mcpPort[0]()}
            onInput={e => { const n = parseInt(e.target.value, 10); if (n >= 1024 && n <= 65535) p.mcpPort[1](n); }} />
          <span style={{ 'margin-left': '8px', color: '#666' }}>{statusTekst()}</span>
        </div>
        <div class="pref-row" style={{ color: '#666', 'font-size': 'calc(11px * var(--ui-text-scale, 1))' }}>{t('general.aiLinkHint')}</div>
        <div class="pref-row">
          <button type="button" class="pref-btn pref-btn-secondary" id="prefs-mcp-tool-log"
            onClick={() => openDialog('addon-tool-log')}>{tDialogs('addonTools.openLog')}</button>
        </div>
        <For each={toolFailures()}>{(f) => (
          <div class="pref-row" role="status" style={{ color: 'var(--ox-warn-ink)', 'font-size': 'calc(11px * var(--ui-text-scale, 1))' }}>
            {tDialogs('addonTools.failed', { id: f.addonId, message: f.message })}
          </div>
        )}</For>
      </fieldset>
      <fieldset class="pref-fieldset" id="prefs-ai-connections">
        <legend>{tDialogs('aiConnections.title')}</legend>
        <Suspense><AiConnectionsBody /></Suspense>
      </fieldset>
    </>
  );
}
