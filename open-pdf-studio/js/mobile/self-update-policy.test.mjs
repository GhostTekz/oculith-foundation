// When the Android app checks for and installs an update.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { startupCheckAllowed, hasUnsavedWork, readyBanner, releaseNotes, notesToShow, askedCheckAgain } from './self-update-policy.js';
import { WHATS_NEW } from './whats-new-notes.js';

test('the startup check follows the update-check setting (off: no request)', () => {
  assert.equal(startupCheckAllowed({ checkForUpdatesOnStart: true }), true);
  assert.equal(startupCheckAllowed({}), true, 'a profile from before the setting keeps the default');
  assert.equal(startupCheckAllowed({ checkForUpdatesOnStart: false }), false);
});

test('an unsaved document or text being typed holds the install', () => {
  assert.equal(hasUnsavedWork([{ modified: false }, { modified: false }]), false);
  assert.equal(hasUnsavedWork([{ modified: false }, { modified: true }]), true);
  assert.equal(hasUnsavedWork([], { isContentEditable: true }), true);
  assert.equal(hasUnsavedWork([], { isContentEditable: false, closest: () => null }), false);
  assert.equal(hasUnsavedWork(null), false);
});

test('the banner says whether the update waits for a save', () => {
  assert.deepEqual(readyBanner('2026.69.0', false), { version: '2026.69.0', key: 'selfUpdate.ready' });
  assert.deepEqual(readyBanner('2026.69.0', true), { version: '2026.69.0', key: 'selfUpdate.readyAfterSave' });
});

test('What\'s new shows written notes, and none for a release that carries only its build line', async () => {
  // The line a release gets when nobody wrote notes: product, version, the build's commit.
  const sha = '8f9deb5c0a1b2c3d4e5f60718293a4b5c6d7e8f9';
  assert.equal(releaseNotes(`Oculith Draw Foundation 2026.68.45 from ${sha}.`), '');
  assert.equal(releaseNotes(`Oculith Draw Foundation 2026.68.45 from ${sha}.\n`), '', 'as it is read from a file');
  assert.equal(releaseNotes(`Oculith Draw Foundation 2026.68.45 from ${sha}`), '');
  assert.equal(releaseNotes('Oculith Draw Foundation 2026.68.45 from 8f9deb5.'), '', 'a short commit id');
  assert.equal(releaseNotes('Oculith Draw 2026.69.0 from 8F9DEB5.'), '', 'another product name, capitals');
  assert.equal(releaseNotes(''), '');
  assert.equal(releaseNotes('  \n'), '');
  assert.equal(releaseNotes(null), '');
  assert.equal(releaseNotes(undefined), '');
  // Written notes show as they are, trimmed.
  assert.equal(releaseNotes('Pipe and duct runs.\nA More menu on the tablet tool row.\n'), 'Pipe and duct runs.\nA More menu on the tablet tool row.');
  assert.equal(releaseNotes('The second update.'), 'The second update.');
  // A build line with something written beside it is kept whole.
  const both = `Oculith Draw Foundation 2026.68.45 from ${sha}.\nPhotos are shown on the sheet.`;
  assert.equal(releaseNotes(both), both);
  // Sentences that only look a little like it.
  for (const said of ['Opens drawings from a folder.', 'Moved from 2026.68.44 to a new save format.', 'Version 2026.68.45 from the field team.', 'Photos 2026.68.45 from 12 sites.']) {
    assert.equal(releaseNotes(said), said, said);
  }
  // The page shows the "no notes" text in its place.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./self-update.js', import.meta.url), 'utf8');
  // (The notes now come through notesToShow: the manifest's written ones, else the version's own.)
  assert.ok(src.includes("showMessage(notes || t('selfUpdate.noNotes'), t('selfUpdate.whatsNew', { version: n.version }));"));
  for (const lang of ['en', 'nl']) {
    const all = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/common.json`, import.meta.url), 'utf8')).selfUpdate;
    assert.ok(all.noNotes.length > 10, `${lang}: selfUpdate.noNotes`);
  }
});

test('the page wires: What\'s new first, the check only behind the setting, install after a save', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./self-update.js', import.meta.url), 'utf8');
  const start = src.slice(src.indexOf('export function startAndroidSelfUpdate'));
  assert.ok(start.indexOf('whatsNew()') < start.indexOf('startupCheckAllowed'), "What's new does not wait for the setting");
  assert.ok(start.indexOf('if (!startupCheckAllowed(state.preferences))') < start.indexOf('checkForAndroidUpdate()'), 'no check with the setting off');
  assert.match(src, /async function install\(\) \{\n  if \(!canInstall\(flow\) \|\| unsaved\(\)\) return false;/, 'never installs over unsaved work');
});

test('What\'s new: written manifest notes first, else the notes this version ships, else none', () => {
  const sha = '8f9deb5c0a1b2c3d4e5f60718293a4b5c6d7e8f9';
  const build = `Oculith Draw Foundation 2026.68.50 from ${sha}.`;
  const own = { en: ['One.', ' Two. ', ''], nl: ['Een.'] };
  assert.equal(notesToShow('Written for this release.', own), 'Written for this release.', 'manifest notes someone wrote');
  assert.equal(notesToShow(build, own), 'One.\nTwo.', 'the build line is no notes: the version\'s own, one per line');
  assert.equal(notesToShow(undefined, own, 'nl'), 'Een.');
  assert.equal(notesToShow(undefined, own, 'nl-NL'), 'Een.', 'a regional language uses its base');
  assert.equal(notesToShow(undefined, own, 'de'), 'One.\nTwo.', 'a language without its own lines: English');
  assert.equal(notesToShow(undefined, { en: ['One.'], nl: [] }, 'nl'), 'One.');
  assert.equal(notesToShow(build, { en: [] }, 'en'), '', 'none written: "This update has no release notes."');
  assert.equal(notesToShow(build, { en: ['  '] }, 'nl'), '');
  assert.equal(notesToShow(null, null), '');
});

test('the notes this version ships: at most five short plain sentences, English and Dutch', () => {
  assert.deepEqual(Object.keys(WHATS_NEW).sort(), ['en', 'nl']);
  assert.ok(Object.isFrozen(WHATS_NEW) && Object.isFrozen(WHATS_NEW.en));
  for (const [lang, lines] of Object.entries(WHATS_NEW)) {
    assert.ok(lines.length <= 5, `${lang}: at most five lines (${lines.length})`);
    for (const line of lines) {
      assert.equal(typeof line, 'string');
      assert.ok(line.trim() === line && line.length > 0 && line.length <= 140, `${lang}: ${line.length} characters: ${line}`);
      assert.doesNotMatch(line, /[\n<>*_`#]|\]\(/, `${lang}: plain text, one line: ${line}`);
      assert.match(line, /[.!?]$/, `${lang}: a sentence: ${line}`);
    }
  }
  // Dutch, when it has lines, has as many as English (the same notes).
  if (WHATS_NEW.nl.length) assert.equal(WHATS_NEW.nl.length, WHATS_NEW.en.length);
  // What's new uses them; the dialog keeps the line breaks.
  const flow = readFileSync(new URL('./self-update.js', import.meta.url), 'utf8');
  assert.match(flow, /notesToShow\(n\.notes, WHATS_NEW, i18next\.language\)/);
  const css = readFileSync(new URL('../../styles/dialogs.css', import.meta.url), 'utf8');
  assert.match(css, /\.message-dialog-body p \{[^}]*white-space: pre-line;/);
});

test('a check asked for while the quiet check ran is made again only when the rollout share held the update back', () => {
  const base = { configured: true, state: 'upToDate', version: '2026.68.45', current: '2026.68.44' };
  assert.equal(askedCheckAgain({ ...base, withheld: 'rollout' }), true);
  assert.equal(askedCheckAgain({ ...base, withheld: 'hold' }), false, 'a withdrawn release is offered to nobody');
  assert.equal(askedCheckAgain(base), false, 'really up to date');
  assert.equal(askedCheckAgain({ ...base, state: 'available' }), false);
  assert.equal(askedCheckAgain({ state: 'refused', reason: 'x' }), false);
  assert.equal(askedCheckAgain(undefined), false);
});
