import { createEffect, onCleanup } from 'solid-js';
import { visible, message } from '../stores/loadingStore.js';
import { startTask } from '../../core/task-progress.js';

/** "page 3 of 12" in a loading line: `{ done: 2, total: 12 }`, or null. */
export function loadingCount(text) {
  const m = /\bpage (\d+) of (\d+)/i.exec(String(text || ''));
  return m ? { done: Number(m[1]) - 1, total: Number(m[2]) } : null;
}

/**
 * The editor's wait (showLoading / hideLoading): the window takes no input
 * while it runs (the blocking layer, as before), and the work shows as the
 * centred progress card (TaskProgress.jsx): only once it has run past the
 * card's delay, so a quick load never flashes, with a bar by page where the
 * line counts pages.
 */
export default function LoadingOverlay() {
  let task = null, title = '';
  createEffect(() => {
    if (!visible()) { task?.done(); task = null; return; }
    const text = String(message() || '').replace(/\.\.\.$/, '…');
    const at = loadingCount(text);
    // The title without the count ("Exporting page 3 of 12…" is "Exporting…" on page 3 of 12).
    if (!task) { title = text.replace(/\s*\bpage \d+ of \d+/i, ''); task = startTask({ title, unit: 'Page', place: 'center' }); }
    task.detail(at || text === title ? '' : text, at?.done ?? null, at?.total ?? null);
  });
  onCleanup(() => task?.done());
  return <div class="loading-overlay ox-task-block" classList={{ visible: visible() }} aria-hidden="true" />;
}
