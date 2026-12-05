import { Show, For, createMemo, createSignal } from 'solid-js';
import { panelMode, selectionRev, panelTargets } from '../../stores/propertiesStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { getActiveDocument } from '../../../core/state.js';
import { commitAnnotationMutation } from '../../../annotations/mutations.js';
import { ARROW_STYLES } from '../../../annotations/photo-callout.js';
import CollapsibleSection from './CollapsibleSection.jsx';

/**
 * Properties ▸ Photo callout: the leader on or off, its arrowhead and the
 * caption strip. The border colour and width are in Appearance.
 */
export default function PhotoCalloutSection() {
  const { t } = useTranslation('properties');
  const [rev, setRev] = createSignal(0);
  const ann = createMemo(() => {
    selectionRev();
    if (panelMode() !== 'annotation') return null;
    const [target] = panelTargets();
    return target?.type === 'photoCallout' ? target : null;
  });
  const val = (k, d) => { rev(); const a = ann(); return a && a[k] !== undefined ? a[k] : d; };
  const set = (k, v) => {
    const a = ann();
    if (!a || a.locked) return;
    commitAnnotationMutation(a, (x) => { x[k] = v; });
    setRev(rev() + 1);
    import('../../../annotations/rendering.js').then((m) => {
      if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
    });
  };

  return (
    <Show when={ann()}>
      <CollapsibleSection title={t('photoCallout.title')} name="photoCallout" id="prop-photocallout-section">
        <div class="property-group">
          <label for="prop-pc-leader">{t('photoCallout.leader')}</label>
          <input type="checkbox" id="prop-pc-leader" checked={val('leader', true) !== false}
            onChange={(e) => set('leader', e.target.checked)} />
        </div>
        <div class="property-group">
          <label for="prop-pc-arrow">{t('photoCallout.arrowStyle')}</label>
          <select id="prop-pc-arrow" value={val('arrowStyle', 'arrow')} disabled={val('leader', true) === false}
            onChange={(e) => set('arrowStyle', e.target.value)}>
            <For each={ARROW_STYLES}>{(s) => <option value={s}>{t(`photoCallout.arrow.${s}`)}</option>}</For>
          </select>
        </div>
        <div class="property-group">
          <label for="prop-pc-caption">{t('photoCallout.caption')}</label>
          <input type="checkbox" id="prop-pc-caption" checked={val('caption', true) !== false}
            onChange={(e) => set('caption', e.target.checked)} />
        </div>
      </CollapsibleSection>
    </Show>
  );
}
