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
    'Conduit fill is now an estimate until you load your company\'s own code tables: select a conduit and press Open code tables.',
    'Comparing two revisions lines up sheets that only moved, so a shifted drawing no longer shows as changed.',
    'Recovered markups you keep for later are offered again the next time you start.',
  ]),
  nl: Object.freeze([
    'De buisvulling is nu een schatting totdat je de normtabellen van je eigen bedrijf laadt: selecteer een buis en druk op Normtabellen openen.',
    'Bij het vergelijken van twee revisies worden verschoven bladen uitgelijnd, zodat ze niet meer als gewijzigd verschijnen.',
    'Herstelde markeringen die je voor later bewaart, worden bij de volgende start opnieuw aangeboden.',
  ]),
});
