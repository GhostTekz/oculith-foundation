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
    'The drawing stays sharp while you zoom, and tapping a markup highlights its row in the Markups list.',
    'Large drawing sets save reliably and show all their markups again after a save.',
    'A length\'s value reads upright on a turned sheet, and stays visible in other PDF apps after you move it.',
    'Markups made in another program show once, as that program drew them, after every save.',
    'The pen\'s side button picks the eraser reliably, and a single polygon or cloud shows its outline colour in Properties.',
  ]),
  nl: Object.freeze([
    'De tekening blijft scherp tijdens het zoomen, en een tik op een markering licht de regel in de lijst Markeringen op.',
    'Grote tekeningensets worden betrouwbaar opgeslagen en tonen na opslaan weer al hun markeringen.',
    'De waarde van een lengte staat rechtop op een gedraaid blad en blijft na verplaatsen zichtbaar in andere PDF-apps.',
    'Markeringen uit een ander programma verschijnen na elke opslag één keer, zoals dat programma ze tekende.',
    'De zijknop van de pen kiest betrouwbaar de gum, en één veelhoek of wolk toont in Eigenschappen zijn lijnkleur.',
  ]),
});
