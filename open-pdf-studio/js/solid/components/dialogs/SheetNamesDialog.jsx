import { createMemo, createSignal, For, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { getActiveDocument } from '../../../core/state.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { reviewFlags } from '../../../sets/sheet-names.js';
import { canKeepNamesInFile } from '../../../sets/sheet-names-app.js';
import { applyReview, endNamingSession, markOtherLayout, nameFromTitleBlock } from '../../../sets/sheet-naming-flow.js';

const NAME = 'sheet-names';
const FLAG_KEYS = { noText: 'flagNoText', layout: 'flagLayout', unread: 'flagUnread', empty: 'flagEmpty',
  duplicate: 'flagDuplicate', edge: 'flagEdge', mixed: 'flagMixed' };

/**
 * The review list of "name the sheets" (sets/sheet-naming-flow.js): every
 * page with its sheet number and title, as read from the title block or as
 * the drawing has them now. A row that is empty, duplicated or doubtful says
 * so; any row can be typed over. Nothing is kept before Apply: then the
 * names go into the PDF (one undo step) or stay on this tablet.
 *
 * props.data.session: { doc, rows, templates } of the flow.
 */
export default function SheetNamesDialog(props) {
  const { t } = useTranslation('common');
  const session = props.data?.session || null;
  const doc = session?.doc || getActiveDocument();
  const [rows, setRows] = createStore((session?.rows || []).map((row) => ({ ...row })));
  // "Only the rows that need you": the rows that needed the operator when it
  // was switched on (a row being typed in does not vanish under the finger).
  const [onlyNeed, setOnlyNeed] = createSignal(null);
  const [busy, setBusy] = createSignal(false);
  const fileAllowed = canKeepNamesInFile(doc);
  const [inFile, setInFile] = createSignal(fileAllowed);

  const flags = createMemo(() => reviewFlags(rows));
  const need = createMemo(() => flags().filter((f) => f.length > 0).length);
  const otherLayout = createMemo(() => rows.filter((row) => row.reason === 'layout' && !row.edited && !row.number).length);
  const visible = createMemo(() => onlyNeed() || rows.map((_, i) => i));
  const toggleOnlyNeed = (on) => setOnlyNeed(on ? rows.map((_, i) => i).filter((i) => flags()[i].length > 0) : null);
  // What a row says: why the read gave nothing, or what is wrong with the number.
  const shownFlags = (index) => { const f = flags()[index]; return f.length > 1 ? f.filter((flag) => flag !== 'empty') : f; };
  const plain = () => rows.map((row) => ({ ...row, was: row.was ? { ...row.was } : null }));

  const edit = (index, field, value) => setRows(index, { [field]: value, edited: true });
  // Enter (the keyboard's Next) goes on to the next field of the list.
  const nextField = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const fields = [...e.currentTarget.closest('.sheet-names-list').querySelectorAll('input[data-field]')];
    const next = fields[fields.indexOf(e.currentTarget) + 1];
    if (next) { next.focus(); next.select?.(); } else e.currentTarget.blur();
  };
  const close = () => { closeDialog(NAME); endNamingSession(); };

  const read = async (other) => {
    if (busy()) return;
    const list = plain();
    closeDialog(NAME);
    if (other) await markOtherLayout(list);
    else await nameFromTitleBlock({ rows: list });
  };

  const apply = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      if (await applyReview(plain(), inFile() ? 'file' : 'device')) closeDialog(NAME);
    } finally {
      setBusy(false);
    }
  };

  const wasText = (row) => {
    const was = [row.was?.number, row.was?.title].filter(Boolean).join(' ');
    const now = [row.number, row.title].filter(Boolean).join(' ');
    return was && was !== now ? t('sheetNames.was', { name: was }) : '';
  };

  return (
    <Dialog
      title={t('sheetNames.title')}
      overlayClass="sheet-review-overlay"
      dialogClass="sheet-names-dialog"
      bodyClass="sheet-names-body"
      onClose={close}
      footer={
        <div class="sheet-names-footer">
          <button type="button" class="sheet-links-btn" id="sheet-names-cancel" onClick={close}>{t('cancel')}</button>
          <button type="button" class="sheet-links-btn primary" id="sheet-names-apply" disabled={busy() || !rows.length} onClick={apply}>
            {t('sheetNames.apply')}
          </button>
        </div>
      }
    >
      <div class="sheet-names-head">
        <div class="sheet-names-result" id="sheet-names-result" data-named={rows.length - need()} data-need={need()} data-total={rows.length}>
          {need() ? t('sheetNames.result', { named: rows.length - need(), total: rows.length, need: need() })
            : t('sheetNames.resultAll', { named: rows.length, total: rows.length })}
        </div>
        <div class="sheet-names-tools">
          <label class="sheet-names-check">
            <input type="checkbox" id="sheet-names-only-need" checked={!!onlyNeed()} disabled={!need() && !onlyNeed()}
              onChange={(e) => toggleOnlyNeed(e.currentTarget.checked)} />
            <span>{t('sheetNames.onlyNeed', { count: need() })}</span>
          </label>
          <button type="button" class="sheet-links-btn" id="sheet-names-read" disabled={busy()}
            onClick={() => read(otherLayout() > 0 && (session?.templates?.length || 0) > 0)}>
            {otherLayout() > 0 && (session?.templates?.length || 0) > 0
              ? t('sheetNames.markOther', { count: otherLayout() }) : t('sheetNames.markTitleBlock')}
          </button>
        </div>
        <p class="sheet-names-limits" id="sheet-names-limits">{t('sheetNames.limits')}</p>
      </div>
      <div class="sheet-names-list" id="sheet-names-list" role="list">
        <div class="sheet-names-row sheet-names-columns" aria-hidden="true">
          <span class="sheet-names-page">{t('sheetNames.colPage')}</span>
          <span>{t('sheetNames.colNumber')}</span>
          <span>{t('sheetNames.colTitle')}</span>
        </div>
        <For each={visible()}>
          {(index) => {
            const row = rows[index];
            return (
              <div class="sheet-names-row" role="listitem" id={`sheet-names-row-${row.page}`} data-page={row.page}
                classList={{ 'needs-you': flags()[index].length > 0, 'is-current': row.page === doc?.currentPage }}>
                <span class="sheet-names-page">{row.page}</span>
                <input type="text" class="sheet-names-number" data-field="number" value={row.number} autocapitalize="characters"
                  autocomplete="off" autocorrect="off" spellcheck={false} enterkeyhint="next"
                  aria-label={t('sheetNames.numberOf', { page: row.page })}
                  onInput={(e) => edit(index, 'number', e.currentTarget.value)} onKeyDown={nextField} />
                <input type="text" class="sheet-names-title" data-field="title" value={row.title}
                  autocomplete="off" spellcheck={false} enterkeyhint="next"
                  aria-label={t('sheetNames.titleOf', { page: row.page })}
                  onInput={(e) => edit(index, 'title', e.currentTarget.value)} onKeyDown={nextField} />
                <Show when={flags()[index].length > 0 || wasText(row)}>
                  <span class="sheet-names-notes">
                    <For each={shownFlags(index)}>
                      {(flag) => <span class="sheet-names-flag" data-flag={flag}>{t(`sheetNames.${FLAG_KEYS[flag]}`)}</span>}
                    </For>
                    <Show when={wasText(row)}><span class="sheet-names-was">{wasText(row)}</span></Show>
                  </span>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <div class="sheet-names-where">
        <label class="sheet-names-check">
          <input type="checkbox" id="sheet-names-in-file" checked={inFile()} disabled={!fileAllowed}
            onChange={(e) => setInFile(e.currentTarget.checked)} />
          <span>{t('sheetNames.inFile')}</span>
        </label>
        <p class="sheet-names-where-note" id="sheet-names-where-note" data-where={inFile() ? 'file' : 'device'}>
          {inFile() ? t('sheetNames.inFileNote') : fileAllowed ? t('sheetNames.deviceNote') : t('sheetNames.readOnlyNote')}
        </p>
      </div>
    </Dialog>
  );
}
