import { state } from '../../core/state.js';
import { createEffect, createSignal, Show } from 'solid-js';
import {
  visible, focusRequest, resultsText, messageText, notFound, navDisabled, searching,
  searchInText, searchInAnnotations, resultGroups, resultsOpen, sourcesOff,
  listSize, setListSize, progress,
} from '../stores/findBarStore.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import FindResults from './FindResults.jsx';

// The smallest size the list can be dragged to (CSS px).
const MIN_SIZE = { width: 300, height: 120 };

export default function FindBar() {
  const { t } = useTranslation('statusbar');
  let inputRef;
  let barRef;

  // The bar hangs from the top right of the drawing area: its list grows from
  // the corner opposite, by pointer or with the arrow keys.
  const listed = () => resultsOpen() && resultGroups().length > 0;
  const sizeStyle = () => {
    const size = listSize();
    return size && listed() ? { '--find-width': `${size.width}px`, '--find-height': `${size.height}px` } : {};
  };
  let drag = null;
  const sizeNow = () => {
    const list = barRef.querySelector('.find-results.is-sized');
    return { width: barRef.offsetWidth, height: list.offsetHeight };
  };
  const resizeTo = ({ width, height }) => {
    const room = barRef.offsetParent?.getBoundingClientRect();
    const top = barRef.querySelector('.find-results').getBoundingClientRect().top;
    const size = {
      width: Math.max(MIN_SIZE.width, Math.min(width, (room?.width || window.innerWidth) - 24)),
      height: Math.max(MIN_SIZE.height, Math.min(height, (room?.bottom || window.innerHeight) - top - 16)),
    };
    setListSize(size);
    return size;
  };
  const keepSize = () => import('../../search/find-bar.js').then((m) => m.saveListSize(listSize()));
  const outward = () => (getComputedStyle(barRef).direction === 'rtl' ? 1 : -1);
  const sizeDown = (e) => {
    if (e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ...sizeNow() };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };
  const sizeMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    resizeTo({ width: drag.width + outward() * (e.clientX - drag.x), height: drag.height + e.clientY - drag.y });
  };
  const sizeUp = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (listSize()) keepSize();
  };
  const sizeKey = (e) => {
    const step = { ArrowLeft: [-20 * outward(), 0], ArrowRight: [20 * outward(), 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
    if (!step) return;
    e.preventDefault();
    const { width, height } = sizeNow();
    resizeTo({ width: width + step[0], height: height + step[1] });
    keepSize();
  };

  const wisselBron = (welke) => {
    const bronnen = { tekst: searchInText(), annotaties: searchInAnnotations() };
    bronnen[welke] = !bronnen[welke];
    import('../../search/find-bar.js').then(m => m.onSourcesChange(bronnen));
  };

  const [matchCase, setMatchCase] = createSignal(false);
  const [wholeWord, setWholeWord] = createSignal(false);
  const [highlightAll, setHighlightAll] = createSignal(true);

  // Focus and select the field when the bar opens, and on every Ctrl+F while
  // it is open (the keyboard may be on the drawing by then).
  createEffect(() => {
    focusRequest();
    if (visible()) {
      setTimeout(() => {
        inputRef?.focus();
        inputRef?.select();
      }, 0);
    }
  });

  const handleClose = () => {
    import('../../search/find-bar.js').then(m => m.closeFindBar());
  };

  const handleInput = (e) => {
    import('../../search/find-bar.js').then(m => m.handleSearchInput(e.target.value));
  };

  const handleKeyDown = (e) => {
    switch (e.key) {
      case 'Enter':
        e.preventDefault();
        if (e.shiftKey) {
          import('../../search/find-bar.js').then(m => m.onFindPrevious());
        } else {
          import('../../search/find-bar.js').then(m => m.onFindNext());
        }
        break;
      case 'Escape':
        e.preventDefault();
        handleClose();
        break;
    }
  };

  const handlePrev = () => {
    import('../../search/find-bar.js').then(m => m.onFindPrevious());
  };

  const handleNext = () => {
    import('../../search/find-bar.js').then(m => m.onFindNext());
  };

  const fireOptionsChange = (mc, ww) => {
    import('../../search/find-bar.js').then(m => m.onOptionsChange({
      matchCase: mc,
      wholeWord: ww,
    }));
  };

  const toggleMatchCase = () => {
    const v = !matchCase();
    setMatchCase(v);
    fireOptionsChange(v, wholeWord());
  };

  const toggleWholeWord = () => {
    const v = !wholeWord();
    setWholeWord(v);
    fireOptionsChange(matchCase(), v);
  };

  const toggleHighlightAll = () => {
    const v = !highlightAll();
    setHighlightAll(v);
    import('../../search/find-bar.js').then(m => m.onHighlightChange(v));
  };

  return (
    <div class="find-bar" classList={{ visible: visible(), 'has-list': listed() }} style={sizeStyle()} ref={barRef}>
      <div class="find-rows">
        {/* Row 1: Find */}
        <div class="find-row">
          {/* Search input with inline count */}
          <div class="find-input-wrapper" classList={{ 'not-found': notFound() }}>
            <input
              class="find-input"
              placeholder={t('findPlaceholder')}
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              ref={inputRef}
              value={state.search.query}
              onInput={handleInput}
              onKeyDown={handleKeyDown}
            />
            <span class="find-count-inline" dir="ltr" classList={{ 'is-searching': searching() }}>
              {resultsText()}
            </span>
          </div>

          {/* Nav buttons */}
          <button class="find-btn" title={t('previousShiftEnter')} disabled={navDisabled()} onClick={handlePrev}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M11 13L5.5 8 11 3"/>
            </svg>
          </button>
          <button class="find-btn" title={t('nextEnter')} disabled={navDisabled()} onClick={handleNext}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M5 3l5.5 5L5 13"/>
            </svg>
          </button>

          <div class="find-separator" />

          {/* Toggle buttons (icon-only) */}
          <button
            class="find-toggle-btn"
            classList={{ active: matchCase() }}
            title={t('matchCase')}
            onClick={toggleMatchCase}
          >Aa</button>

          <button
            class="find-toggle-btn"
            classList={{ active: wholeWord() }}
            title={t('wholeWords')}
            onClick={toggleWholeWord}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
              <path d="M1 3h2v1H2v8h1v1H1V3zm12 0h2v10h-2v-1h1V4h-1V3zM5.2 11L4.5 9H7l-.7 2h1.1l2-6H8.2l.5-1h2.7l-.5 1H9.8l-2 6H5.2zM5.1 8l.7-2.2L6.5 8H5.1z"/>
            </svg>
          </button>

          <button
            class="find-toggle-btn"
            classList={{ active: highlightAll() }}
            title={t('highlightAll')}
            onClick={toggleHighlightAll}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
              <path d="M11.3 1.3l3.4 3.4c.4.4.4 1 0 1.4L7.4 13.4c-.2.2-.4.3-.7.3H3.3c-.5 0-1-.4-1-1V9.3c0-.3.1-.5.3-.7L9.9 1.3c.4-.4 1-.4 1.4 0zM4.3 9.7v2h2l6.3-6.3-2-2-6.3 6.3z"/>
            </svg>
          </button>

          {/* Close */}
          <button class="find-close-btn" title={t('closeEsc')} onClick={handleClose}>
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M3 3l10 10M13 3L3 13"/>
            </svg>
          </button>
        </div>

        {/* Rij 2: zoekbronnen */}
        <div class="find-row find-sources">
          <label class="find-check">
            <input type="checkbox" checked={searchInText()} onChange={() => wisselBron('tekst')} />
            {t('searchInText')}
          </label>
          <label class="find-check">
            <input type="checkbox" checked={searchInAnnotations()} onChange={() => wisselBron('annotaties')} />
            {t('searchInAnnotations')}
          </label>
          <Show when={sourcesOff()}>
            <span class="find-sources-hint">{t('searchNoSources')}</span>
          </Show>
        </div>

        {/* Rij 3: voortgang en treffers */}
        <Show when={resultGroups().length > 0 || (searching() && progress()) || progress()?.unread.length > 0}>
          <FindResults sized />
        </Show>
      </div>

      {/* Not found message */}
      {notFound() && <span class="find-message">{messageText()}</span>}
      <Show when={listed()}>
        <button type="button" class="find-size-grip" title={t('searchResize')} aria-label={t('searchResize')}
          onPointerDown={sizeDown} onPointerMove={sizeMove} onPointerUp={sizeUp} onPointerCancel={sizeUp} onKeyDown={sizeKey}>
          <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2">
            <path d="M1 3l8 8M1 7l4 4"/>
          </svg>
        </button>
      </Show>
    </div>
  );
}
