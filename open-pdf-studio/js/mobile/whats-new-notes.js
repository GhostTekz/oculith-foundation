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
    'A drawing that can only be read here (such as from Documents on Android 11) says so, and Save makes a copy with your markups.',
    'Snapping finds the grid crossing you aim at, also among dense hatching, and stores the same point from every side.',
    'Measurements on very large sheets that use a page unit now give the right value in other PDF apps too.',
    'With a keyboard, Ctrl+F puts the cursor back in the Find field when the Find bar is already open.',
    'Measurements from another program keep their own scale when saved, and drawings an earlier save made unsaveable open and save again.',
  ]),
  nl: Object.freeze([
    'Een tekening die hier alleen leesbaar is (zoals uit Documenten op Android 11) meldt dat, en Opslaan maakt een kopie met uw markeringen.',
    'Snappen vindt het rasterkruispunt waar u op mikt, ook tussen dichte arcering, en slaat vanaf elke kant hetzelfde punt op.',
    'Metingen op zeer grote bladen met een pagina-eenheid geven nu ook in andere PDF-apps de juiste waarde.',
    'Met een toetsenbord zet Ctrl+F de cursor terug in het zoekveld als de zoekbalk al open is.',
    'Metingen uit een ander programma houden bij opslaan hun eigen schaal, en door eerder opslaan vastgelopen tekeningen bewaren weer.',
  ]),
});
