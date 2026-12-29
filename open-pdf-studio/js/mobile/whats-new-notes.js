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
    'Searching a very large set shows the first matches at once, marks the exact letters and lists what was found.',
    'Clear All Markups now also clears pages you have not opened yet, and one Undo brings the markups back.',
    'A page with a damaged size no longer stops the page reader.',
    'On the desktop, page readers that are not in use give their memory back after one minute.',
    'On the desktop, Help, Problem Report counts what went wrong on this computer. Nothing is sent; you choose whether to pass it on.',
  ]),
  nl: Object.freeze([
    'Zoeken in een zeer grote set toont de eerste treffers meteen, markeert de juiste letters en geeft een lijst van wat is gevonden.',
    'Alle markeringen wissen wist nu ook bladen die je nog niet hebt geopend, en met één keer Ongedaan maken zijn ze terug.',
    'Een blad met een beschadigde maat laat de paginalezer niet meer stoppen.',
    'Op de desktop geven paginalezers die niet in gebruik zijn hun geheugen na één minuut vrij.',
    'Op de desktop telt Help, Probleemrapport wat er op deze computer misging. Er wordt niets verstuurd; je kiest zelf of je het doorgeeft.',
  ]),
});
