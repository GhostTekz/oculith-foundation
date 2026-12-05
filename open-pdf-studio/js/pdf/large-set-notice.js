// A set over the tablet's whole-file limit (decided in one place, saver.js
// tooLargeToSaveOnTablet). Its markups save by range (saver/range-save.js);
// what rewrites pages, text or forms still needs a computer. The user is told
// when the set opens (a status note) and, when Save refuses a change, what
// was refused in its own words, with the way to keep the work: an export of
// the markups as XFDF, which the editor imports again on a computer.

import i18next from '../i18n/config.js';

const tr = (key, defaultValue, vars = {}) => i18next.t(`largeSet.${key}`, { defaultValue, ...vars });

/**
 * The notice's words and buttons for `when` ('open' or 'save'). `markups`:
 * whether the set has markups to export now (an export of none is nothing).
 * Pure, so node checks the words and the choices.
 * @param {'open'|'save'} when
 * @param {{markups?:boolean}} [opts]
 */
export function largeSetNotice(when, { markups = true, message = null } = {}) {
  const open = when !== 'save';
  const title = open
    ? tr('openTitle', 'Large set: markups save on this tablet')
    : tr('saveTitle', 'Not saved on this tablet');
  const text = open
    ? tr('openMessage', 'Markups, measurements and scales save on this tablet. Rotating pages, editing page text, '
      + 'recognized text, watermarks, filled-in form fields, page changes and Save As need a computer.')
    : (message || tr('saveMessage', 'This change cannot be saved on the tablet. Your changes are kept in recovery on this tablet. '
      + 'To keep your markups safely, export them now as an XFDF file and import that file into the drawing on a computer.'));
  // The suggested answer is primary and last (the confirming button goes
  // last on Android): at a refused save, the export.
  const exportChoice = markups && !open ? [{ id: 'export', label: tr('export', 'Export markups'), primary: true }] : [];
  const okChoice = { id: 'ok', label: tr('ok', 'OK'), primary: open || !markups };
  return { title, message: text, choices: open ? [okChoice] : [okChoice, ...exportChoice] };
}

/**
 * Show the notice and run the export when chosen. Resolves to the choice
 * ('export', 'ok' or null when closed).
 * @param {object|null} doc
 * @param {'open'|'save'} when
 */
export async function showLargeSetNotice(doc, when = 'open', { message = null } = {}) {
  const markups = (doc?.annotations?.length || 0) > 0;
  const { askChoice } = await import('../mobile/ask-choice.js');
  const choice = await askChoice(largeSetNotice(when, { markups, message }));
  if (choice === 'export') {
    try {
      const { exportXFDFToFile } = await import('../annotations/xfdf.js');
      await exportXFDFToFile();
    } catch (error) {
      console.error('[large-set] markup export failed:', error);
    }
  }
  return choice;
}

/**
 * When a set has just opened: a status note, once per document, if it is
 * over the whole-file limit (what saves here, what needs a computer).
 * Resolves to whether it was shown.
 * @param {object|null} doc
 */
export async function noticeIfTooLargeToSave(doc) {
  if (!doc || doc._largeSetNoticeShown) return false;
  const { tooLargeToSaveOnTablet } = await import('./saver.js');
  if (!(await tooLargeToSaveOnTablet(doc))) return false;
  doc._largeSetNoticeShown = true;
  const { updateStatusMessage } = await import('../ui/chrome/status-bar.js');
  updateStatusMessage(i18next.t('tabletSetTooLargeToSave', {
    defaultValue: 'Large set: markups save on the tablet; page, text and form changes need a computer.',
  }), 12000);
  return true;
}
