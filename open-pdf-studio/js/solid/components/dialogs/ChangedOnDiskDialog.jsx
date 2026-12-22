// Shown when a save finds the document's file changed by another program or
// person since it was opened (pdf/changed-on-disk.js). Nothing was written.
// data: { fileName, how: 'content' | 'missing' | 'not-a-file' | 'unreadable',
// unsaved: number | null, resolve }. Resolves to 'copy', 'reload',
// 'overwrite' or null (Cancel, Esc, the close button, the dialog going away).
//
// Cancel is the default: it has the focus when the dialog opens, so Enter
// cancels, as Esc and the close button do (changed-on-disk-default.js). No
// key press alone writes a file. Cancel is also the one button drawn as the
// default (the accent), so the marked button and the focused one are the
// same; no choice that writes or reloads is drawn as the default. Save a
// copy keeps the suggested place in the footer and is the first button Tab
// reaches from Cancel. Overwrite anyway is drawn as the dangerous one, sits
// apart from it, and is the last choice Tab reaches before Cancel. Reload discards this window's unsaved
// changes, so it asks once more when there are any, in the same window, with
// the focus on Back.
//
// 'unreadable' (a large file read by range was written in place): the opened
// version is gone, so neither saving choice can work. Reload and Cancel
// only; Cancel has the focus there too.
import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { focusDefaultChoice } from './changed-on-disk-default.js';

const WHAT = {
  content: 'changedOnDisk.changed', missing: 'changedOnDisk.missing',
  'not-a-file': 'changedOnDisk.notAFile', unreadable: 'changedOnDisk.unreadable',
};

export default function ChangedOnDiskDialog(props) {
  const { t } = useTranslation('dialogs');
  const { t: tc } = useTranslation('common');
  const data = props.data || {};
  const how = Object.hasOwn(WHAT, data.how) ? data.how : 'content';
  const canSave = how !== 'unreadable';
  const [confirmReload, setConfirmReload] = createSignal(false);
  let cancelButton;
  let backButton;
  let answered = false;
  const settle = (choice) => {
    if (answered) return false;
    answered = true;
    data.resolve?.(choice);
    return true;
  };
  const answer = (choice) => { if (settle(choice)) closeDialog('changed-on-disk'); };
  // Taken away without an answer (the dialogs were closed from elsewhere):
  // the save that asked is answered as cancelled, not left waiting.
  onCleanup(() => { settle(null); });
  onMount(() => {
    const focus = () => { if (!answered) focusDefaultChoice(cancelButton?.closest('.modal-footer'), document.activeElement); };
    focus();
    // Once more after the shared dialog has placed its own focus.
    setTimeout(focus, 0);
  });
  // No line about unsaved changes when there are none.
  const unsaved = () => {
    if (data.unsaved === 0) return '';
    return data.unsaved === null || data.unsaved === undefined
      ? t('changedOnDisk.unsavedUnknown')
      : t('changedOnDisk.unsavedCount', { count: data.unsaved });
  };
  // Nothing unsaved: reloading loses nothing, so it is not asked about.
  const reload = () => {
    if (data.unsaved === 0) { answer('reload'); return; }
    setConfirmReload(true);
    queueMicrotask(() => backButton?.focus());
  };

  return (
    <Dialog
      title={t('changedOnDisk.title')}
      dialogClass="changed-on-disk-dialog"
      onClose={() => answer(null)}
      footer={
        <Show
          when={!confirmReload()}
          fallback={<>
            <button class="pref-btn changed-on-disk-danger" data-choice="reload-confirmed" onClick={() => answer('reload')}>{t('changedOnDisk.discardAndReload')}</button>
            <button ref={backButton} class="pref-btn" data-dialog-action="cancel" data-choice="back" onClick={() => setConfirmReload(false)}>{t('changedOnDisk.back')}</button>
          </>}
        >
          {/* In the order Tab reaches them; the shared footer places them (dialog-footer.js). */}
          <Show when={canSave}>
            <button class="pref-btn" data-dialog-action="primary" data-choice="copy" onClick={() => answer('copy')}>{t('changedOnDisk.saveCopy')}</button>
          </Show>
          <Show when={how === 'content' || how === 'unreadable'}>
            <button class="pref-btn" data-choice="reload" onClick={reload}>{t('changedOnDisk.reload')}</button>
          </Show>
          <Show when={how === 'content' || how === 'missing'}>
            <button class="pref-btn changed-on-disk-danger" data-choice="overwrite" onClick={() => answer('overwrite')}>
              {how === 'missing' ? t('changedOnDisk.saveHereAgain') : t('changedOnDisk.overwrite')}
            </button>
          </Show>
          <button ref={cancelButton} class="pref-btn pref-btn-primary" data-dialog-action="cancel" data-choice="cancel" onClick={() => answer(null)}>{tc('cancel')}</button>
        </Show>
      }
    >
      <Show
        when={!confirmReload()}
        fallback={
          <div class="changed-on-disk-body">
            <p class="changed-on-disk-lead">{t('changedOnDisk.reloadQuestion', { name: data.fileName || '' })}</p>
            <p>{unsaved()} {t('changedOnDisk.reloadLoses')}</p>
          </div>
        }
      >
        <div class="changed-on-disk-body">
          <p class="changed-on-disk-lead">{t(WHAT[how], { name: data.fileName || '' })}</p>
          <p>{t('changedOnDisk.nothingSaved')} {unsaved()}</p>
          <Show when={how === 'unreadable'}>
            <p>{t('changedOnDisk.unreadableKeep')}</p>
          </Show>
          <dl class="changed-on-disk-choices">
            <Show when={canSave}>
              <dt>{t('changedOnDisk.saveCopy')}</dt>
              <dd>{t('changedOnDisk.saveCopyHint')}</dd>
            </Show>
            <Show when={how === 'content' || how === 'unreadable'}>
              <dt>{t('changedOnDisk.reload')}</dt>
              <dd>{t('changedOnDisk.reloadHint')}</dd>
            </Show>
            <Show when={how === 'content'}>
              <dt>{t('changedOnDisk.overwrite')}</dt>
              <dd>{t('changedOnDisk.overwriteHint')}</dd>
            </Show>
            <Show when={how === 'missing'}>
              <dt>{t('changedOnDisk.saveHereAgain')}</dt>
              <dd>{t('changedOnDisk.saveHereAgainHint')}</dd>
            </Show>
          </dl>
        </div>
      </Show>
    </Dialog>
  );
}
