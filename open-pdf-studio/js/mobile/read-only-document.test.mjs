// A drawing the tablet may read but not save over (read-only-document.js):
// said at open, Save makes a copy, a refused write offers a copy instead of
// the raw words; and the native side's part (DocumentPlugin.kt).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const ro = await import('./read-only-document.js');

const MEDIA = 'content://com.android.providers.media.documents/document/document%3A15';
const DOWNLOADS = 'content://com.android.providers.downloads.documents/document/msf%3A31';
const docAt = (filePath, extra = {}) => ({ filePath, fileName: 'plan.pdf', annotations: [{ id: 'a' }], ...extra });

test('the refusals of a write are told apart from other failures', () => {
  for (const words of [
    'this document is read-only here: use Save As (Media is read-only)',
    'Media is read-only',
    'open failed: EROFS (Read-only file system)',
    new Error('this document is read-only here: use Save As (Permission Denial)'),
  ]) assert.equal(ro.isReadOnlyRefusal(words), true, String(words));
  for (const words of ['no space left on device', '2048 of 4096 bytes arrived; the document was left as it was', '', null, undefined]) {
    assert.equal(ro.isReadOnlyRefusal(words), false, String(words));
  }
});

test('at open: a provider that says "not writable" makes the drawing read-only, said in words', async () => {
  const said = [];
  const doc = docAt(MEDIA);
  assert.equal(await ro.checkAccessAtOpen(doc, { info: async () => ({ uri: MEDIA, writable: false }), say: (t) => said.push(t) }), true);
  assert.equal(ro.readOnlyHere(doc), true);
  assert.equal(said.length, 1);
  assert.match(said[0], /Read-only here/u);
  assert.match(said[0], /Save makes a copy/u);
});

test('at open: a large set says the markup export, not Save As', async () => {
  const said = [];
  const doc = docAt(MEDIA);
  await ro.checkAccessAtOpen(doc, { info: async () => ({ writable: false }), say: (t) => said.push(t), large: async () => true });
  assert.match(said[0], /Export your markups as XFDF/u);
});

test('at open: writable, no answer, a failed answer or no content URI leave the drawing as it was', async () => {
  const said = [];
  const say = (t) => said.push(t);
  for (const [doc, info] of [
    [docAt(DOWNLOADS), async () => ({ writable: true })],
    [docAt(DOWNLOADS), async () => null],
    [docAt(DOWNLOADS), async () => ({})],
    [docAt(DOWNLOADS), async () => { throw new Error('no details for this document'); }],
    [docAt('/storage/emulated/0/Download/plan.pdf'), async () => ({ writable: false })],
    [docAt(MEDIA, { isUntitled: true }), async () => ({ writable: false })],
  ]) {
    assert.equal(await ro.checkAccessAtOpen(doc, { info, say }), false);
    assert.equal(ro.readOnlyHere(doc), false);
  }
  assert.deepEqual(said, []);
});

test('the read-only mark belongs to the URI: after Save As to a new document the drawing saves in place again', () => {
  const doc = docAt(MEDIA);
  ro.markReadOnly(doc);
  assert.equal(ro.readOnlyHere(doc), true);
  doc.filePath = 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fplan-copy.pdf';
  assert.equal(ro.readOnlyHere(doc), false);
});

test('Save of a read-only drawing goes to Save As with the document as it is; a large set gets the export notice', async () => {
  const doc = docAt(MEDIA);
  ro.markReadOnly(doc);
  const calls = [];
  const deps = (large) => ({
    large,
    saveAs: async (d) => { calls.push(['saveAs', d]); return true; },
    largeNotice: async (d, message) => { calls.push(['notice', d, message]); return 'export'; },
    say: (t) => calls.push(['say', t]),
  });
  assert.equal(await ro.saveReadOnly(doc, deps(false)), true);
  assert.deepEqual(calls.map((c) => c[0]), ['say', 'saveAs']);
  assert.equal(calls[1][1], doc, 'the same document, markups and all');
  calls.length = 0;
  assert.equal(await ro.saveReadOnly(doc, deps(true)), false);
  assert.deepEqual(calls.map((c) => c[0]), ['notice']);
  assert.match(calls[0][2], /too large to save as a copy/u);
});

test('a refused write: the drawing becomes read-only and a copy is offered (Save a copy last, primary)', async () => {
  const doc = docAt(DOWNLOADS);
  let asked = null;
  let saved = 0;
  const deps = (answer) => ({
    large: false,
    ask: async (q) => { asked = q; return answer; },
    saveAs: async () => { saved++; return true; },
    largeNotice: async () => null,
  });
  assert.equal(await ro.offerCopyAfterRefusal(doc, deps('copy')), true);
  assert.equal(ro.readOnlyHere(doc), true);
  assert.equal(saved, 1);
  assert.match(asked.title, /Read-only here/u);
  assert.doesNotMatch(asked.message, /Failed to save PDF|Media is read-only/u);
  assert.deepEqual(asked.choices.map((c) => c.id), ['cancel', 'copy']);
  assert.equal(asked.choices.at(-1).primary, true);
  assert.equal(await ro.offerCopyAfterRefusal(doc, deps('cancel')), false);
  assert.equal(await ro.offerCopyAfterRefusal(doc, deps(null)), false);
  assert.equal(saved, 1);
});

test('the words exist in English and Dutch alike', () => {
  const en = JSON.parse(readFileSync(new URL('../i18n/locales/en/common.json', import.meta.url), 'utf8')).readOnlyHere;
  const nl = JSON.parse(readFileSync(new URL('../i18n/locales/nl/common.json', import.meta.url), 'utf8')).readOnlyHere;
  const keys = Object.keys(ro.readOnlyWords());
  assert.deepEqual(Object.keys(en).sort(), [...keys].sort());
  assert.deepEqual(Object.keys(nl).sort(), [...keys].sort());
  for (const k of keys) assert.equal(en[k], ro.readOnlyWords()[k], `en ${k} = the default`);
});

test('the open and save paths use it (loader, saver)', () => {
  const loader = readFileSync(new URL('../pdf/loader.js', import.meta.url), 'utf8');
  const saver = readFileSync(new URL('../pdf/saver.js', import.meta.url), 'utf8');
  assert.match(loader, /ro\.checkAccessAtOpen\(doc, \{\s+info: platform\.mobileDocumentInfo/);
  const save = saver.slice(saver.indexOf('export async function savePDF('), saver.indexOf('async function savePDFNow('));
  assert.ok(save.indexOf('ro.readOnlyHere(activeDoc)') < save.indexOf('tooLargeToSaveOnTablet(activeDoc)'), 'before the large-set rule');
  assert.match(save, /if \(!saveAsPath && isMobilePlatform\(\)\)/, 'Save only; Save As is the copy itself');
  assert.match(saver, /if \(ro\.isReadOnlyRefusal\(error\)\) \{\s+ro\.markReadOnly\(activeDoc\);/);
});

test('native: every write refusal reaches the page in the read-only words; the media store is read-only up to Android 11', () => {
  const kt = readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/com/ghosttekz/ocudraw/community/DocumentPlugin.kt', import.meta.url), 'utf8');
  assert.match(kt, /const val READ_ONLY_HERE = "this document is read-only here: use Save As"/);
  assert.match(kt, /const val MEDIA_DOCUMENTS_AUTHORITY = "com\.android\.providers\.media\.documents"/);
  assert.match(kt, /private fun writable\(uri: Uri\): Boolean \{[^}]*if \(uri\.authority == MEDIA_DOCUMENTS_AUTHORITY && android\.os\.Build\.VERSION\.SDK_INT <= android\.os\.Build\.VERSION_CODES\.R\) return false/s);
  assert.match(kt, /private fun writable\(uri: Uri\): Boolean \{[^}]*if \(uri\.authority == "\$\{activity\.packageName\}\.fileprovider"\) return true/s, 'the app\'s own copy is writable');
  const writable = kt.slice(kt.indexOf('private fun writable(uri: Uri): Boolean {'), kt.indexOf('private fun writable(uri: Uri): Boolean {') + 1200);
  assert.match(writable, /return activity\.checkUriPermission\(\s+uri, Process\.myPid\(\), Process\.myUid\(\), Intent\.FLAG_GRANT_WRITE_URI_PERMISSION\s+\) == PackageManager\.PERMISSION_GRANTED\s+\}/, 'read-only only without a write grant');
  assert.doesNotMatch(writable, /FLAG_SUPPORTS_WRITE/, 'the provider\'s write flag is not consulted (the media store writes without it)');
  assert.match(kt, /if \(e is IllegalArgumentException \|\| e\.message\?\.contains\("read-only", ignoreCase = true\) == true\)/);
  assert.match(kt, /invoke\.failed\("writeCommit", since, readOnlyWords\(e\) \?: e\.message/);
  assert.match(kt, /invoke\.failed\("appendCommit", since, readOnlyWords\(e\) \?: e\.message/);
  assert.match(kt, /invoke\.reject\(readOnlyWords\(e\) \?: e\.message/);
  assert.equal((kt.match(/"\$READ_ONLY_HERE \(\$\{e\.message\}\)"/g) || []).length, 4, 'three SecurityException branches and readOnlyWords');
  for (const words of kt.match(/this document is read-only here[^"]*/g) || []) assert.ok(ro.isReadOnlyRefusal(words), words);
});
