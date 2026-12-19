// What the Android self-update shows while it works, and what it says when
// Android needs the person or the install does not happen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import {
  initialFlow, flowReduce, bannerView, running, canInstall, needsStatus, downloadPercent, checkCall,
  STATUS_POLL_MS, INSTALL_WAIT_MS, PERMISSION_WAIT_MS,
} from './self-update-flow.js';
import { updateFailure, updateFailureText } from './self-update-failures.js';

const AVAILABLE = { configured: true, state: 'available', version: '2026.68.45', size: 36_000_000, current: '2026.68.44' };
const play = (events, from = initialFlow()) => events.reduce(flowReduce, from);
const view = (flow, opts) => bannerView(flow, opts);
const textKey = (flow, opts) => view(flow, opts)?.text?.key;
// A downloaded update, ready to install.
const ready = (manual = false) => play([{ type: 'check', manual }, { type: 'checked', result: AVAILABLE }, { type: 'downloaded', version: '2026.68.45' }]);
// The installer has it.
const committed = () => play([{ type: 'install' }, { type: 'installResult', result: { state: 'committed', session: 7 } }], ready());
const status = (s, dt = STATUS_POLL_MS) => ({ type: 'status', status: s, dt });
const WAITING = { state: 'committed', front: true, allowed: true };

test('a check asked for shows at once: checking, the download with its share, then the update is ready', () => {
  let f = flowReduce(initialFlow(), { type: 'check', manual: true });
  assert.equal(f.phase, 'checking');
  assert.deepEqual(view(f), { state: 'checking', role: 'status', text: { key: 'selfUpdate.checking', options: {} }, bar: { value: null }, action: null });

  f = flowReduce(f, { type: 'checked', result: AVAILABLE });
  assert.equal(f.phase, 'downloading');
  assert.deepEqual(view(f).text, { key: 'selfUpdate.downloading', options: { version: '2026.68.45', percent: 0 } });
  assert.deepEqual(view(f).bar, { value: 0 });
  assert.equal(view(f).action, null, 'nothing to tap while it downloads');

  f = flowReduce(f, { type: 'progress', received: 9_000_000, total: 36_000_000 });
  assert.equal(view(f).text.options.percent, 25);
  assert.equal(view(f).bar.value, 0.25);
  f = flowReduce(f, { type: 'progress', received: 35_999_999, total: 36_000_000 });
  assert.equal(view(f).text.options.percent, 99, 'not 100 % before the last byte');

  f = flowReduce(f, { type: 'downloaded', version: '2026.68.45' });
  assert.equal(f.phase, 'ready');
  assert.equal(f.ready, '2026.68.45');
  assert.deepEqual(view(f), { state: 'ready', role: 'status', text: { key: 'selfUpdate.ready', options: { version: '2026.68.45' } }, bar: null,
    action: { key: 'selfUpdate.installNow', run: 'install' } });
  assert.equal(textKey(f, { unsaved: true }), 'selfUpdate.readyAfterSave');
});

test('the check at start stays quiet until its download is done', () => {
  let f = flowReduce(initialFlow(), { type: 'check', manual: false });
  assert.equal(view(f), null);
  f = flowReduce(f, { type: 'checked', result: AVAILABLE });
  f = flowReduce(f, { type: 'progress', received: 1_000_000, total: 36_000_000 });
  assert.equal(f.phase, 'downloading');
  assert.equal(view(f), null);
  f = flowReduce(f, { type: 'downloaded', version: '2026.68.45' });
  assert.equal(textKey(f), 'selfUpdate.ready');
});

test('a second tap while it runs shows the step under way and starts nothing', () => {
  // The quiet check at start is downloading; Help ▸ Check for Updates is tapped.
  let f = play([{ type: 'check', manual: false }, { type: 'checked', result: AVAILABLE }, { type: 'progress', received: 18_000_000, total: 36_000_000 }]);
  assert.equal(running(f), true);
  f = flowReduce(f, { type: 'check', manual: true });
  assert.equal(f.phase, 'downloading', 'the download goes on');
  assert.equal(f.received, 18_000_000);
  assert.equal(f.manual, true, 'and counts as asked for from here on');
  assert.equal(view(f).text.options.percent, 50);

  // The banner was closed while it installs; a tap brings the same step back.
  f = flowReduce(committed(), { type: 'close' });
  assert.equal(view(f), null);
  const again = flowReduce(f, { type: 'check', manual: true });
  assert.equal(again.phase, 'installing');
  assert.equal(again.committed, true);
  assert.equal(textKey(again), 'selfUpdate.installing');

  // A quiet check never joins in.
  assert.equal(flowReduce(f, { type: 'check', manual: false }), f);
});

test('a call to check starts one, joins the quiet check at start to tell its outcome, or only shows what runs', () => {
  assert.equal(checkCall(initialFlow(), true, false), 'start');
  assert.equal(checkCall(initialFlow(), false, false), 'start');
  assert.equal(checkCall(ready(), true, false), 'start', 'a downloaded update: check again');
  const quiet = play([{ type: 'check', manual: false }, { type: 'checked', result: AVAILABLE }]);
  assert.equal(checkCall(quiet, true, true), 'join', 'the first tap during the check at start gets its outcome');
  assert.equal(checkCall(flowReduce(quiet, { type: 'check', manual: true }), true, true), 'show', 'the next tap only shows it');
  assert.equal(checkCall(quiet, false, true), 'show');
  const asked = play([{ type: 'check', manual: true }]);
  assert.equal(checkCall(asked, true, true), 'show', 'the first tap tells the outcome; a second one does not tell it twice');
  // An install under way: nothing to join, the step shows.
  assert.equal(checkCall(committed(), true, false), 'show');
  const failed = play([{ type: 'install' }, { type: 'installFailed', reason: 'x' }], ready());
  assert.equal(checkCall(failed, true, false), 'start', 'after a failure a check starts over');
});

test('the download only moves forward and never past the whole', () => {
  let f = play([{ type: 'check', manual: true }, { type: 'checked', result: AVAILABLE }]);
  f = flowReduce(f, { type: 'progress', received: 20_000_000, total: 36_000_000 });
  const back = flowReduce(f, { type: 'progress', received: 10_000_000, total: 36_000_000 });
  assert.equal(back, f, 'an older report changes nothing');
  f = flowReduce(f, { type: 'progress', received: 99_000_000, total: 36_000_000 });
  assert.equal(f.received, 36_000_000);
  assert.equal(downloadPercent(f), 100);
  assert.equal(downloadPercent({ received: 5, total: 0 }), 0, 'no size known: no share');
  // A report outside a download is ignored.
  const idle = initialFlow();
  assert.equal(flowReduce(idle, { type: 'progress', received: 1, total: 2 }), idle);
});

test('nothing newer, or a check that fails: the banner goes; a download kept from before stays installable only if it is still the update', () => {
  let f = play([{ type: 'check', manual: true }, { type: 'checked', result: { configured: true, state: 'upToDate', current: '2026.68.45' } }]);
  assert.equal(f.phase, 'idle');
  assert.equal(view(f), null);
  f = play([{ type: 'check', manual: true }, { type: 'checked', result: { configured: false, state: 'off' } }]);
  assert.equal(f.phase, 'idle');
  f = play([{ type: 'check', manual: true }, { type: 'failed' }]);
  assert.equal(f.phase, 'idle');
  assert.equal(view(f), null);
  f = play([{ type: 'check', manual: true }, { type: 'checked', result: AVAILABLE }, { type: 'progress', received: 5, total: 10 }, { type: 'failed' }]);
  assert.equal(f.phase, 'idle');

  // An update is ready; a new check cannot reach the server: it is still ready.
  f = play([{ type: 'check', manual: true }, { type: 'failed' }], ready());
  assert.equal(f.phase, 'ready');
  assert.equal(canInstall(f), true);
  assert.equal(textKey(f), 'selfUpdate.ready');
  // The server now says there is nothing newer: the download is no longer the update.
  f = play([{ type: 'check', manual: true }, { type: 'checked', result: { configured: true, state: 'upToDate' } }], ready());
  assert.equal(f.phase, 'idle');
  assert.equal(f.ready, '');
  // A newer one than the download: the old one is dropped, also when the new download fails.
  f = play([{ type: 'check', manual: true }, { type: 'checked', result: { ...AVAILABLE, version: '2026.68.46' } }, { type: 'failed' }], ready());
  assert.equal(f.phase, 'idle');
  assert.equal(canInstall(f), false);
  // The same one again: kept through a failed download.
  f = play([{ type: 'check', manual: true }, { type: 'checked', result: AVAILABLE }, { type: 'failed' }], ready());
  assert.equal(f.phase, 'ready');
});

test('installing shows from the tap on; once the installer has the update the page asks what became of it', () => {
  let f = flowReduce(ready(), { type: 'install' });
  assert.equal(f.phase, 'installing');
  assert.deepEqual(view(f), { state: 'installing', role: 'status', text: { key: 'selfUpdate.installing', options: { version: '2026.68.45' } },
    bar: { value: null }, action: null });
  assert.equal(needsStatus(f), false, 'not before the installer has it');
  assert.equal(canInstall(f), false, 'a second install cannot start beside it');
  assert.equal(flowReduce(f, { type: 'install' }), f);
  f = flowReduce(f, { type: 'installResult', result: { state: 'committed', session: 7 } });
  assert.equal(f.committed, true);
  assert.equal(needsStatus(f), true);
  // Nothing to install: no install.
  const idle = initialFlow();
  assert.equal(flowReduce(idle, { type: 'install' }), idle);
});

test('an install that fails before the installer has it is said, with Try again', () => {
  const f = play([{ type: 'install' }, { type: 'installFailed', reason: 'not a downloaded update' }], ready());
  assert.equal(f.phase, 'failed');
  assert.deepEqual(view(f), { state: 'failed', role: 'alert',
    text: { failure: { stage: 'install', code: '', reason: 'not a downloaded update', version: '2026.68.45' } }, bar: null,
    action: { key: 'selfUpdate.tryAgain', run: 'install' } });
  assert.equal(canInstall(f), true);
  assert.equal(flowReduce(f, { type: 'install' }).phase, 'installing', 'Try again installs again');
});

test('no answer from Android while the app stays open and in front is said after the wait, never left silent', () => {
  let f = committed();
  const ticks = INSTALL_WAIT_MS / STATUS_POLL_MS;
  for (let i = 0; i < ticks - 1; i++) f = flowReduce(f, status(WAITING));
  assert.equal(f.phase, 'installing');
  assert.equal(f.waited, INSTALL_WAIT_MS - STATUS_POLL_MS);
  f = flowReduce(f, status(WAITING));
  assert.equal(f.phase, 'failed');
  assert.deepEqual(f.failure, { stage: 'install', code: 'noAnswer', reason: '' });
  assert.equal(updateFailure({ ...f.failure }).key, 'selfUpdate.fail.noAnswer');
  assert.equal(view(f).action.run, 'install');
  assert.equal(needsStatus(f), false, 'the asking stops');
});

test('the wait does not count while another window is in front, and a sleeping page does not count its sleep', () => {
  let f = committed();
  for (let i = 0; i < 500; i++) f = flowReduce(f, status({ state: 'committed', front: false }));
  assert.equal(f.phase, 'installing');
  assert.equal(f.waited, 0);
  // Ten minutes between two answers count as two steps at most.
  f = flowReduce(f, status(WAITING, 600_000));
  assert.equal(f.waited, 2 * STATUS_POLL_MS);
  f = flowReduce(f, status(WAITING, -50));
  assert.equal(f.waited, 2 * STATUS_POLL_MS);
  // A status that cannot be read still counts as waiting in front.
  f = flowReduce(f, status({ unread: 'plugin gone' }));
  assert.equal(f.waited, 3 * STATUS_POLL_MS);
  f = flowReduce(f, status(null));
  assert.equal(f.waited, 4 * STATUS_POLL_MS);
});

test('an install Android turns down is said with its reason, in plain words by its kind', () => {
  const keys = { aborted: 'cancelled', blocked: 'blocked', conflict: 'conflict', incompatible: 'incompatible', invalid: 'invalid',
    storage: 'installStorage', failure: 'install', timeout: 'install' };
  for (const [code, key] of Object.entries(keys)) {
    const f = flowReduce(committed(), status({ state: 'failed', code, status: 5, message: 'INSTALL_FAILED_X: why', front: true }));
    assert.equal(f.phase, 'failed', code);
    assert.deepEqual(f.failure, { stage: 'install', code, reason: 'INSTALL_FAILED_X: why' });
    assert.equal(updateFailure(f.failure).key, `selfUpdate.fail.${key}`, code);
    assert.equal(view(f).state, 'failed');
    assert.equal(view(f).role, 'alert');
    assert.deepEqual(view(f).action, { key: 'selfUpdate.tryAgain', run: 'install' });
    assert.equal(needsStatus(f), false);
  }
  // A plain failure is still worded by what Android said.
  assert.equal(updateFailure({ stage: 'install', code: 'failure', reason: 'INSTALL_FAILED_INSUFFICIENT_STORAGE' }).key, 'selfUpdate.fail.installStorage');
  // The code only words an install.
  assert.equal(updateFailure({ stage: 'download', code: 'conflict', reason: 'x' }).key, 'selfUpdate.fail.download');
  // The reason follows the plain message.
  const t = (k, o) => (k === 'selfUpdate.fail.details' ? `Details: ${o.detail}` : `[${k} ${o.version}]`);
  assert.equal(updateFailureText({ stage: 'install', code: 'conflict', reason: 'signatures do not match', version: '2026.68.45' }, t),
    '[selfUpdate.fail.conflict 2026.68.45]\n\nDetails: signatures do not match');
});

test("Android's confirmation: said while it waits, counted as answered once the app is in front again", () => {
  // Shown by the app, in front of it now.
  let f = flowReduce(committed(), status({ state: 'confirm', opened: true, canOpen: true, front: false }));
  assert.equal(f.phase, 'confirm');
  assert.deepEqual(view(f), { state: 'action', role: 'alert', text: { key: 'selfUpdate.confirm', options: { version: '2026.68.45' } }, bar: null,
    action: { key: 'selfUpdate.confirmShow', run: 'confirm' } });
  // However long the person looks at it: no timeout.
  for (let i = 0; i < 1000; i++) f = flowReduce(f, status({ state: 'confirm', opened: true, canOpen: true, front: false }));
  assert.equal(f.phase, 'confirm');
  assert.equal(needsStatus(f), true);
  // Back in front, no refusal: the install runs.
  f = flowReduce(f, status({ state: 'confirm', opened: true, canOpen: true, front: true }));
  assert.equal(f.phase, 'installing');
  assert.equal(f.answered, true);
  assert.equal(textKey(f), 'selfUpdate.installing');
  // Android still reports the same pending answer: the page does not go back to asking.
  f = flowReduce(f, status({ state: 'confirm', opened: true, canOpen: true, front: true }));
  assert.equal(f.phase, 'installing');
  assert.equal(f.waited, STATUS_POLL_MS, 'and the wait for the outcome counts');
  // Cancelled after all: Android says so.
  f = flowReduce(f, status({ state: 'failed', code: 'aborted', message: 'INSTALL_FAILED_ABORTED: User rejected permissions', front: true }));
  assert.equal(f.phase, 'failed');
  assert.equal(updateFailure(f.failure).key, 'selfUpdate.fail.cancelled');
});

test("a confirmation that is not in front yet waits with a button to show it, without a timeout", () => {
  // The answer came while the app was not in front: kept, not shown yet.
  let f = flowReduce(committed(), status({ state: 'confirm', opened: false, canOpen: true, front: true }));
  assert.equal(f.phase, 'confirm');
  assert.equal(f.away, false);
  for (let i = 0; i < 1000; i++) f = flowReduce(f, status({ state: 'confirm', opened: false, canOpen: true, front: true }));
  assert.equal(f.phase, 'confirm', 'in front without the question having been in front: still asking');
  assert.equal(view(f).action.run, 'confirm');
  // Another window in front before the question was shown is not the question.
  f = flowReduce(f, status({ state: 'confirm', opened: false, canOpen: true, front: false }));
  f = flowReduce(f, status({ state: 'confirm', opened: false, canOpen: true, front: true }));
  assert.equal(f.phase, 'confirm');
  // The person taps Show the question; it opens.
  f = flowReduce(f, { type: 'confirmOpened', result: { opened: true } });
  assert.equal(f.phase, 'confirm');
  assert.equal(f.opened, true);
  f = flowReduce(f, status({ state: 'confirm', opened: true, canOpen: true, front: false }));
  f = flowReduce(f, status({ state: 'confirm', opened: true, canOpen: true, front: true }));
  assert.equal(f.phase, 'installing');
});

test('a confirmation that cannot be shown is said, with what to do and Try again', () => {
  const asked = flowReduce(committed(), status({ state: 'confirm', opened: false, canOpen: true, front: true }));
  for (const f of [
    flowReduce(asked, { type: 'confirmOpened', result: { opened: false, error: 'not allowed' } }),
    flowReduce(asked, status({ state: 'confirm', opened: false, canOpen: true, openError: 'not allowed', front: true })),
    flowReduce(committed(), status({ state: 'confirm', opened: false, canOpen: false, front: true })),
  ]) {
    assert.equal(f.phase, 'confirmHidden');
    assert.deepEqual(view(f), { state: 'action', role: 'alert', text: { key: 'selfUpdate.confirmHidden', options: { version: '2026.68.45' } }, bar: null,
      action: { key: 'selfUpdate.tryAgain', run: 'install' } });
    assert.equal(needsStatus(f), false);
    assert.equal(canInstall(f), true);
  }
});

test('"install unknown apps": explained while the setting is open; allowed installs by itself, not allowed says so once', () => {
  let f = play([{ type: 'install' }, { type: 'installResult', result: { state: 'permission' } }], ready());
  assert.equal(f.phase, 'permission');
  assert.deepEqual(view(f), { state: 'hint', role: 'status', text: { key: 'selfUpdate.allowInstall', options: { version: '2026.68.45' } }, bar: null, action: null });
  assert.equal(needsStatus(f), true);
  assert.equal(canInstall(f), false);
  // The setting is in front.
  f = flowReduce(f, status({ state: 'none', front: false, allowed: false }));
  assert.equal(f.phase, 'permission');
  assert.equal(f.away, true);

  // Back, allowed: the install starts by itself, once.
  const allowed = flowReduce(f, status({ state: 'none', front: true, allowed: true }));
  assert.equal(allowed.effect, 'install');
  assert.equal(canInstall(allowed), true);
  const started = flowReduce(allowed, { type: 'install' });
  assert.equal(started.phase, 'installing');
  assert.equal(started.effect, null, 'asked for once');

  // Back, not allowed: said, with Try again; the setting is not opened again by itself.
  const refused = flowReduce(f, status({ state: 'none', front: true, allowed: false }));
  assert.equal(refused.phase, 'notAllowed');
  assert.equal(refused.effect, null);
  assert.deepEqual(view(refused), { state: 'action', role: 'alert', text: { key: 'selfUpdate.notAllowed', options: { version: '2026.68.45' } }, bar: null,
    action: { key: 'selfUpdate.tryAgain', run: 'install' } });
  assert.equal(needsStatus(refused), false);
  assert.equal(flowReduce(refused, { type: 'install' }).phase, 'installing');
});

test('a setting that never came in front is not waited for long', () => {
  let f = play([{ type: 'install' }, { type: 'installResult', result: { state: 'permission' } }], ready());
  const ticks = PERMISSION_WAIT_MS / STATUS_POLL_MS;
  for (let i = 0; i < ticks - 1; i++) f = flowReduce(f, status({ state: 'none', front: true, allowed: false }));
  assert.equal(f.phase, 'permission');
  f = flowReduce(f, status({ state: 'none', front: true, allowed: false }));
  assert.equal(f.phase, 'notAllowed');
  // The page going out of sight counts as the setting in front (self-update.js says so when it is hidden).
  f = play([{ type: 'install' }, { type: 'installResult', result: { state: 'permission' } }, status({ front: false }, 0)], ready());
  assert.equal(f.away, true);
  assert.equal(flowReduce(f, status({ unread: 'x' })).phase, 'notAllowed', 'back, and nothing says it is allowed');
});

test('installed: nothing more is waited for', () => {
  let f = flowReduce(committed(), status({ state: 'success', front: true }));
  for (let i = 0; i < 1000; i++) f = flowReduce(f, status({ state: 'success', front: true }));
  assert.equal(f.phase, 'installing');
  assert.equal(f.waited, 0);
});

test('the banner can be closed and comes back with the same step; a status outside an install changes nothing', () => {
  let f = flowReduce(ready(), { type: 'close' });
  assert.equal(view(f), null);
  assert.equal(f.phase, 'ready');
  f = flowReduce(f, { type: 'show' });
  assert.equal(textKey(f), 'selfUpdate.ready');
  const idle = initialFlow();
  assert.equal(flowReduce(idle, { type: 'show' }), idle, 'nothing to show');
  assert.equal(flowReduce(idle, status({ state: 'failed', code: 'conflict' })), idle);
  const r = ready();
  assert.equal(flowReduce(r, status({ state: 'failed', code: 'conflict' })), r);
  assert.equal(flowReduce(r, { type: 'unknown' }), r);
  // What may run when.
  for (const [phase, runs, installs] of [['idle', false, false], ['checking', true, false], ['downloading', true, false], ['ready', false, true],
    ['installing', true, false], ['permission', true, false], ['notAllowed', false, true], ['confirm', true, false],
    ['confirmHidden', false, true], ['failed', false, true]]) {
    assert.equal(running({ ...r, phase }), runs, phase);
    assert.equal(canInstall({ ...r, phase }), installs, phase);
  }
  assert.equal(canInstall({ ...r, phase: 'failed', ready: '' }), false, 'nothing downloaded: nothing to install');
});

test('every text the banner can show exists in English and Dutch with its values', () => {
  const wanted = { checking: [], downloading: ['version', 'percent'], installing: ['version'], notAllowed: ['version'], confirm: ['version'],
    confirmShow: [], confirmHidden: ['version'], allowInstall: ['version'], ready: ['version'], readyAfterSave: ['version'], installNow: [], tryAgain: [] };
  for (const lang of ['en', 'nl']) {
    const all = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/common.json`, import.meta.url), 'utf8')).selfUpdate;
    for (const [key, values] of Object.entries(wanted)) {
      assert.equal(typeof all[key], 'string', `${lang}: selfUpdate.${key}`);
      for (const v of values) assert.ok(all[key].includes(`{{${v}}}`), `${lang}: selfUpdate.${key} carries {{${v}}}`);
    }
    // What the person has to do is a whole sentence about what to do.
    for (const key of ['notAllowed', 'confirm', 'confirmHidden']) assert.ok(all[key].length >= 60, `${lang}: selfUpdate.${key}`);
  }
  // Every key a state can show is one of them.
  const r = ready();
  const shown = ['checking', 'downloading', 'ready', 'installing', 'permission', 'notAllowed', 'confirm', 'confirmHidden']
    .flatMap((phase) => { const v = view({ ...r, phase }); return [v.text.key, v.action?.key].filter(Boolean); });
  for (const key of shown) assert.ok(key.replace('selfUpdate.', '') in wanted, key);
});

test('before and while an update installs, the banner says that the app closes and has to be opened again', () => {
  // Android ends the app to replace it and may refuse to start it again:
  // nothing but these words tells the person what happened.
  const says = { en: [/\bThe app closes\b/u, /\bopen the app again afterwards\b/u], nl: [/\bDe app sluit\b/u, /\bopen de app daarna opnieuw\b/u] };
  for (const [lang, [closes, reopen]] of Object.entries(says)) {
    const all = JSON.parse(readFileSync(new URL(`../i18n/locales/${lang}/common.json`, import.meta.url), 'utf8')).selfUpdate;
    for (const key of ['downloading', 'ready', 'readyAfterSave', 'installing']) {
      assert.match(all[key], closes, `${lang}: selfUpdate.${key}`);
      assert.match(all[key], reopen, `${lang}: selfUpdate.${key}`);
    }
  }
  // Those are the texts on screen until Android has the update. A check asked for installs
  // straight after its download, and Android may end the app a second or two after it got the
  // update: the download's own text has to say it, the installing text alone is on screen too briefly.
  let f = play([{ type: 'check', manual: true }, { type: 'checked', result: AVAILABLE }]);
  assert.equal(textKey(f), 'selfUpdate.downloading');
  // Then ready (with and without unsaved work), and installing, which shows before the hand-over.
  f = ready();
  assert.equal(textKey(f), 'selfUpdate.ready');
  assert.equal(textKey(f, { unsaved: true }), 'selfUpdate.readyAfterSave');
  f = flowReduce(f, { type: 'install' });
  assert.equal(f.committed, false, 'shown before Android has the update');
  assert.equal(f.shown, true);
  assert.equal(textKey(f), 'selfUpdate.installing');
  f = flowReduce(f, { type: 'installResult', result: { state: 'committed' } });
  assert.equal(f.committed, true);
  assert.equal(textKey(f), 'selfUpdate.installing', 'and it stays until the app is replaced');
});

// ── The page, the native commands and the updater name the same things ──
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const PAGE = read('./self-update.js');
const RUST = read('../../src-tauri/src/mobile_update.rs');
const KOTLIN = '../../src-tauri/gen/android/updater/src/main/java/com/ghosttekz/ocudraw/community/update/';

test('every native call of the page is a registered command, and every updater command it reaches exists', () => {
  const calls = [...new Set([...PAGE.matchAll(/invoke\('(mobile_update_[a-z_]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(calls, ['mobile_update_check', 'mobile_update_confirm', 'mobile_update_download', 'mobile_update_install',
    'mobile_update_status', 'mobile_update_whats_new']);
  const lib = read('../../src-tauri/src/lib.rs');
  for (const c of calls) {
    assert.match(RUST, new RegExp(`#\\[tauri::command\\]\\s*pub async fn ${c}\\(`), `${c} is a command`);
    assert.ok(lib.includes(`mobile_update::${c},`), `${c} is registered`);
  }
  // The updater's methods the commands call by name.
  const methods = [...RUST.matchAll(/pub const [A-Z_]+: &str = "([A-Za-z]+)";/g)].map((m) => m[1]).sort();
  assert.deepEqual(methods, ['install', 'installStatus', 'openConfirmation']);
  const plugin = read(`${KOTLIN}UpdatePlugin.kt`);
  for (const m of methods) assert.match(plugin, new RegExp(`@Command\\s+fun ${m}\\(invoke: Invoke\\)`), `UpdatePlugin.${m}`);
  // What the page reads of the status is what the updater writes.
  for (const field of ['state', 'code', 'message', 'opened', 'openError', 'canOpen', 'front', 'allowed']) {
    assert.ok(plugin.includes(`.put("${field}", `), `installStatus gives ${field}`);
  }
  const ledger = read(`${KOTLIN}InstallLedger.kt`);
  for (const word of ['none', 'committed', 'confirm', 'failed', 'success', 'blocked', 'aborted', 'invalid', 'conflict', 'storage', 'incompatible']) {
    assert.ok(ledger.includes(`"${word}"`), `the ledger says "${word}"`);
  }
});

test('the receiver only writes the answer down; the confirmation is started from the activity', () => {
  const receiver = read(`${KOTLIN}UpdateStatusReceiver.kt`);
  assert.doesNotMatch(receiver, /startActivity|FLAG_ACTIVITY_NEW_TASK/);
  assert.match(receiver, /UpdateInstall\.ledger\.answered\(session, status, message, confirm\)/);
  const plugin = read(`${KOTLIN}UpdatePlugin.kt`);
  assert.match(plugin, /activity\.startActivity\(confirm\)/);
  assert.match(plugin, /override fun onResume\(\) \{\s*inFront = true\s*(\/\/[^\n]*\s*)*showConfirmation\(false\)/);
  // The session is on record before it is committed: the answer may come at once.
  assert.ok(plugin.indexOf('UpdateInstall.ledger.handedOver(id)') < plugin.indexOf('session.commit('));
  assert.ok(plugin.indexOf('UpdateInstall.ledger.handedOver(id)') > 0);
});

test("Android's confirmation can be forced only from the test hook, and only towards stricter", () => {
  const users = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const at = new URL(`${e.name}${e.isDirectory() ? '/' : ''}`, dir);
      if (e.isDirectory()) walk(at);
      else if (/\.(js|jsx|ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) && readFileSync(at, 'utf8').includes('requireInstallConfirmation')) {
        users.push(at.pathname.split('/js/').pop());
      }
    }
  };
  walk(new URL('../', import.meta.url));
  assert.deepEqual(users.sort(), ['core/test-hooks.js', 'mobile/self-update.js']);
  assert.match(PAGE, /invoke\('mobile_update_install', \{ confirm: askConfirmation \}\)/);
  assert.equal([...PAGE.matchAll(/askConfirmation = /g)].length, 2, 'set where it is declared (off) and by the hook');
  assert.match(PAGE, /let askConfirmation = false;/);
  const plugin = read(`${KOTLIN}UpdatePlugin.kt`);
  assert.match(plugin, /if \(args\.confirm\) PackageInstaller\.SessionParams\.USER_ACTION_REQUIRED\s+else PackageInstaller\.SessionParams\.USER_ACTION_NOT_REQUIRED/);
  assert.match(RUST, /"confirm": confirm\.unwrap_or\(false\)/);
});

test('what is downloaded and how it is checked is as it was', () => {
  // The page still checks, downloads and installs through the same three commands, in that order.
  const order = ['mobile_update_check', 'mobile_update_download', 'mobile_update_install'].map((c) => PAGE.indexOf(`invoke('${c}'`));
  assert.ok(order.every((i) => i > 0));
  const run = PAGE.slice(PAGE.indexOf('async function checkAndDownload'), PAGE.indexOf('export async function checkForAndroidUpdate'));
  assert.ok(run.indexOf("invoke('mobile_update_check'") > 0);
  assert.ok(run.indexOf("invoke('mobile_update_check'") < run.indexOf('await download()'));
  assert.ok(run.indexOf('await download()') < run.indexOf('await install()'));
  // The install still hands over only a file whose sum is the signed one.
  assert.match(RUST, /if sha != manifest\.sha256\.to_ascii_lowercase\(\) \{\s*return Err\("the downloaded APK does not match the manifest"\.into\(\)\);/);
});

test("the updater's lines in the system log hold the step and the update's own facts, nothing else", () => {
  // In a release build too, so that what an update did on a tablet can be
  // read afterwards. What a line may carry besides its fixed words: the
  // session's number, the update file's size, Android's status and its
  // sentence, and the kind of an error (its class, not its message: a
  // message can name a file). Never a document, a path, or anything about
  // the person or the tablet.
  const MAY_CARRY = ['$id', '${file.length()}', '$session', '$status', '$message', '${e.javaClass.simpleName}'];
  const lines = [];
  for (const file of readdirSync(new URL(KOTLIN, import.meta.url)).filter((f) => f.endsWith('.kt'))) {
    const src = read(`${KOTLIN}${file}`);
    assert.ok(!/\bLogger\b/.test(src), `${file}: no logger that is silent in a release build`);
    const calls = [...src.matchAll(/\bLog\.[a-z]+\(([^\n]*)\)\s*$/gm)];
    assert.equal(calls.length, (src.match(/\bLog\.[a-z]+\(/g) || []).length, `${file}: every log call is on one line`);
    for (const [, args] of calls) {
      const m = /^UpdateInstall\.TAG, "(update: [^"]*)"$/.exec(args);
      assert.ok(m, `${file}: Log(${args}) uses the updater's tag and one "update: …" sentence`);
      lines.push(m[1]);
      for (const value of m[1].match(/\$\{[^}]*\}|\$[A-Za-z_]\w*/g) || []) assert.ok(MAY_CARRY.includes(value), `${file}: "${m[1]}" carries ${value}`);
    }
  }
  assert.deepEqual(lines.sort(), [
    'update: confirmation not shown: ${e.javaClass.simpleName}',
    'update: confirmation shown',
    'update: install failed: ${e.javaClass.simpleName}',
    'update: installed',
    "update: installs are not allowed for this app yet; Android's setting opened",
    'update: replaced; asked Android to open the app again',
    'update: replaced; not reopened (${e.javaClass.simpleName})',
    'update: session $id committed (${file.length()} bytes)',
    'update: session $session waits for a confirmation',
    'update: status $status: $message',
  ]);
  assert.match(read(`${KOTLIN}UpdateStatusReceiver.kt`), /const val TAG = "OcuUpdate"/);
});

// A release that is withdrawn (hold) or rolled out in stages (rollout):
// decided natively from the signed manifest, told as "upToDate" with
// `withheld` saying why.
const HELD = { configured: true, state: 'upToDate', version: '2026.68.45', current: '2026.68.44', withheld: 'hold' };
const STAGED = { ...HELD, withheld: 'rollout' };

test('a withdrawn release and one that is not this tablet\'s turn show nothing, at start or asked for', () => {
  for (const result of [HELD, STAGED]) {
    const quiet = play([{ type: 'check', manual: false }, { type: 'checked', result }]);
    assert.equal(quiet.phase, 'idle', result.withheld);
    assert.equal(view(quiet), null, 'no banner');
    assert.equal(canInstall(quiet), false);
    const asked = play([{ type: 'check', manual: true }, { type: 'checked', result }]);
    assert.equal(asked.phase, 'idle');
    assert.equal(view(asked), null, 'the banner of the check goes; Help says "up to date"');
  }
});

test('an update downloaded before its release was withdrawn is no longer installable after the next check', () => {
  const f = play([{ type: 'check', manual: false }, { type: 'checked', result: HELD }], ready());
  assert.equal(f.ready, '');
  assert.equal(canInstall(f), false);
  assert.equal(view(f), null);
});

test('in the rollout share, the normal steps show: download, ready, install', () => {
  const f = play([{ type: 'check', manual: false }, { type: 'checked', result: AVAILABLE }, { type: 'downloaded', version: '2026.68.45' }]);
  assert.equal(textKey(f), 'selfUpdate.ready');
  assert.equal(canInstall(f), true);
});

test('withdrawn or replaced while it waited for a save: the install drops it and the banner goes without a failure', () => {
  let f = flowReduce(ready(), { type: 'install' });
  assert.equal(f.phase, 'installing');
  f = flowReduce(f, { type: 'withdrawn' });
  assert.equal(f.phase, 'idle');
  assert.equal(f.ready, '');
  assert.equal(f.failure, null);
  assert.equal(view(f), null);
  assert.equal(canInstall(f), false, 'Try again cannot install it');
  assert.equal(running(f), false, 'the next check starts');
  assert.equal(checkCall(f, false, false), 'start');
  // Only an install that is being handed over can be dropped this way.
  assert.equal(flowReduce(ready(), { type: 'withdrawn' }).phase, 'ready');
  const done = committed();
  assert.equal(flowReduce(done, { type: 'withdrawn' }), done, 'the installer has it already');
});

test('the page passes on who asked, and drops an install the native side calls withdrawn', () => {
  const page = readFileSync(new URL('./self-update.js', import.meta.url), 'utf8');
  assert.match(page, /invoke\('mobile_update_check', \{ manual: !!manual \}\)/);
  assert.match(page, /r\?\.state === 'withdrawn'[\s\S]{0,200}step\(\{ type: 'withdrawn' \}\)/);
  assert.match(page, /askedCheckAgain\(r\) \? checkForAndroidUpdate\(\{ manual: true \}\) : r/);
  const native = readFileSync(new URL('../../src-tauri/src/mobile_update.rs', import.meta.url), 'utf8');
  assert.match(native, /pub async fn mobile_update_check\(app: tauri::AppHandle, manual: Option<bool>\)/);
  assert.match(native, /"state": "withdrawn"/);
});
