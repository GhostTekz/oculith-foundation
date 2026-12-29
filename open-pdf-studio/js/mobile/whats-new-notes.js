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
    'Turning pages in a very large set is faster: the next pages are drawn while you look at this one.',
    'Page thumbnails of a large set load faster and no longer stop halfway.',
    'PVC conduit now starts from one support spacing for every size; your own code tables can set it by type and size.',
    'The desktop app now includes the GEOS geometry library, which finishes outlines too complex for the built-in measuring.',
    'On the desktop, Extract Pages now also works on large drawings it used to refuse.',
  ]),
  nl: Object.freeze([
    'Bladeren door een zeer grote set gaat sneller: de volgende bladen worden getekend terwijl je dit blad bekijkt.',
    'Miniaturen van een grote set laden sneller en stoppen niet meer halverwege.',
    'PVC-buis begint nu met één steunafstand voor elke maat; je eigen normtabellen kunnen die per type en maat instellen.',
    'De desktop-app bevat nu de GEOS-geometriebibliotheek, die omtrekken afmaakt die te complex zijn voor de ingebouwde meting.',
    'Op de desktop werkt Pagina\'s extraheren nu ook bij grote tekeningen die eerder werden geweigerd.',
  ]),
});
