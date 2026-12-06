// The size of new text on a tablet.
//
// A new text box (and typewriter text, which follows it) starts at the size
// in the preferences (textboxFontSize). The desktop default is 8 pt. On a
// tablet that is too small: the sheets are ARCH D and larger (36 x 24 in,
// 2592 x 1728 pt), and the text of a markup has to read beside the
// drawing's own notes at the zoom those are read at.
//
// - Note lettering on a sheet is 3/32 to 1/8 in high in US practice (2.4 to
//   3.2 mm). ISO 3098 lettering goes 2.5, 3.5, 5 mm, with 2.5 mm usual for
//   notes and 3.5 mm for titles. Capitals 1/8 in high are 9 pt, which is a
//   12.6 pt Arial (capital height 0.716 of the size); 3.5 mm is 13.9 pt.
// - At the zoom where 1/8 in notes look like the interface's own 16 dp text
//   (capitals 11.5 dp: 1.27 dp per pt, about 2.7 times fit-to-width on an
//   ARCH D sheet in a 1200 dp wide page area), 8 pt text has capitals of
//   7.3 dp: 1.2 mm, 8 arcminutes at 50 cm, where 16 to 22 are asked for
//   comfortable reading. 14 pt has capitals of 12.7 dp: 2.0 mm, 14
//   arcminutes, a little larger than the notes around it.
// - On a half-size print 14 pt is still 1.8 mm high; 8 pt is 1.0 mm.
//
// 14 is the smallest size in the size list whose capitals are at least as
// high as the larger of those notes (12 pt: 3.0 mm, under 1/8 in), it is one
// lettering step above the ISO note size, and it is the size a new callout
// already has. No size makes text readable at fit-to-width on such a sheet
// (it would take 33 pt and more, 12 mm on paper); the drawing's own notes
// are not readable there either.
//
// Only the start value changes, once per install, and only while it still is
// the desktop default: a size the user chose (in the tool's options or in
// Preferences) stays, as does every markup that exists. A tablet profile
// that happened to be set to 8 pt by hand before this cannot be told from
// the default and moves to 14 pt once; chosen again, 8 pt stays.

/** The desktop default for a new text box (constants.ts textboxFontSize). */
export const DESKTOP_TEXTBOX_FONT_SIZE = 8;
/** The tablet default for a new text box, in pt. */
export const TABLET_TEXTBOX_FONT_SIZE = 14;
/** The preference that records the tablet default was given once. */
export const TABLET_TEXT_DEFAULT_MARK = 'tabletTextDefaultSet';

/**
 * Give `prefs` the tablet's start size for new text, once. Returns true when
 * `prefs` changed (the mark, the size, or both).
 * @param {Record<string, any>} prefs the preferences (changed in place)
 * @param {boolean} tablet whether this is the tablet layout
 */
export function applyTabletTextDefault(prefs, tablet) {
  if (!tablet || !prefs || prefs[TABLET_TEXT_DEFAULT_MARK] === true) return false;
  if (prefs.textboxFontSize === DESKTOP_TEXTBOX_FONT_SIZE) prefs.textboxFontSize = TABLET_TEXTBOX_FONT_SIZE;
  prefs[TABLET_TEXT_DEFAULT_MARK] = true;
  return true;
}

/**
 * The old desktop migration of a stored text box size: 14 pt was once the
 * desktop default and is rewritten to 8 pt on load. On a tablet that has had
 * its start size (the mark is set), 14 pt is the tablet default or a size the
 * user chose, so it stays. Returns true when `prefs` changed.
 * @param {Record<string, any>} prefs the stored preferences (changed in place)
 * @param {boolean} tablet whether this is the tablet layout
 */
export function migrateOldTextboxSize(prefs, tablet) {
  if (!prefs) return false;
  if (tablet && prefs[TABLET_TEXT_DEFAULT_MARK] === true) return false;
  if (prefs.textboxFontSize !== 14) return false;
  prefs.textboxFontSize = DESKTOP_TEXTBOX_FONT_SIZE;
  return true;
}

/** The default for a new text box here: what Reset to Defaults gives. */
export function defaultTextboxFontSize(tablet) {
  return tablet ? TABLET_TEXTBOX_FONT_SIZE : DESKTOP_TEXTBOX_FONT_SIZE;
}
