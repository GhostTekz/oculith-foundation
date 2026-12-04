// A small question with a few answers as buttons ('choice' dialog). The
// caller passes { title, message, choices: [{ id, label, primary? }],
// resolve } and receives the chosen id, or null when it is closed.
import { For } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';

export default function ChoiceDialog(props) {
  const { t } = useTranslation('common');
  const data = props.data || {};
  let answered = false;
  const answer = (id) => {
    if (answered) return;
    answered = true;
    closeDialog('choice');
    data.resolve?.(id);
  };
  return (
    <Dialog
      title={data.title || ''}
      dialogClass="field-choice-dialog"
      onClose={() => answer(null)}
      footer={
        <div class="field-dialog-footer">
          <button class="pref-btn" onClick={() => answer(null)}>{t('cancel')}</button>
          <For each={data.choices || []}>{(c) => (
            <button class={`pref-btn${c.primary ? ' pref-btn-primary' : ''}`} data-choice={c.id} onClick={() => answer(c.id)}>{c.label}</button>
          )}</For>
        </div>
      }
    >
      <p class="field-choice-message">{data.message || ''}</p>
    </Dialog>
  );
}

