// A web, mail or phone link from a drawing (link-open.js, link-destination.js):
// on a tablet only http, https, mailto and tel leave the app, through the
// platform's intent; anything else, an address no app takes and a failed
// open are said in words; only a tap opens a link.

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { linkVerdict, linkFailureKind, shortAddress, TABLET_LINK_SCHEMES } = await import('./link-destination.js');
const { followWebLink } = await import('./link-open.js');
const { state } = await import('../core/state.js');

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const locale = (lang) => JSON.parse(read(`../i18n/locales/${lang}/common.json`).replace(/^﻿/, ''));

test('a tablet opens web, mail and phone addresses only; elsewhere the rule is as before', () => {
  assert.deepEqual([...TABLET_LINK_SCHEMES], ['http:', 'https:', 'mailto:', 'tel:']);
  for (const url of ['https://example.com/spec.pdf', 'http://127.0.0.1:8080/', 'HTTPS://EXAMPLE.COM/', ' https://example.com/ ',
    'mailto:pm@example.com?subject=RFI%2012', 'tel:+15551234567']) {
    assert.deepEqual(linkVerdict(url, { tablet: true }), { ok: true }, url);
    assert.deepEqual(linkVerdict(url), { ok: true }, `${url} (desktop)`);
  }
  // ftp still opens on a computer, not on a tablet.
  assert.deepEqual(linkVerdict('ftp://files.example.com/a.pdf'), { ok: true });
  assert.deepEqual(linkVerdict('ftp://files.example.com/a.pdf', { tablet: true }), { ok: false, scheme: 'ftp:' });
  for (const [url, scheme] of [['file:///sdcard/Download/a.pdf', 'file:'], ['javascript:alert(1)', 'javascript:'],
    ['content://com.android.providers.downloads.documents/document/1', 'content:'], ['intent://scan/#Intent;end', 'intent:'],
    ['market://details?id=x', 'market:'], ['sms:+15551234567', 'sms:'], ['data:text/html,x', 'data:']]) {
    assert.deepEqual(linkVerdict(url, { tablet: true }), { ok: false, scheme }, url);
    assert.equal(linkVerdict(url).ok, false, `${url} (desktop)`);
  }
  for (const bad of ['', '   ', null, undefined, 7, 'a.pdf', '/sdcard/a.pdf', 'https://']) {
    assert.equal(linkVerdict(bad, { tablet: true }).ok, false, String(bad));
  }
});

test('a failed open is told apart: no app for it, refused by the native side, or failed', () => {
  assert.equal(linkFailureKind('no-app: no app on this device opens this address'), 'noApp');
  assert.equal(linkFailureKind(new Error('no-app: no app on this device opens this address')), 'noApp');
  assert.equal(linkFailureKind('This address cannot be opened from Oculith Draw.'), 'refused');
  assert.equal(linkFailureKind('Permission denied (os error 13)'), 'failed');
  assert.equal(linkFailureKind(undefined), 'failed');
  // The native answers these come from (open_target.rs).
  const rust = read('../../src-tauri/src/open_target.rs');
  assert.match(rust, /NO_APP_FOR_LINK: &str = "no-app: /);
  assert.match(rust, /REFUSED: &str = "This address cannot be opened from Oculith Draw\."/);
  assert.match(rust, /ANDROID_SCHEMES: &\[&str\] = &\["http", "https", "mailto", "tel"\]/);
});

test('the status line names an address of at most 80 characters', () => {
  assert.equal(shortAddress(' https://example.com/a '), 'https://example.com/a');
  const long = shortAddress(`https://example.com/${'x'.repeat(200)}`);
  assert.equal(long.length, 80);
  assert.ok(long.endsWith('…'));
  assert.equal(shortAddress('a\n b'), 'a b');
});

test('a tap: the address goes to the opener once, or the status line says why not', async () => {
  const opened = [];
  const said = () => state.statusMessage;
  const run = (url, open = async (u) => { opened.push(u); }) => followWebLink(url, { tablet: true, open });

  state.statusMessage = '';
  assert.equal(await run(' https://example.com/spec '), 'opened');
  assert.deepEqual(opened, ['https://example.com/spec']);
  assert.equal(said(), '', 'nothing said when it opens');

  assert.equal(await run('file:///sdcard/Download/a.pdf'), 'refused');
  assert.equal(opened.length, 1, 'a refused address never reaches the opener');
  // (The tests' i18n gives the key; the words are checked below.)
  assert.equal(said(), 'linkOpen.refused');

  assert.equal(await run('https://example.com/', async () => { throw 'no-app: no app on this device opens this address'; }), 'noApp');
  assert.equal(said(), 'linkOpen.noApp');

  assert.equal(await run('tel:+15551234567', async () => { throw new Error('boom'); }), 'failed');
  assert.equal(said(), 'linkOpen.failed');
  state.statusMessage = '';

  assert.equal(await run('mailto:pm@example.com', async () => { throw 'This address cannot be opened from Oculith Draw.'; }), 'refused');
  assert.equal(said(), 'linkOpen.refused');
  assert.equal(opened.length, 1);
});

test('the words exist in English and Dutch', () => {
  for (const lang of ['en', 'nl']) {
    const words = locale(lang).linkOpen;
    for (const key of ['refused', 'noApp', 'failed']) {
      assert.equal(typeof words?.[key], 'string', `${lang} linkOpen.${key}`);
      assert.match(words[key], /\{\{address\}\}/, `${lang} linkOpen.${key}`);
    }
  }
  const en = locale('en').linkOpen;
  assert.match(en.refused, /not a web, mail or phone address/);
  assert.match(en.noApp, /^No app on this device opens this link/);
});

test('the page wiring: a tap opens a link, a refused address keeps a target that says so, Android skips the shell', () => {
  const layer = read('./link-layer.js');
  // Opened only from the element's click (a tap, or the pen tap that clicks it).
  assert.match(layer, /function openExternalLink\(url\) \{\n\s+followWebLink\(url\);/);
  assert.equal((layer.match(/openExternalLink\(/g) || []).length, 2, 'declared once, called once: from the click handler');
  assert.match(layer, /linkEl\.addEventListener\('click', \(e\) => \{\n\s+e\.preventDefault\(\);\n\s+e\.stopPropagation\(\);\n\s+openExternalLink\(url\);/);
  // An address PDF.js does not pass on, or one a tablet refuses, gets a target whose tap says so.
  assert.match(layer, /ann\.unsafeUrl[^\n]*\n\s+bindRefusedLink\(linkEl, ann\.unsafeUrl\);/);
  assert.match(layer, /if \(!linkVerdict\(url, \{ tablet: isMobile\(\) \}\)\.ok\) \{\n\s+bindRefusedLink\(linkEl, url\);/);
  assert.doesNotMatch(layer, /\.href\s*=/, 'no href: nothing navigates inside the app');
  const platform = read('../core/platform.js');
  const open = platform.slice(platform.indexOf('export async function openExternal'));
  assert.ok(open.indexOf("if (isMobile()) {\n    await invoke('open_url', { url });") < open.indexOf('window.__TAURI__.shell'),
    'on a tablet open_url is asked before (instead of) the shell');
  // The Links panel and About go the same way.
  assert.match(read('../ui/panels/links.js'), /const openLinkUrl = \(url\) => followWebLink\(url\);/);
  assert.doesNotMatch(read('../solid/components/dialogs/AboutDialog.jsx'), /openExternal\(/);
});
