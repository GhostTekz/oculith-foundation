// The words for a sheet whose markups could not be read (unread-markups.js):
// on the sheet's bar, once for a whole drawing, and when a save has to
// refuse a markup added on such a sheet. One place, so the three agree and
// node can check them. `t` is i18next's t (keys in the common namespace).

import { UNREAD_TOO_LARGE } from './unread-markups.js';

// Both notices say two things: the file's markups are untouched, and a
// markup added on such a sheet cannot be saved (saver.js refuses it), so
// nobody marks a sheet up first and learns it at Save.

/** On the sheet, for as long as it is shown. */
export function unreadSheetNotice(t, cause, page) {
  return cause === UNREAD_TOO_LARGE
    ? t('markupsUnreadTooLarge', {
      defaultValue: 'This set is too large for the tablet to read its markups. They stay in the file as they are, and new markups on this sheet cannot be saved here. Open it on a computer.',
    })
    : t('markupsUnreadSheet', {
      page,
      defaultValue: 'The markups on sheet {{page}} could not be read. They stay in the file as they are, and new markups on this sheet cannot be saved. Close the drawing and open it again.',
    });
}

/**
 * Once, when no sheet of the drawing can be read. A sheet without markups
 * or links has nothing to read and takes new markups as always, so this
 * names the sheets it is about.
 */
export function unreadDrawingNotice(t, cause) {
  return cause === UNREAD_TOO_LARGE
    ? t('markupsUnreadDrawingTooLarge', {
      defaultValue: 'This set is too large for the tablet to read its markups. They stay in the file as they are, and new markups on sheets that already have markups or links cannot be saved here. Open it on a computer.',
    })
    : t('markupsUnreadDrawing', {
      defaultValue: 'The markups of this drawing could not be read. They stay in the file as they are, and new markups on sheets that already have markups or links cannot be saved. Close the drawing and open it again.',
    });
}

/** Why a save is refused when a markup was added on such a sheet. */
export function unreadSheetSaveRefusal(t, cause, page) {
  return cause === UNREAD_TOO_LARGE
    ? t('markupsUnreadSaveTooLarge', {
      page,
      defaultValue: 'This set is too large for the tablet to read the markups already on sheet {{page}}, so what was added on that sheet cannot be saved with them. Your changes are kept in recovery. Open the set on a computer to change that sheet.',
    })
    : t('markupsUnreadSave', {
      page,
      defaultValue: 'The markups already on sheet {{page}} could not be read, so what was added on that sheet cannot be saved with them. Your changes are kept in recovery. Close the drawing and open it again.',
    });
}
