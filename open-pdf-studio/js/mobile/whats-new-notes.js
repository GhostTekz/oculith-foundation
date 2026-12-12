// WHAT'S NEW IN THIS VERSION: the notes the tablet shows under "What's new"
// after it has updated to this version (self-update.js). They ship inside
// the version, so the dialog always shows the notes of what was installed.
//
// Write them for every release that changes something a person sees:
// at most five short sentences a person on site understands, one per line,
// plain text, no markup. English first; Dutch beside it (the dialog's other
// language); a language without its own lines shows the English ones.
// Empty English lines: the dialog says "This update has no release notes."
// Notes written into the update manifest, if a release ever carries them,
// are shown instead (self-update-policy.js notesToShow).

export const WHATS_NEW = Object.freeze({
  en: Object.freeze([
    'Measuring on a dense drawing no longer closes the app: snapping reads the sheet with far less memory.',
    'Snapping is ready about twice as fast on a large sheet, and snaps to exactly the same points as before.',
    'A finger measurement made while the sheet is still being read for snapping is kept, not lost.',
  ]),
  nl: Object.freeze([
    'Meten op een drukke tekening sluit de app niet meer af: snappen leest het blad met veel minder geheugen.',
    'Snappen is op een groot blad ongeveer twee keer zo snel klaar en snapt naar precies dezelfde punten als eerder.',
    'Een meting met de vinger terwijl het blad nog voor snappen wordt gelezen, blijft bewaard en gaat niet verloren.',
  ]),
});
