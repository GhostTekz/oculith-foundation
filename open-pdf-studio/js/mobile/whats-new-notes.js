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
    'On the desktop, PDF pages are drawn by a newer engine with the latest security fixes.',
    'Very deeply nested PDF files no longer close the app.',
    'On the desktop, the app asks in its own box before it installs an add-on or turns one on, and shows what is in it.',
    'On the desktop, the app asks before it changes the settings of an AI app, and changes only its own part of them.',
    'On the desktop, the app reads and writes only files and folders you opened or picked, also for CAD files.',
  ]),
  nl: Object.freeze([
    'Op de desktop tekent een nieuwere engine met de laatste beveiligingsupdates de PDF-bladen.',
    'Zeer diep geneste PDF-bestanden sluiten de app niet meer af.',
    'Op de desktop vraagt de app in een eigen venster voordat ze een add-on installeert of aanzet, en toont wat erin zit.',
    'Op de desktop vraagt de app voordat ze de instellingen van een AI-app wijzigt, en wijzigt alleen haar eigen deel daarvan.',
    'Op de desktop leest en schrijft de app alleen bestanden en mappen die u opende of koos, ook voor CAD-bestanden.',
  ]),
});
