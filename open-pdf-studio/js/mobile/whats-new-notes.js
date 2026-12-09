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
    'In a set with sheets of different sizes, each sheet now opens fitted to the screen when you turn to it.',
    'Fit Width stays Fit Width from sheet to sheet, and a zoom you set stays the same on the next sheet.',
    'Large sheets you zoom into use less memory, so turning through a big set stays steady.',
  ]),
  nl: Object.freeze([
    'In een set met bladen van verschillende formaten opent elk blad nu passend op het scherm als u ernaar bladert.',
    'Breedte passend blijft Breedte passend van blad tot blad, en een zoom die u instelt blijft gelijk op het volgende blad.',
    'Grote bladen waarop u inzoomt gebruiken minder geheugen, zodat bladeren door een grote set rustig blijft.',
  ]),
});
