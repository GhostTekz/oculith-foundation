// The symbol library ('symbol-library' dialog): the electrical starter set
// by group and your imported symbols. Tap a symbol to count with it (its
// Tool Chest count tool); Import adds SVG, PDF, PNG or JPEG files as
// symbols (symbols/symbol-library.js).
import { createSignal, For, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { CountSymbolPreview } from '../tool-chest/SymbolCountPresetForm.jsx';
import { STARTER_GROUPS, GROUP_COLORS } from '../../../symbols/electrical-starter.js';
import { importedSymbols, starterSymbols, symbolName, libraryRev } from '../../../symbols/symbol-library.js';

export default function SymbolLibraryDialog() {
  const { t } = useTranslation('common');
  const [group, setGroup] = createSignal(STARTER_GROUPS[0]);
  const [message, setMessage] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const close = () => closeDialog('symbol-library');

  // Count with a symbol: its Tool Chest count tool (same name, same category).
  const use = async (symbolId) => {
    const [{ getToolChestPresets }, { useToolPreset }] = await Promise.all([
      import('../../../tools/tool-chest-presets.js'), import('../../../tools/tool-chest-use.js'),
    ]);
    const preset = getToolChestPresets().find((p) => p.tool === 'count' && p.style?.symbolId === symbolId);
    if (preset) { useToolPreset(preset); close(); }
  };
  const doImport = async () => {
    setBusy(true);
    setMessage('');
    try {
      const { importSymbolFiles } = await import('../../../symbols/symbol-library.js');
      const { added, problems } = await importSymbolFiles();
      const parts = [];
      if (added.length) parts.push(t('symbolLibrary.imported', { count: added.length }));
      parts.push(...problems);
      setMessage(parts.join('\n'));
      if (added.length) setGroup('mine');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id) => {
    const { removeImportedSymbol } = await import('../../../symbols/symbol-library.js');
    await removeImportedSymbol(id);
  };
  const shown = () => {
    libraryRev();
    if (group() === 'mine') return importedSymbols().map((d) => ({ id: d.id, name: d.name, color: '#334155', mine: true }));
    return starterSymbols().filter((s) => s.group === group()).map((s) => ({ id: s.id, name: symbolName(s), color: GROUP_COLORS[s.group] }));
  };

  return (
    <Dialog
      title={t('symbolLibrary.title')}
      dialogClass="symbol-library-dialog"
      onClose={close}
      footer={
        <div class="field-dialog-footer">
          <span class="field-note">{t('symbolLibrary.importHint')}</span>
          <span class="field-footer-gap" />
          <button class="pref-btn" onClick={close}>{t('close')}</button>
          <button class="pref-btn pref-btn-primary" id="symbol-import" disabled={busy()} onClick={doImport}>{t('symbolLibrary.import')}</button>
        </div>
      }
    >
      <div class="field-segments symbol-groups" role="tablist">
        <For each={[...STARTER_GROUPS, 'mine']}>{(g) => (
          <button type="button" role="tab" aria-selected={group() === g} classList={{ on: group() === g }} data-group={g}
            style={g === 'mine' ? {} : { '--seg-color': GROUP_COLORS[g] }} onClick={() => setGroup(g)}>
            {g === 'mine' ? t('symbolLibrary.mySymbols') : t(`symbolLibrary.groups.${g}`)}
          </button>
        )}</For>
      </div>
      <Show when={shown().length} fallback={<p class="issues-empty">{t('symbolLibrary.noneImported')}</p>}>
        <div class="symbol-grid" role="list">
          <For each={shown()}>{(s) => (
            <div class="symbol-cell" role="listitem">
              <button type="button" class="symbol-use" data-symbol={s.id} title={t('symbolLibrary.countWith', { name: s.name })} onClick={() => use(s.id)}>
                <CountSymbolPreview symbolId={s.id} color={s.color} size={40} />
                <span class="symbol-name">{s.name}</span>
              </button>
              <Show when={s.mine}>
                <button type="button" class="symbol-remove" aria-label={t('symbolLibrary.remove')} onClick={() => remove(s.id)}>{t('symbolLibrary.removeShort')}</button>
              </Show>
            </div>
          )}</For>
        </div>
      </Show>
      <Show when={message()}><p class="field-note symbol-message">{message()}</p></Show>
    </Dialog>
  );
}
