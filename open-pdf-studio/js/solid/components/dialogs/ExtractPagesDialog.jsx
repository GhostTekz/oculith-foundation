import { createMemo, onMount, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { isMobile } from '../../../core/platform.js';
import { getActiveDocument } from '../../../core/state.js';
import { extractPages } from '../../../pdf/page-manager.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { createExtractForm } from './extract-pages.js';

export default function ExtractPagesDialog(props) {
  const { t } = useTranslation('dialogs');
  const { t: tCommon } = useTranslation('common');
  const { currentPage, totalPages } = props.data;
  const { pageRange, changeRange, pagesAndMarkupsOnly, changeCopyMode,
    deleteAfter, setDeleteAfter, busy, error, selection, save } =
    createExtractForm(props.data, getActiveDocument, extractPages);
  const errorMessage = () => {
    const issue = error();
    if (!issue) return '';
    if (issue.code === 'save') return issue.message || t('extractPages.failedWrite');
    if (issue.code === 'changed') return t('extractPages.changed');
    return t(`setScale.range.${issue.code}`, { count: totalPages });
  };
  const preview = createMemo(selection);
  let field, copyMode, submit;

  const focusRange = () => {
    if (!field?.isConnected) return;
    if (isMobile()) return submit.focus();
    field.focus();
    field.select();
  };
  onMount(() => queueMicrotask(focusRange));

  const close = () => {
    if (!busy()) closeDialog('extract-pages');
  };

  const handleExtract = async (event) => {
    event.preventDefault();
    if (busy()) return;
    const saved = await save();
    if (!field.isConnected) return;
    if (saved) close();
    else if (error()?.suggestCopy) copyMode.focus();
    else focusRange();
  };

  const footer = (
    <>
      <div role="status">{busy() ? t('extractPages.saving') : ''}</div>
      <div class="extract-pages-footer-right">
        <button ref={submit} type="submit" form="extract-pages-form" class="pref-btn pref-btn-primary" disabled={busy()}>
          {tCommon('extract')}
        </button>
        <button type="button" class="pref-btn pref-btn-secondary" disabled={busy()} onClick={close}>{tCommon('cancel')}</button>
      </div>
    </>
  );

  return (
    <Dialog
      title={t('extractPages.title')}
      overlayClass="extract-pages-overlay"
      dialogClass="extract-pages-dialog page-copy-dialog"
      headerClass="extract-pages-header"
      bodyClass="extract-pages-content"
      footerClass="extract-pages-footer"
      onClose={close}
      footer={footer}
    >
      <form id="extract-pages-form" class="extract-pages-form" onSubmit={handleExtract} aria-busy={busy()}>
        <div>{t('extractPages.description')}</div>
        <div class="extract-pages-row">
          <label for="extract-pages-range" class="extract-pages-label">{t('extractPages.pageRange')}</label>
          <input
            ref={field}
            id="extract-pages-range"
            type="text"
            class="extract-pages-input-wide"
            placeholder={t('extractPages.placeholder')}
            value={pageRange()}
            autocomplete="off"
            spellcheck={false}
            disabled={busy()}
            aria-invalid={!!error() && !!preview().error}
            aria-describedby="extract-pages-summary extract-pages-error"
            onInput={(e) => changeRange(e.currentTarget.value)}
          />
          <button type="button" class="pref-btn" disabled={busy() || !currentPage}
            onClick={() => { changeRange(String(currentPage)); focusRange(); }}>
            {t('extractPages.currentPage', { page: currentPage })}
          </button>
        </div>
        <div id="extract-pages-summary" class="extract-pages-info">
          {t('extractPages.selection', { selected: preview().pages?.length || 0, total: totalPages })}
        </div>
        <div>
          <label class="extract-pages-checkbox-label">
            <input
              ref={copyMode}
              id="extract-pages-only"
              type="checkbox"
              disabled={busy()}
              checked={pagesAndMarkupsOnly()}
              aria-describedby="extract-pages-only-hint"
              onChange={(e) => changeCopyMode(e.currentTarget.checked)}
            /> {t('extractPages.pagesAndMarkupsOnly')}
          </label>
          <div id="extract-pages-only-hint">{t('extractPages.copyHint')}</div>
        </div>
        <Show when={totalPages > 1}>
          <label class="extract-pages-checkbox-label">
            <input
              type="checkbox"
              disabled={busy() || !preview().canDelete}
              checked={deleteAfter() && preview().canDelete}
              onChange={(e) => setDeleteAfter(e.currentTarget.checked)}
            /> {t('extractPages.deleteAfterExtraction')}
          </label>
        </Show>
        <Show when={error()}>
          <div id="extract-pages-error" role="alert">
            {errorMessage()}
            <Show when={error()?.suggestCopy}>
              <div>{t('extractPages.copySuggestion')}</div>
            </Show>
          </div>
        </Show>
      </form>
    </Dialog>
  );
}
