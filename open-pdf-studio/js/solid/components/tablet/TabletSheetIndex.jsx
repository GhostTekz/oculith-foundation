// The sheet index on a tablet: every sheet of the drawing on screen as a
// row with its sheet number and title ("Page 37" when it has neither), one
// tap from the bottom bar's sheet chip. Decisions: sets/sheet-index.js.
//
// - It opens over the drawing and closes itself when a sheet is chosen: a
//   panel on the side away from the tool strip in a window 840 dp and wider,
//   a sheet rising from the bottom bar in a narrower one. The wide window's
//   pin keeps it open beside the drawing (it then pushes the page aside, as
//   the Markups pane does).
// - A search box filters as you type: digits are a page number first, text
//   matches the sheet number or title as Go to Sheet does. Enter goes to the
//   first row.
// - Rows are grouped by discipline when the sheet numbers allow it; a tap on
//   a group heading folds it.
// - The sheet on screen is marked and brought into view when the index opens.
// - The last sheets jumped to or from are chips above the list.
// - Only the rows in view exist, so a set of hundreds of sheets opens and
//   filters as fast as a short one. Nothing reads a page's content, and
//   nothing here changes the document.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, untrack } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { state } from '../../../core/state.js';
import { paneDock } from '../../../core/window-class.js';
import { windowWidth, windowHeight } from '../../stores/windowClassStore.js';
import { gloveMode, toolStripSide, uiTextScale } from '../../stores/tabletStore.js';
import { middleEllipsis } from '../../../ui/panels/tablet-markups-model.js';
import { compareActive, compareFocused } from '../../../compare/compare-store.js';
import {
  sheetIndexOpen, sheetIndexPinned, toggleSheetIndex, setSheetIndexPinned, sheetNamerOf, recentsOf,
} from '../../stores/sheetIndexStore.js';
import {
  indexRows, groupSheets, filterSheets, rowMetrics, layoutItems, layoutRows, windowOf, leadingHeader, scrollTopFor,
  currentRecents, isNamed, OTHER_GROUP,
} from '../../../sets/sheet-index.js';

const [query, setQuery] = createSignal('');
const [collapsed, setCollapsed] = createSignal(new Set());

const dock = () => (paneDock(windowWidth()) === 'side' ? 'side' : 'bottom');
/** Docked beside the drawing: pinned, in a window wide enough for a side pane. */
const docked = () => dock() === 'side' && sheetIndexPinned();

const ICON = {
  search: lucide('search'),
  close: lucide('x'),
  pin: lucide('pin'),
  unpin: lucide('pin-off'),
  open: lucide('chevron-down'),
  folded: lucide('chevron-right'),
  recent: lucide('history'),
};

export default function TabletSheetIndex(props) {
  const { t } = useTranslation('common');
  const doc = () => state.documents[state.activeDocumentIndex];
  const hasPdf = () => !!doc()?.pdfDoc;
  const page = () => doc()?.currentPage || 1;
  const numPages = () => doc()?.pdfDoc?.numPages || 0;
  // A comparison in front has its own view: the index of the drawing behind it waits.
  // (A memo: what follows runs when this changes, not on every resize.)
  const shown = createMemo(() => sheetIndexOpen() && hasPdf() && !(compareActive() && compareFocused())
    && (props.slot === 'side' ? docked() : !docked()));

  const metrics = createMemo(() => rowMetrics({ glove: !!gloveMode(), textScale: uiTextScale() }));
  const rows = createMemo(() => (shown() ? indexRows(numPages(), sheetNamerOf(doc())?.parts) : []));
  const grouping = createMemo(() => groupSheets(rows()));
  const hits = createMemo(() => filterSheets(rows(), query()));
  const layout = createMemo(() => (hits()
    ? layoutRows(hits(), { row: metrics().row })
    : layoutItems(grouping().groups, { grouped: grouping().grouped, collapsed: collapsed(), ...metrics() })));
  const recents = createMemo(() => (shown() && !hits() ? currentRecents(recentsOf(doc()), rows(), page()) : []));

  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewHeight, setViewHeight] = createSignal(480);
  const [paneWidth, setPaneWidth] = createSignal(360);
  const visible = createMemo(() => {
    const { start, end } = windowOf(layout().items, scrollTop(), viewHeight());
    return layout().items.slice(start, end);
  });
  const sticky = createMemo(() => (!hits() && grouping().grouped && scrollTop() > 0 ? leadingHeader(layout().items, scrollTop()) : null));

  // Over the drawing: from under the top rows down to the bottom bar.
  const [top, setTop] = createSignal(0);
  createEffect(() => {
    if (!shown() || props.slot === 'side') return;
    windowWidth(); windowHeight();
    const content = document.querySelector('.desktop-workspace > .content');
    setTop(Math.max(0, Math.round(content?.getBoundingClientRect().top || 0)));
  });

  let listEl = null;
  let ro = null;
  // Until the operator scrolls, the list keeps the sheet on screen in view
  // (the names arrive a moment after the list, and regroup it).
  let follow = true;
  let placedAt = -1;
  const place = () => {
    if (!listEl) return;
    const y = scrollTopFor(layout().items, page(), listEl.clientHeight || viewHeight(), layout().height);
    if (y == null) return;
    listEl.scrollTop = y;
    // Where the list really went (it cannot scroll past its end).
    placedAt = listEl.scrollTop;
    setScrollTop(placedAt);
  };
  const bindList = (el) => {
    ro?.disconnect();
    listEl = el;
    if (!el) return;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        setViewHeight(el.clientHeight || 480);
        setPaneWidth(el.clientWidth || 360);
        if (follow) place();
      });
      ro.observe(el);
    }
    queueMicrotask(() => { setViewHeight(el.clientHeight || 480); setPaneWidth(el.clientWidth || 360); place(); });
  };
  onCleanup(() => ro?.disconnect());
  const onScroll = (e) => {
    const y = e.currentTarget.scrollTop;
    if (Math.abs(y - placedAt) > 2) follow = false;
    setScrollTop(y);
  };

  // Opening: nothing typed, the group of the sheet on screen unfolded, that sheet in view.
  createEffect(on(shown, (now) => {
    if (!now) return;
    follow = true;
    setQuery('');
    const here = untrack(() => grouping().groups.find((g) => g.rows.some((r) => r.page === page())));
    if (here && untrack(collapsed).has(here.key)) setCollapsed((prev) => { const n = new Set(prev); n.delete(here.key); return n; });
  }));
  // The list as laid out changed (the names were read, a search was cleared).
  createEffect(on(layout, () => { if (shown() && follow) queueMicrotask(place); }, { defer: true }));
  // Another sheet came on screen while the index stays open: keep its row in view.
  createEffect(on(page, (p) => {
    if (!shown() || !listEl || hits()) return;
    const item = layout().items.find((it) => it.type === 'sheet' && it.row.page === p);
    if (!item) return;
    const at = listEl.scrollTop;
    const head = sticky() ? metrics().header : 0;
    if (item.top < at + head || item.top + item.height > at + listEl.clientHeight) { follow = true; place(); }
  }, { defer: true }));
  // Another drawing: its own list, from the top of the search.
  createEffect(on(() => doc()?.pdfDoc, () => { setQuery(''); setCollapsed(new Set()); follow = true; }, { defer: true }));

  const close = () => toggleSheetIndex(false);
  const go = async (target) => {
    const d = doc();
    if (!d?.pdfDoc || !(target >= 1)) return;
    // Chosen: the index gives the drawing back, unless it is pinned beside it.
    if (!docked()) close();
    else if (query()) { follow = true; setQuery(''); }
    if (target === d.currentPage) return;
    const { goToPage } = await import('../../../pdf/renderer.js');
    await goToPage(target);
  };
  const toggleGroup = (key) => {
    follow = false;
    setCollapsed((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  };
  const onSearchKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = hits()?.[0];
      if (first) { e.currentTarget.blur(); go(first.page); }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (query()) setQuery(''); else if (!docked()) close();
    }
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' || docked()) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  const pageN = (p) => t('sheetIndex.pageN', { page: p });
  const groupLabel = (g) => {
    if (g.key === OTHER_GROUP) return t('sheetIndex.otherGroup');
    return g.known ? t('sheetIndex.groupNamed', { letter: g.letter, name: t(`sheetIndex.discipline.${g.letter}`) }) : g.letter;
  };
  // Characters of a title that fit one line of the pane (0.875rem text).
  const titleChars = () => Math.max(16, Math.floor((paneWidth() - 96) / (7.4 * uiTextScale())));
  const rowSpeech = (r) => [r.number, r.title, isNamed(r) ? pageN(r.page) : ''].filter(Boolean).join(', ') || pageN(r.page);
  const chipText = (r) => r.number || r.title || pageN(r.page);

  const Header = (p) => (
    <button type="button" class="tsi-group" classList={{ 'tsi-group-sticky': !!p.sticky }} data-group={p.item.group.key}
      aria-expanded={String(!p.item.collapsed)} aria-hidden={p.sticky ? 'true' : undefined} tabindex={p.sticky ? -1 : undefined}
      style={p.sticky ? { height: `${p.item.height}px`, 'margin-bottom': `-${p.item.height}px` }
        : { height: `${p.item.height}px`, transform: `translateY(${p.item.top}px)` }}
      onClick={() => toggleGroup(p.item.group.key)}>
      <span class="tsi-group-fold" innerHTML={p.item.collapsed ? ICON.folded : ICON.open} aria-hidden="true" />
      <span class="tsi-group-name">{groupLabel(p.item.group)}</span>
      <span class="tsi-group-count">{p.item.count}</span>
    </button>
  );

  return (
    <Show when={shown()}>
      <Show when={props.slot !== 'side'}>
        <div class="tsi-scrim" role="presentation" onClick={close} />
      </Show>
      <section class={`tsi-pane tsi-${props.slot === 'side' ? 'docked' : dock() === 'side' ? 'over' : 'sheet'}`} id="tablet-sheet-index"
        role={props.slot === 'side' ? 'complementary' : 'dialog'} aria-label={t('sheetIndex.title')}
        data-pinned={String(props.slot === 'side')} data-dock={dock()} data-side={toolStripSide()} data-grouped={String(grouping().grouped)}
        style={props.slot === 'side' ? undefined : { '--tsi-top': `${top()}px` }} onKeyDown={onKey}>
        <header class="tsi-header">
          <span class="tsi-heading">{t('sheetIndex.title')}<span class="tsi-count">{hits() ? hits().length : numPages()}</span></span>
          <span class="tsi-spacer" />
          <Show when={dock() === 'side'}>
            <button type="button" class="tsi-btn" id="tsi-pin" classList={{ on: sheetIndexPinned() }}
              aria-pressed={String(sheetIndexPinned())} aria-label={t(sheetIndexPinned() ? 'sheetIndex.unpin' : 'sheetIndex.pin')}
              data-tip={t(sheetIndexPinned() ? 'sheetIndex.unpin' : 'sheetIndex.pin')}
              onClick={() => setSheetIndexPinned(!sheetIndexPinned())} innerHTML={sheetIndexPinned() ? ICON.unpin : ICON.pin} />
          </Show>
          <button type="button" class="tsi-btn" id="tsi-close" aria-label={t('close')} data-tip={t('close')} onClick={close} innerHTML={ICON.close} />
        </header>
        <div class="tsi-search">
          <span innerHTML={ICON.search} aria-hidden="true" />
          <input type="search" id="tsi-search" inputmode="search" enterkeyhint="go" spellcheck={false} autocomplete="off" autocapitalize="characters"
            placeholder={t('sheetIndex.searchHint')} aria-label={t('sheetIndex.search')} value={query()}
            onInput={(e) => { follow = !e.currentTarget.value; setQuery(e.currentTarget.value); if (listEl) { listEl.scrollTop = 0; setScrollTop(0); } }}
            onKeyDown={onSearchKey} />
          <Show when={query()}>
            <button type="button" class="tsi-btn" id="tsi-search-clear" aria-label={t('sheetIndex.clearSearch')}
              onClick={() => { follow = true; setQuery(''); }} innerHTML={ICON.close} />
          </Show>
        </div>
        <Show when={recents().length}>
          <div class="tsi-recents" id="tsi-recents" role="group" aria-label={t('sheetIndex.recent')}>
            <span class="tsi-recents-label"><span innerHTML={ICON.recent} aria-hidden="true" />{t('sheetIndex.recent')}</span>
            <For each={recents()}>{(r) => (
              <button type="button" class="tsi-recent" data-page={r.page} aria-label={rowSpeech(r)} onClick={() => go(r.page)}>
                <span class="tsi-pill">{chipText(r)}</span>
              </button>
            )}</For>
          </div>
        </Show>
        <div class="tsi-list" id="tsi-list" role="listbox" aria-label={t('sheetIndex.title')} ref={bindList} onScroll={onScroll}>
          <Show when={sticky()}><Header item={sticky()} sticky /></Show>
          <Show when={layout().items.length} fallback={<div class="tsi-empty">{t('sheetIndex.empty')}</div>}>
            <div class="tsi-rows" style={{ height: `${layout().height}px` }}>
              <For each={visible()}>{(item) => (item.type === 'header' ? <Header item={item} /> : (
                <button type="button" class="tsi-row" role="option" data-page={item.row.page}
                  classList={{ current: item.row.page === page(), unnamed: !isNamed(item.row) }}
                  aria-selected={String(item.row.page === page())} aria-current={item.row.page === page() ? 'page' : undefined}
                  aria-label={rowSpeech(item.row)} aria-posinset={item.row.page} aria-setsize={numPages()}
                  style={{ height: `${item.height}px`, transform: `translateY(${item.top}px)` }}
                  onClick={() => go(item.row.page)}>
                  <span class="tsi-row-text">
                    <span class="tsi-number">{item.row.number || (item.row.title ? '' : pageN(item.row.page))}</span>
                    <Show when={item.row.title}>
                      <span class="tsi-title" title={item.row.title}>{middleEllipsis(item.row.title, titleChars())}</span>
                    </Show>
                  </span>
                  <Show when={isNamed(item.row)}><span class="tsi-page">{t('sheetIndex.pageShort', { page: item.row.page })}</span></Show>
                </button>
              ))}</For>
            </div>
          </Show>
        </div>
      </section>
    </Show>
  );
}
