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
    'Web links in a drawing now open in the tablet\'s browser, mail app or phone dialer.',
    'The run tools (conduit, cable tray, wireway, pipe and duct) are under the new Runs button on the Measure & Takeoff tab.',
    'The font list is back on the Text Box options row.',
    'A measurement that crosses two scales keeps the number saved in the file until you change it.',
    'About shows the version you have installed, and the offer to name sheets no longer covers a sheet\'s notice.',
  ]),
  nl: Object.freeze([
    'Weblinks in een tekening openen nu in de browser, de mailapp of de telefoonapp van de tablet.',
    'De leidingtools (buis, kabelgoot, kabelkanaal, leiding en kanaal) staan onder de nieuwe knop Leidingen op het tabblad Meten en opname.',
    'De lettertypelijst staat weer op de optierij van het tekstvak.',
    'Een meting over twee schalen houdt het getal dat in het bestand staat, tot u het wijzigt.',
    'Over toont de geïnstalleerde versie, en het aanbod om bladen te benoemen bedekt de melding boven een blad niet meer.',
  ]),
});
