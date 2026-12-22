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
    'Save includes the text you are still typing, even if the text box is open.',
    'Look for Oculith Foundation and the orange eye on your Android home screen.',
    'Pinching to zoom no longer erases ink or starts a measurement.',
    'Large drawings open with fewer reads, and quick taps take you to the right sheet and its markups.',
    'When naming sheets from a title block, you can scroll the list and still reach Apply and Cancel.',
  ]),
  nl: Object.freeze([
    'Bij het opslaan wordt de tekst die je nog aan het typen bent meegenomen, ook als het tekstvak nog open is.',
    'Op het Android-startscherm herken je Oculith Foundation aan het oranje oog.',
    'Bij het zoomen met twee vingers wis je geen inkt meer en start je geen meting.',
    'Grote tekeningen openen met minder leeswerk en ook na snel tikken zie je het juiste blad met de bijbehorende markeringen.',
    'Bij het benoemen van bladen vanuit het titelblok blijven Toepassen en Annuleren bereikbaar terwijl je door de lijst bladert.',
  ]),
});
