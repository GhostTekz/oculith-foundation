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
    'Markup files (XFDF), XML, JSON and tool set files are no longer greyed out in the file picker on some Android versions.',
    'If you pick a file of the wrong kind, the status line says so and your drawing is left as it was.',
    'If the drawing page stops unexpectedly, the app now always opens again by itself, also on Android 11.',
    'Set Scale now takes feet and inches typed with curly marks (16’-8″) or without the inch mark (16\'-8).',
  ]),
  nl: Object.freeze([
    'Markeringsbestanden (XFDF), XML-, JSON- en gereedschapssets zijn op sommige Android-versies niet langer grijs in de bestandskiezer.',
    'Kiest u een bestand van de verkeerde soort, dan meldt de statusregel dat en blijft uw tekening zoals hij was.',
    'Stopt de tekenpagina onverwacht, dan opent de app nu altijd vanzelf opnieuw, ook op Android 11.',
    'Schaal instellen neemt nu voet en inch aan met gekrulde tekens (16’-8″) of zonder inchteken (16\'-8).',
  ]),
});
