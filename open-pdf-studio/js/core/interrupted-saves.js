// A tablet save of a large set (saver/range-save.js) replaces the document
// with a checked new file; the native side keeps a journal of that replace
// until the document holds the new file (DocumentPlugin.appendCommit,
// ReplaceJournal.kt). A journal still there names a replace that was cut off
// (the app was killed, the provider failed): the document may be short.
//
// On start and before a document opens, the user is asked first:
// - interrupted (the document differs from the saved version): "Restore the
//   saved version?" Restore writes it back and verifies it; Keep as is only
//   keeps (everything stays, asked again at the next start); Export a copy
//   hands the saved version to the share sheet and keeps everything too.
// - inaccessible (the document cannot be opened here any more): Export a
//   copy, or Later.
// The share sheet opens only on Export a copy, never by itself.
// - unrestorable (the saved version is not intact): nothing to offer; the
//   files stay.
// A finished replace is settled natively and never shown. Nothing is
// deleted here: the native side removes a journal's files only once its
// document verifies.

// The journals answered with Keep as is (or Later) in this run: asked again at
// the next start, not at every open of the same run.
const answeredThisRun = new Set();

const defaults = {
  list: async (uri) => (await import('./platform.js')).mobilePendingSaves(uri),
  restore: async (id) => (await import('./platform.js')).mobileRestoreSaved(id),
  exportSaved: async (id, title) => (await import('./platform.js')).mobileExportSaved(id, title),
  ask: async (o) => (await import('../mobile/ask-choice.js')).askChoice(o),
  notify: async (message) => (await import('../bridge.js')).showMessage(message),
};

/**
 * Asks about the interrupted saves of `uri` (all when null) and does what the
 * user picks. Resolves to [{ id, state, action }] (action: 'restored',
 * 'kept', 'exported', 'later', 'failed', 'none').
 */
export async function offerInterruptedSaves({ uri = null, ...io } = {}, answered = answeredThisRun) {
  const { list, restore, exportSaved, ask, notify } = { ...defaults, ...io };
  const t = io.t || (await import('../i18n/config.js')).default.t;
  let pending = [];
  try {
    pending = await list(uri);
  } catch (e) {
    console.warn('[interrupted-saves] the journal could not be checked:', e?.message ?? e);
    return [];
  }
  const done = [];
  for (const p of pending) {
    if (!p?.id || answered.has(p.id)) continue;
    const name = p.name || 'document.pdf';
    const shareTitle = t('interruptedSaveShareTitle', { name, defaultValue: 'Saved version of {{name}}' });
    const share = async () => {
      try { await exportSaved(p.id, shareTitle); return true; } catch (e) {
        console.warn('[interrupted-saves] export failed:', e?.message ?? e);
        return false;
      }
    };
    if (p.state === 'interrupted') {
      const choice = await ask({
        title: t('interruptedSaveTitle', { defaultValue: 'Interrupted save' }),
        message: t('interruptedSaveRestore', { name, defaultValue: 'The last save of {{name}} was interrupted. Restore the saved version?' }),
        choices: [
          { id: 'export', label: t('interruptedSaveExport', { defaultValue: 'Export a copy' }) },
          { id: 'keep', label: t('interruptedSaveKeep', { defaultValue: 'Keep as is' }) },
          { id: 'restore', label: t('interruptedSaveRestoreButton', { defaultValue: 'Restore' }), primary: true },
        ],
      });
      if (choice === 'restore') {
        try {
          await restore(p.id);
          done.push({ id: p.id, state: p.state, action: 'restored' });
        } catch (e) {
          answered.add(p.id);
          await notify(t('interruptedSaveRestoreFailed', {
            name, error: e?.message ?? String(e),
            defaultValue: 'The saved version of {{name}} could not be restored ({{error}}). It is kept on this tablet.',
          }));
          done.push({ id: p.id, state: p.state, action: 'failed' });
        }
      } else if (choice === 'export') {
        // A copy elsewhere; the journal and its files stay as with Keep as is.
        answered.add(p.id);
        done.push({ id: p.id, state: p.state, action: (await share()) ? 'exported' : 'failed' });
      } else {
        // Keep as is (or the dialog closed): only keep.
        answered.add(p.id);
        done.push({ id: p.id, state: p.state, action: 'kept' });
      }
    } else if (p.state === 'inaccessible') {
      const choice = await ask({
        title: t('interruptedSaveTitle', { defaultValue: 'Interrupted save' }),
        message: t('interruptedSaveInaccessible', {
          name, defaultValue: 'The last save of {{name}} was interrupted, and the document cannot be opened here any more. Export the saved version?',
        }),
        choices: [
          { id: 'export', label: t('interruptedSaveExport', { defaultValue: 'Export a copy' }) },
          { id: 'later', label: t('interruptedSaveLater', { defaultValue: 'Later' }) },
        ],
      });
      answered.add(p.id);
      if (choice === 'export') done.push({ id: p.id, state: p.state, action: (await share()) ? 'exported' : 'failed' });
      else done.push({ id: p.id, state: p.state, action: 'later' });
    } else {
      // The saved version is gone or not intact: nothing to restore. Never
      // silent: the document itself may be incomplete. Whatever version is
      // still kept (the one before the save) can be exported.
      answered.add(p.id);
      const message = t('interruptedSaveLost', {
        name,
        defaultValue: 'The last save of {{name}} was interrupted and the saved version is no longer on this tablet. The file may be incomplete. Open it from another copy if you have one.',
      });
      const title = t('interruptedSaveTitle', { defaultValue: 'Interrupted save' });
      if (p.kept) {
        const choice = await ask({
          title,
          message,
          choices: [
            { id: 'export', label: t('interruptedSaveExportKept', { defaultValue: 'Export the version kept' }) },
            { id: 'ok', label: t('interruptedSaveOk', { defaultValue: 'OK' }), primary: true },
          ],
        });
        if (choice === 'export') done.push({ id: p.id, state: p.state, action: (await share()) ? 'exported' : 'failed' });
        else done.push({ id: p.id, state: p.state, action: 'told' });
      } else {
        await notify(message);
        done.push({ id: p.id, state: p.state, action: 'told' });
      }
    }
  }
  return done;
}
