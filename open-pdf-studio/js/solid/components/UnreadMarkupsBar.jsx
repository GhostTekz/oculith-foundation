import { Show } from 'solid-js';
import { state } from '../../core/state.js';
import { unreadSheetCause } from '../../pdf/unread-markups.js';
import { unreadSheetNotice } from '../../pdf/unread-markups-words.js';
import { useTranslation } from '../../i18n/useTranslation.js';

// The bar above a sheet whose markups could not be read into the model
// (pdf/unread-markups.js). It stays for as long as that sheet is shown: the
// sheet has no markups on screen and this says why, and that they are still
// in the file. No close button: the notice is the sheet's state, not a
// message to dismiss.
export default function UnreadMarkupsBar() {
  const { t } = useTranslation('common');
  const doc = () => state.documents[state.activeDocumentIndex] || null;
  const page = () => Number(doc()?.currentPage) || 1;
  const cause = () => unreadSheetCause(doc(), page());

  return (
    <Show when={cause()}>
      <div class="pdfa-bar unread-markups-bar" role="status">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M8 1.5L1 14h14L8 1.5zm0 2.5l5.2 9H2.8L8 4zm-.5 4v3h1V8h-1zm0 4v1h1v-1h-1z" fill="currentColor"/>
        </svg>
        <span>{unreadSheetNotice(t, cause(), page())}</span>
      </div>
    </Show>
  );
}
