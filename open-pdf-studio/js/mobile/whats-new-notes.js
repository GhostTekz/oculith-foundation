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
    'A size or length you type is stored exactly as typed, not as the rounded value the field shows.',
    'An area counts overlapping parts once and keeps curved edges after a save; a stored area that was wrong is recalculated and marked.',
    'Saving over a drawing that another app changed since you opened it asks first: save a copy, overwrite, reload or cancel.',
    'Taps made while a sheet is still being read for snapping land in the order you made them; a text box keeps all its text after a save.',
    'Move and Dynamic Fill use far less memory on a dense sheet, and a fill is about twice as fast.',
  ]),
  nl: Object.freeze([
    'Een maat of lengte die je typt, wordt precies zo opgeslagen, niet als de afgeronde waarde die het veld toont.',
    'Een oppervlak telt overlap één keer en houdt gebogen randen na opslaan; een fout opgeslagen oppervlak wordt herberekend en gemarkeerd.',
    'Opslaan over een tekening die een andere app sinds het openen wijzigde, vraagt eerst: kopie opslaan, overschrijven, herladen of annuleren.',
    'Tikken terwijl het blad nog voor snappen wordt gelezen, komen in jouw volgorde; een tekstvak houdt na opslaan al zijn tekst.',
    'Verplaatsen en Dynamische vulling gebruiken op een druk blad veel minder geheugen, en vullen gaat ongeveer twee keer zo snel.',
  ]),
});
