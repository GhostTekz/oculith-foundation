/**
 * Custom confirm dialog with "Don't show again" support.
 *
 * Usage:
 *   const confirmed = await showConfirm({
 *     title: 'Delete Annotation',
 *     message: 'Delete this annotation?',
 *     confirm: 'delete',
 *     destructive: true,
 *     preferenceKey: 'confirmBeforeDelete'
 *   });
 *
 * `confirm` names the action on the confirming button: a verb from the
 * common translations (confirm-labels.js CONFIRM_VERBS). The other button
 * is Cancel. The buttons never read Yes and No: a label that names the
 * action can be answered without reading the question again. `destructive`
 * marks an action that removes something.
 *
 * If preferenceKey is provided and the corresponding preference is false,
 * the dialog is skipped and true is returned immediately.
 */

import { state } from '../../core/state.js';
import { openDialog } from '../../solid/stores/dialogStore.js';

export function showConfirm({ title, message, preferenceKey, confirm, destructive = false }) {
  // Check if user has disabled this confirmation
  if (preferenceKey && state.preferences[preferenceKey] === false) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    openDialog('confirm', { title, message, preferenceKey, confirm, destructive, resolve });
  });
}
