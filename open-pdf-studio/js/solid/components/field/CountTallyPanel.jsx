// The count tally: a glove-sized panel over the sheet with the drawing's
// counts per category (this page or the whole document). "+" counts in that
// category (the Count tool, then tap the sheet); "−" removes the last count
// placed in it (one undo step). Each new count gives a haptic tick.
// Rows: quantities/count-tally.js.
import { createMemo, createEffect, createSignal, For, Show, on } from 'solid-js';
import { state, getActiveDocument } from '../../../core/state.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { countCategories, activeCountCategoryId, setActiveCountCategory } from '../../stores/countStore.js';
import { tallyRows, tallyTotal } from '../../../quantities/count-tally.js';
import { getCountSymbol } from '../../../symbols/count-symbols.js';
import { CountSymbolPreview } from '../tool-chest/SymbolCountPresetForm.jsx';
import { setTallyOpen } from '../../stores/fieldStore.js';
import { toolStripSide } from '../../stores/tabletStore.js';

// Categories the user counted in through the tally this session: listed
// even at zero. Others are listed only while they have counts in scope.
const [pinned, setPinned] = createSignal([]);

export default function CountTallyPanel() {
  const { t } = useTranslation('common');
  const [scope, setScope] = createSignal('page');
  const doc = () => getActiveDocument();
  const nameOf = (a) => a.subject || getCountSymbol(a.symbolId)?.labelEn || t('tally.count');
  const rows = createMemo(() => {
    const d = doc();
    const anns = d?.annotations || [];
    void anns.length;
    return tallyRows(anns, { categories: countCategories(), page: scope() === 'page' ? d?.currentPage || 1 : null,
      nameOf, include: pinned() });
  });
  const total = createMemo(() => tallyTotal(rows()));
  const allCounts = createMemo(() => (doc()?.annotations || []).filter((a) => a?.type === 'count').length);
  // A tick for every count placed while the tally is open.
  createEffect(on(allCounts, (now, before) => {
    if (before !== undefined && now > before) import('../../../mobile/field-bridge.js').then((m) => m.haptic());
  }));

  const counting = (id) => state.currentTool === 'count' && activeCountCategoryId() === id;
  const plus = async (row) => {
    if (!pinned().includes(row.id)) setPinned([...pinned(), row.id]);
    const [{ clearActiveToolPreset, getToolChestPresets }, { setTool }, { ensureCountCategory }, { useToolPreset }, { countPresetCategoryId }] = await Promise.all([
      import('../../../tools/tool-chest-presets.js'), import('../../../tools/manager.js'), import('../../stores/countStore.js'),
      import('../../../tools/tool-chest-use.js'), import('../../../tools/tool-preset-count.js'),
    ]);
    // The Tool Chest count tool of this category, when there is one: the
    // same symbol size and number visibility as the counts already placed.
    const preset = getToolChestPresets().find((p) => p.tool === 'count' && p.style?.countCategory
      && countPresetCategoryId(p.style.countCategory) === row.id);
    if (preset && useToolPreset(preset)) { setActiveCountCategory(row.id); return; }
    // A category known only from the drawing joins the session's list.
    ensureCountCategory({ id: row.id, name: row.name, color: row.color, markerStyle: row.markerStyle, symbolId: row.symbolId });
    clearActiveToolPreset();
    setActiveCountCategory(row.id);
    setTool('count');
  };
  const minus = async (row) => {
    const d = doc();
    if (!row.last || !d) return;
    const [{ deleteAnnotationsWithUndo }, r] = await Promise.all([
      import('../../../annotations/mutations.js'), import('../../../annotations/rendering.js'),
    ]);
    deleteAnnotationsWithUndo(d, [row.last]);
    if (d.viewMode === 'continuous') r.redrawContinuous(); else r.redrawAnnotations();
  };
  const library = () => import('../../stores/dialogStore.js').then((m) => m.openDialog('symbol-library'));

  return (
    <section class="count-tally" classList={{ 'tally-left': toolStripSide() === 'left' }} aria-label={t('tally.title')}>
      <header class="count-tally-head">
        <span class="count-tally-title">{t('tally.title')}</span>
        <div class="field-segments count-tally-scope" role="radiogroup">
          <button type="button" role="radio" aria-checked={scope() === 'page'} classList={{ on: scope() === 'page' }} onClick={() => setScope('page')}>{t('tally.page')}</button>
          <button type="button" role="radio" aria-checked={scope() === 'all'} classList={{ on: scope() === 'all' }} onClick={() => setScope('all')}>{t('tally.all')}</button>
        </div>
        <button type="button" class="count-tally-close" aria-label={t('close')} onClick={() => setTallyOpen(false)}>×</button>
      </header>
      <div class="count-tally-rows">
        <Show when={rows().length} fallback={<p class="count-tally-empty">{t('tally.empty')}</p>}>
          <For each={rows()}>{(row) => (
            <div class="count-tally-row" classList={{ active: counting(row.id) }} data-category={row.id}>
              <span class="count-tally-mark">
                <Show when={row.markerStyle === 'symbol' && getCountSymbol(row.symbolId)} fallback={<span class="count-tally-dot" style={{ background: row.color }} />}>
                  <CountSymbolPreview symbolId={row.symbolId} color={row.color} size={30} />
                </Show>
              </span>
              <span class="count-tally-name">{row.name}</span>
              <button type="button" class="count-tally-btn" aria-label={t('tally.minus', { name: row.name })} disabled={!row.last} onClick={() => minus(row)}>−</button>
              <span class="count-tally-n" aria-live="polite">{row.count}</span>
              <button type="button" class="count-tally-btn plus" aria-label={t('tally.plus', { name: row.name })} onClick={() => plus(row)}>+</button>
            </div>
          )}</For>
        </Show>
      </div>
      <footer class="count-tally-foot">
        <button type="button" class="pref-btn" onClick={library}>{t('tally.addSymbol')}</button>
        <span class="count-tally-total">{t('tally.total')} <strong>{total()}</strong></span>
      </footer>
    </section>
  );
}
