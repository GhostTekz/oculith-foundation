// Search panel (the external editor Alt+1): a search field that drives the existing find bar
// (search/find-bar.js) and lists what it found (FindResults.jsx).
// Below it: Visual Search (VisualSearchSection.jsx).
import { state } from '../../../core/state.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import FindResults from '../FindResults.jsx';
import VisualSearchSection from './VisualSearchSection.jsx';

export default function SearchPanel() {
  const { t } = useTranslation('common');
  const run = (value) => import('../../../search/find-bar.js').then((m) => {
    m.openFindBar();
    m.handleSearchInput(value);
  });
  return (
    <div class="ws-search-panel">
      <form class="ws-search-form" onSubmit={(e) => {
        e.preventDefault();
        run(e.currentTarget.elements.query.value);
      }}>
        <input name="query" type="search" placeholder={t('panelHost.searchPlaceholder')}
          aria-label={t('search')} value={state.search?.query || ''} />
        <button type="submit">{t('panelHost.searchRun')}</button>
      </form>
      <div class="ws-search-results"><FindResults /></div>
      <VisualSearchSection />
    </div>
  );
}
