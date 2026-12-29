// What a search found, under the find bar and in the Search panel: how far
// it is, every hit with its sheet and the words around it, and the pages
// that could not be searched. A click goes to that hit.
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import { getActiveDocument, state } from '../../core/state.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { resultGroups, resultsOpen, setResultsOpen, currentResult, progress } from '../stores/findBarStore.js';
import { sheetNamerOf } from '../stores/sheetIndexStore.js';

// Rows drawn at first and per "Show more": a letter can have a hundred
// thousand hits, and every row is laid out.
const ROWS = 400;

const bar = () => import('../../search/find-bar.js');

export default function FindResults(props) {
  const { t } = useTranslation('statusbar');
  const { t: tType } = useTranslation('properties');
  const [limit, setLimit] = createSignal(ROWS);
  const [unreadOpen, setUnreadOpen] = createSignal(false);
  createEffect(on(() => state.search.query, () => { setLimit(ROWS); setUnreadOpen(false); }, { defer: true }));

  const count = () => resultGroups().reduce((sum, g) => sum + g.totaal, 0);
  // The groups the row limit reaches; a group keeps its identity while its
  // hits stay the same (find-bar.js).
  const groups = createMemo(() => {
    let left = limit();
    const shown = [];
    for (const g of resultGroups()) {
      if (left <= 0) break;
      shown.push(g);
      left -= g.totaal;
    }
    return shown;
  });
  // Rows of a group above the limit, for a group that alone passes it.
  const rowsOf = (g) => {
    let before = 0;
    for (const other of groups()) {
      if (other === g) break;
      before += other.totaal;
    }
    return g.treffers.slice(0, Math.max(0, limit() - before));
  };

  const namer = () => sheetNamerOf(getActiveDocument());
  const sheet = (page) => {
    const parts = namer()?.parts(page);
    return [parts?.number, parts?.title].filter(Boolean).join(' ');
  };

  const status = () => {
    const p = progress();
    if (!p || p.done) return '';
    if (p.searched < p.total) return t('searchProgress', { done: p.searched, total: p.total });
    return p.markups ? t('searchMarkupsProgress', { done: p.markups.read, total: p.markups.total }) : '';
  };
  const share = () => {
    const p = progress();
    if (!p) return 0;
    return p.searched < p.total ? p.searched / p.total : (p.markups ? p.markups.read / p.markups.total : 1);
  };
  const unread = () => progress()?.unread || [];

  let list;
  createEffect(() => {
    if (!currentResult() || !resultsOpen()) return;
    // The hit the arrows went to stays in sight, without scrolling the page.
    requestAnimationFrame(() => {
      const row = list?.querySelector('.find-hit.current');
      if (!row) return;
      const r = row.getBoundingClientRect();
      const l = list.getBoundingClientRect();
      if (r.top < l.top) list.scrollTop -= l.top - r.top + 24;
      else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom + 8;
    });
  });

  return (
    <div class="find-results" classList={{ 'is-sized': props.sized && resultsOpen() }}>
      <Show when={status()}>
        <div class="find-progress" role="status">
          <span>{status()}</span>
          <div class="find-progress-track"><div style={{ width: `${Math.round(share() * 100)}%` }} /></div>
        </div>
      </Show>
      <Show when={count() > 0}>
        <button type="button" class="find-results-header" aria-expanded={resultsOpen()}
          onClick={() => setResultsOpen(!resultsOpen())}>
          <span class="find-results-caret">{resultsOpen() ? '▾' : '▸'}</span>
          {t('searchResultsTitle', { count: count() })}
        </button>
        <Show when={resultsOpen()}>
          <div class="find-results-list" ref={list}>
            <For each={groups()}>{(g) => (
              <div class="find-group" data-page={g.pagina} data-count={g.totaal} data-annotations={g.annotaties}>
                <div class="find-group-head">
                  <Show when={sheet(g.pagina)}><strong>{sheet(g.pagina)}</strong></Show>
                  <span class="find-results-page">{t('searchResultPage', { page: g.pagina })}</span>
                  <span class="find-results-count">
                    {g.totaal === 1 ? t('searchHitsOne') : t('searchHitsMany', { count: g.totaal })}
                  </span>
                </div>
                <For each={rowsOf(g)}>{(hit) => {
                  const words = hit.context;
                  return (
                    <button type="button" class="find-hit" classList={{ current: currentResult() === hit }}
                      title={`${words.before}${words.match}${words.after}`}
                      onClick={() => bar().then((m) => m.goToResult(hit))}>
                      <Show when={hit.annotationType}>
                        <span class="find-results-kinds">{tType(`types.${hit.annotationType}`, hit.annotationType)}</span>
                      </Show>
                      <span class="find-hit-words"><bdi>{words.before}<mark>{words.match}</mark>{words.after}</bdi></span>
                    </button>
                  );
                }}</For>
              </div>
            )}</For>
            <Show when={count() > limit()}>
              <button type="button" class="find-more" onClick={() => setLimit(limit() + ROWS)}>{t('searchShowMore')}</button>
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={unread().length > 0}>
        <button type="button" class="find-results-header find-unread-header" aria-expanded={unreadOpen()}
          onClick={() => setUnreadOpen(!unreadOpen())}>
          <span class="find-results-caret">{unreadOpen() ? '▾' : '▸'}</span>
          {t('searchUnread', { count: unread().length })}
        </button>
        <Show when={unreadOpen()}>
          <div class="find-unread-list">
            <For each={unread().slice(0, ROWS)}>{(u) => (
              <button type="button" class="find-hit" data-page={u.page} onClick={() => bar().then((m) => m.goToUnreadPage(u.page))}>
                <span>{sheet(u.page) || t('searchResultPage', { page: u.page })}</span>
                <span class="find-results-kinds">{t(u.reason === 'empty' ? 'searchNoText' : 'searchReadFailed')}</span>
              </button>
            )}</For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
