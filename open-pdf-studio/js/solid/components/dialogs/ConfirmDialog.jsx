import { createSignal, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { state } from '../../../core/state.js';
import { savePreferences } from '../../../core/preferences.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { confirmLabels } from '../../../ui/chrome/confirm-labels.js';

// The confirm prompt. Its buttons name what they do: the confirming one
// carries the verb of the action (Delete, Save), the other is Cancel; never
// Yes and No, which only make sense after reading the question. A
// destructive action is marked as such (on a tablet it is drawn in the
// danger colour, not as the filled default, and stands apart from Cancel).
// The order is the platform's (styles/text-entry.css for the tablet); Esc
// and the close button answer Cancel.
export default function ConfirmDialog(props) {
  const data = props.data || {};
  const { t } = useTranslation('common');
  const [dontShow, setDontShow] = createSignal(false);
  const labels = () => confirmLabels(data, t);

  const handleYes = () => {
    if (dontShow() && data.preferenceKey) {
      state.preferences[data.preferenceKey] = false;
      savePreferences();
    }
    closeDialog('confirm');
    if (data.resolve) data.resolve(true);
  };

  const handleNo = () => {
    closeDialog('confirm');
    if (data.resolve) data.resolve(false);
  };

  return (
    <Dialog
      title={data.title || t('confirmDialog.title')}
      dialogClass="confirm-dialog"
      onClose={handleNo}
    >
      <div class="confirm-dialog-body">
        <div class="confirm-dialog-icon">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#e6a700" stroke-width="2">
            <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13" stroke="#e6a700" stroke-width="2"/>
            <line x1="12" y1="17" x2="12.01" y2="17" stroke="#e6a700" stroke-width="2"/>
          </svg>
        </div>
        <p class="confirm-dialog-message">{data.message || t('confirmDialog.message')}</p>
      </div>
      {/* The row that turns the prompt off shows only where a preference
          stands behind it: without one the box could be ticked and did nothing. */}
      <Show when={data.preferenceKey}>
        <div class="confirm-dialog-checkbox" onClick={() => setDontShow(!dontShow())}>
          <input type="checkbox" checked={dontShow()} />
          <span>{t('confirmDialog.dontShowAgain')}</span>
        </div>
      </Show>
      <div class="confirm-dialog-buttons" classList={{ 'confirm-dialog-destructive': !!data.destructive }}>
        <button class="confirm-dialog-btn confirm-dialog-btn-yes" classList={{ destructive: !!data.destructive }}
          data-confirm={data.confirm || 'ok'} onClick={handleYes}>{labels().confirm}</button>
        <button class="confirm-dialog-btn confirm-dialog-btn-no" onClick={handleNo}>{labels().cancel}</button>
      </div>
    </Dialog>
  );
}
