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
// - unrestorable (the saved version is not intact): nothing to restore.
//   Said at every start until the user settles it: Export the version kept
//   (and, once it is safe elsewhere, let the tablet stop keeping it), or
//   I have another copy (asked once more, then the kept version and the
//   journal go). With nothing kept at all, OK settles it. Later, or closing
//   the question, keeps everything and asks again at the next start.
// An export that fails says so; the copy stays kept.
// A finished replace is settled natively and never shown. Nothing is
// deleted here: the native side removes a journal's files only once its
// document verifies.
//
// Opening such a document (loader.js):
// - An open the user asked for asks the question again, also in the run in
//   which it was answered with Keep as is: the document is being opened now,
//   and it may be cut. Only the drawings the app opens by itself right after
//   the question at start (the last session) are not asked about twice.
// - A document still journaled is looked at before it is read: one that ends
//   without a cross-reference is cut, and is not handed to the reader (which
//   would search all of a large file for a long time and then give a raw
//   error).
// - A journaled document that does not open is never reported with the
//   reader's error. The restore question comes instead, or, when it was just
//   answered, a plain line saying why the drawing was not opened.

// The journals answered with Keep as is (or Later) in this run: asked again at
// the next start, not at every open of the same run.
const answeredThisRun = new Set();

const defaults = {
  list: async (uri) => (await import('./platform.js')).mobilePendingSaves(uri),
  restore: async (id) => (await import('./platform.js')).mobileRestoreSaved(id),
  exportSaved: async (id, title) => (await import('./platform.js')).mobileExportSaved(id, title),
  forget: async (id) => (await import('./platform.js')).mobileForgetSaved(id),
  ask: async (o) => (await import('../mobile/ask-choice.js')).askChoice(o),
  notify: async (message) => (await import('../bridge.js')).showMessage(message),
};

/**
 * Asks about the interrupted saves of `uri` (all when null) and does what the
 * user picks. Resolves to [{ id, state, action }] (action: 'restored',
 * 'kept', 'exported', 'later', 'failed', 'none').
 */
// The app is opening drawings by itself (the last session, right after the
// question at start): those opens do not ask again.
let automaticOpens = 0;

/** Runs `run` (the session restore) with its opens marked as the app's own. */
export async function duringAutomaticOpens(run) {
  automaticOpens += 1;
  try {
    return await run();
  } finally {
    automaticOpens -= 1;
  }
}

/** Whether the app is opening drawings by itself now. */
export function opensAreAutomatic() {
  return automaticOpens > 0;
}

/**
 * `again`: ask also about the journals answered earlier in this run (an open
 * the user asked for). `listed`: an array that receives every journal listed.
 */
export async function offerInterruptedSaves({ uri = null, again = false, listed = null, ...io } = {}, answered = answeredThisRun) {
  const { list, restore, exportSaved, forget, ask, notify } = { ...defaults, ...io };
  const t = io.t || (await import('../i18n/config.js')).default.t;
  let pending = [];
  try {
    pending = await list(uri);
  } catch (e) {
    console.warn('[interrupted-saves] the journal could not be checked:', e?.message ?? e);
    return [];
  }
  const done = [];
  if (Array.isArray(listed)) listed.push(...pending.filter((p) => p?.id));
  for (const p of pending) {
    if (!p?.id || (!again && answered.has(p.id))) continue;
    const name = p.name || 'document.pdf';
    const shareTitle = t('interruptedSaveShareTitle', { name, defaultValue: 'Saved version of {{name}}' });
    // An export that fails is said, never silent: the copy stays kept.
    const share = async () => {
      try { await exportSaved(p.id, shareTitle); return true; } catch (e) {
        console.warn('[interrupted-saves] export failed:', e?.message ?? e);
        await notify(t('interruptedSaveExportFailed', {
          name, error: e?.message ?? String(e),
          defaultValue: 'The copy of {{name}} could not be exported ({{error}}). It is still kept on this tablet.',
        }));
        return false;
      }
    };
    // Settles a save that has nothing to restore from: the journal goes,
    // with the version it kept.
    const settle = async () => {
      try { await forget(p.id); return true; } catch (e) {
        console.warn('[interrupted-saves] could not be settled:', e?.message ?? e);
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
            { id: 'have', label: t('interruptedSaveHaveCopy', { defaultValue: 'I have another copy' }) },
            { id: 'later', label: t('interruptedSaveLater', { defaultValue: 'Later' }), primary: true },
          ],
        });
        if (choice === 'export') {
          if (!(await share())) { done.push({ id: p.id, state: p.state, action: 'failed' }); continue; }
          // Handed to another app: once it is safe there, the tablet can stop
          // keeping it (asked under the share sheet; answered after it).
          const after = await ask({
            title,
            message: t('interruptedSaveExported', {
              name, defaultValue: 'The version kept of {{name}} was handed to the app you chose. Once it is safe there, this tablet can stop keeping it.',
            }),
            choices: [
              { id: 'remove', label: t('interruptedSaveRemove', { defaultValue: 'Remove it here' }) },
              { id: 'keep', label: t('interruptedSaveKeepHere', { defaultValue: 'Keep it here too' }), primary: true },
            ],
          });
          done.push({ id: p.id, state: p.state, action: after === 'remove' && (await settle()) ? 'settled' : 'exported' });
        } else if (choice === 'have') {
          const sure = await ask({
            title,
            message: t('interruptedSaveForget', {
              name, defaultValue: 'The version of {{name}} kept on this tablet will be removed, and this save is not asked about again.',
            }),
            choices: [
              { id: 'remove', label: t('interruptedSaveRemove', { defaultValue: 'Remove it here' }) },
              { id: 'keep', label: t('interruptedSaveKeepHere', { defaultValue: 'Keep it here too' }), primary: true },
            ],
          });
          done.push({ id: p.id, state: p.state, action: sure === 'remove' && (await settle()) ? 'settled' : 'told' });
        } else {
          done.push({ id: p.id, state: p.state, action: 'told' });
        }
      } else {
        // Nothing is kept: told once, and OK settles it (closing the
        // question does not: asked again at the next start).
        const choice = await ask({
          title,
          message,
          choices: [{ id: 'ok', label: t('interruptedSaveOk', { defaultValue: 'OK' }), primary: true }],
        });
        done.push({ id: p.id, state: p.state, action: choice === 'ok' && (await settle()) ? 'settled' : 'told' });
      }
    }
  }
  return done;
}

/** The answers that leave the document as it is (not restored). */
const DECLINED = new Set(['kept', 'exported', 'later', 'failed']);

/**
 * Before a document opens: asks about its interrupted saves. `automatic`: the
 * app opens it by itself right after the question at start, so journals
 * answered in this run are not asked about again. Resolves to
 * { asked, unsettled }: what was asked and answered now, and the journals
 * that are still there after it (the document may be cut).
 */
export async function offerBeforeOpen({ uri, automatic = opensAreAutomatic(), ...io } = {}, answered = answeredThisRun) {
  const listed = [];
  const asked = await offerInterruptedSaves({ uri, again: !automatic, listed, ...io }, answered);
  const unsettled = listed.filter((p) => !asked.some((a) => a.id === p.id && a.action === 'restored'));
  return { asked, unsettled };
}

/**
 * Whether a document's last bytes show that it was cut short: a PDF ends
 * with its cross-reference position (startxref) and %%EOF, which a file cut
 * anywhere before its end does not have in its last bytes. Only asked of a
 * document whose save was interrupted.
 * @param {Uint8Array} tail the last bytes of the document (2 KiB is plenty)
 */
export function endsCut(tail) {
  if (!tail || !tail.length) return true;
  let text = '';
  for (let i = Math.max(0, tail.length - 2048); i < tail.length; i++) text += String.fromCharCode(tail[i]);
  return !/startxref\s+\d+\s+%%EOF/u.test(text);
}

/** The error the loader raises for a journaled document found cut. */
export const CUT_DOCUMENT = 'interrupted-save-cut';

/**
 * After a journaled document did not open (it was found cut, or the reader
 * refused it). `asked`: the answers given before this open (offerBeforeOpen).
 * A journal not asked about in this open is asked about now, unless the open
 * is the app's own and the journal was answered in this run. Resolves to
 * { handled, retry }: handled when the document has a journal (the reader's
 * error is then not shown); retry when the saved version was restored and the
 * document can be opened again.
 */
export async function offerAfterFailedOpen({ uri, asked = [], automatic = opensAreAutomatic(), ...io } = {}, answered = answeredThisRun) {
  const { list, notify } = { ...defaults, ...io };
  const t = io.t || (await import('../i18n/config.js')).default.t;
  let pending = [];
  try {
    pending = (await list(uri)).filter((p) => p?.id);
  } catch (e) {
    console.warn('[interrupted-saves] the journal could not be checked:', e?.message ?? e);
    return { handled: false, retry: false };
  }
  if (!pending.length) {
    // Settled a moment ago (nothing to restore from; the journal is gone):
    // the file is what it is, said in plain words.
    const settled = asked.find((a) => a.action === 'settled');
    if (!settled) return { handled: false, retry: false };
    await notify(t('interruptedSaveIncomplete', {
      name: (await import('./document-name.js')).documentName(uri) || 'document.pdf',
      defaultValue: '{{name}} was not opened: the file is incomplete. Open it from another copy.',
    }));
    return { handled: true, retry: false };
  }
  const before = new Map(asked.map((a) => [a.id, a]));
  const fresh = pending.filter((p) => !before.has(p.id) && !(automatic && answered.has(p.id)));
  const now = fresh.length
    ? await offerInterruptedSaves({ uri, again: true, ...io, list: async () => fresh }, answered)
    : [];
  if (now.some((a) => a.action === 'restored')) return { handled: true, retry: true };
  // Left as it is, now or just before: said in plain words. (An unrestorable
  // save has had its own message.)
  const declined = pending.filter((p) => p.state !== 'unrestorable'
    && (DECLINED.has(before.get(p.id)?.action) || DECLINED.has(now.find((a) => a.id === p.id)?.action) || (automatic && answered.has(p.id))));
  if (declined.length) {
    const name = declined[0].name || 'document.pdf';
    await notify(t('interruptedSaveNotOpened', {
      name,
      defaultValue: '{{name}} was not opened: its last save was interrupted and the file is incomplete. Open it again and choose Restore to get the saved version back.',
    }));
  }
  return { handled: true, retry: false };
}
