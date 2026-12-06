// What the user is asked about a tablet save whose replace was cut off
// (interrupted-saves.js), and what each answer does. The journal decision
// itself is native (ReplaceJournalTest.kt); here the plugin's answers are
// given as they come back.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  offerInterruptedSaves, offerBeforeOpen, offerAfterFailedOpen, endsCut, duringAutomaticOpens, opensAreAutomatic,
} from './interrupted-saves.js';
import { spaceShortfall } from '../pdf/saver/range-save.js';

const t = (key, o = {}) => (o.defaultValue || key).replace(/\{\{(\w+)\}\}/gu, (_, k) => String(o[k]));

function plugin(entries, answers = []) {
  const calls = [];
  const io = {
    t,
    list: async (uri) => { calls.push(['list', uri]); return entries.filter((e) => !uri || e.uri === uri); },
    restore: async (id) => { calls.push(['restore', id]); if (id === 'broken') throw new Error('read-only'); return { restored: true }; },
    exportSaved: async (id, title) => { calls.push(['export', id, title]); if (id === 'noshare') throw new Error('no app on this tablet can receive this file'); return { shared: true }; },
    forget: async (id) => { calls.push(['forget', id]); if (id === 'stuck') throw new Error('the saved version is intact'); return { forgotten: true }; },
    ask: async (o) => { calls.push(['ask', o.message, o.choices.map((c) => c.label)]); return answers.shift() ?? null; },
    notify: async (m) => { calls.push(['notify', m]); },
  };
  return { io, calls };
}

const cut = { id: 'j1', uri: 'content://p/document/set.pdf', name: 'E-set.pdf', size: 3e8, state: 'interrupted' };
const other = { id: 'j2', uri: 'content://p/document/other.pdf', name: 'M-set.pdf', size: 2e8, state: 'interrupted' };

test('a document that holds its saved version is not asked about', async () => {
  // The native side settles a finished replace and lists nothing for it.
  const { io, calls } = plugin([]);
  assert.deepEqual(await offerInterruptedSaves({ uri: cut.uri, ...io }, new Set()), []);
  assert.deepEqual(calls, [['list', cut.uri]]);
});

test('a document cut short: Restore writes the saved version back', async () => {
  const { io, calls } = plugin([cut], ['restore']);
  const done = await offerInterruptedSaves({ uri: cut.uri, ...io }, new Set());
  assert.deepEqual(done, [{ id: 'j1', state: 'interrupted', action: 'restored' }]);
  assert.deepEqual(calls[1], ['ask', 'The last save of E-set.pdf was interrupted. Restore the saved version?',
    ['Export a copy', 'Keep as is', 'Restore']]);
  assert.deepEqual(calls[2], ['restore', 'j1']);
});

test('Keep as is only keeps: no restore, no share sheet, not asked again this run', async () => {
  const answered = new Set();
  const { io, calls } = plugin([cut], ['keep']);
  const done = await offerInterruptedSaves({ uri: cut.uri, ...io }, answered);
  assert.deepEqual(done, [{ id: 'j1', state: 'interrupted', action: 'kept' }]);
  assert.deepEqual(calls.map((c) => c[0]), ['list', 'ask'], 'nothing restored, nothing shared');
  // The same run (the document opening after the start check): not again.
  const again = plugin([cut], ['restore']);
  assert.deepEqual(await offerInterruptedSaves({ uri: cut.uri, ...again.io }, answered), []);
  // The next run (a new set of answers): asked again.
  const next = plugin([cut], ['restore']);
  assert.equal((await offerInterruptedSaves({ uri: cut.uri, ...next.io }, new Set()))[0].action, 'restored');
});

test('Export a copy opens the share sheet and keeps everything as Keep as is does', async () => {
  const answered = new Set();
  const { io, calls } = plugin([cut], ['export']);
  const done = await offerInterruptedSaves({ uri: cut.uri, ...io }, answered);
  assert.deepEqual(done, [{ id: 'j1', state: 'interrupted', action: 'exported' }]);
  assert.ok(!calls.some((c) => c[0] === 'restore'), 'nothing restored');
  assert.deepEqual(calls.find((c) => c[0] === 'export'), ['export', 'j1', 'Saved version of E-set.pdf']);
  assert.ok(answered.has('j1'), 'asked again at the next start, not this run');
});

test('closing the question counts as Keep as is', async () => {
  const { io, calls } = plugin([cut], [null]);
  const done = await offerInterruptedSaves({ uri: cut.uri, ...io }, new Set());
  assert.equal(done[0].action, 'kept');
  assert.deepEqual(calls.map((c) => c[0]), ['list', 'ask']);
});

test('an unrelated document is not asked about when another opens; all are at start', async () => {
  const opened = plugin([cut, other], ['restore']);
  const done = await offerInterruptedSaves({ uri: other.uri, ...opened.io }, new Set());
  assert.deepEqual(done.map((d) => d.id), ['j2']);
  assert.ok(!opened.calls.some((c) => c[1] === 'j1'));
  const start = plugin([cut, other], ['restore', 'keep']);
  const all = await offerInterruptedSaves({ ...start.io }, new Set());
  assert.deepEqual(all.map((d) => [d.id, d.action]), [['j1', 'restored'], ['j2', 'kept']]);
  assert.deepEqual(start.calls[0], ['list', null]);
});

test('a document no longer accessible offers only the export of the saved version', async () => {
  const gone = { ...cut, state: 'inaccessible' };
  const { io, calls } = plugin([gone], ['export']);
  const done = await offerInterruptedSaves({ ...io }, new Set());
  assert.deepEqual(done, [{ id: 'j1', state: 'inaccessible', action: 'exported' }]);
  assert.match(calls[1][1], /cannot be opened here any more/u);
  assert.deepEqual(calls[1][2], ['Export a copy', 'Later']);
  const later = plugin([gone], ['later']);
  assert.equal((await offerInterruptedSaves({ ...later.io }, new Set()))[0].action, 'later');
  assert.ok(!later.calls.some((c) => c[0] === 'export' || c[0] === 'restore'));
});

const LOST = 'The last save of E-set.pdf was interrupted and the saved version is no longer on this tablet. '
  + 'The file may be incomplete. Open it from another copy if you have one.';
const lostKept = { ...cut, state: 'unrestorable', kept: true };

test('without an intact saved version the user is told plainly, and can export the version still kept', async () => {
  // The version before the save is still kept: told, with Export offered.
  // After the export the tablet goes on keeping it unless the user says not.
  const kept = plugin([lostKept], ['export', 'keep']);
  const done = await offerInterruptedSaves({ ...kept.io }, new Set());
  assert.deepEqual(done, [{ id: 'j1', state: 'unrestorable', action: 'exported' }]);
  assert.equal(kept.calls[1][1], LOST);
  assert.deepEqual(kept.calls[1][2], ['Export the version kept', 'I have another copy', 'Later']);
  assert.deepEqual(kept.calls[2], ['export', 'j1', 'Saved version of E-set.pdf']);
  assert.deepEqual(kept.calls[3], ['ask', 'The version kept of E-set.pdf was handed to the app you chose. Once it is safe there, this tablet can stop keeping it.',
    ['Remove it here', 'Keep it here too']]);
  assert.ok(!kept.calls.some((c) => c[0] === 'restore' || c[0] === 'forget'), 'nothing to restore from, nothing removed');
});

test('an unrestorable save is settled after an export: the journal goes and it is not announced again', async () => {
  const kept = plugin([lostKept], ['export', 'remove']);
  const done = await offerInterruptedSaves({ ...kept.io }, new Set());
  assert.deepEqual(done, [{ id: 'j1', state: 'unrestorable', action: 'settled' }]);
  assert.deepEqual(kept.calls.map((c) => c[0]), ['list', 'ask', 'export', 'ask', 'forget']);
  assert.deepEqual(kept.calls.at(-1), ['forget', 'j1']);
});

test('"I have another copy" settles it after one more question; "Keep it here too" there changes nothing', async () => {
  const have = plugin([lostKept], ['have', 'remove']);
  const done = await offerInterruptedSaves({ ...have.io }, new Set());
  assert.deepEqual(done, [{ id: 'j1', state: 'unrestorable', action: 'settled' }]);
  assert.deepEqual(have.calls[2], ['ask', 'The version of E-set.pdf kept on this tablet will be removed, and this save is not asked about again.',
    ['Remove it here', 'Keep it here too']]);
  assert.deepEqual(have.calls.at(-1), ['forget', 'j1']);
  assert.ok(!have.calls.some((c) => c[0] === 'export'));
  const back = plugin([lostKept], ['have', 'keep']);
  assert.deepEqual(await offerInterruptedSaves({ ...back.io }, new Set()), [{ id: 'j1', state: 'unrestorable', action: 'told' }]);
  assert.ok(!back.calls.some((c) => c[0] === 'forget'));
});

test('Later, or closing the question, keeps everything: asked again at the next start', async () => {
  for (const answer of ['later', null]) {
    const later = plugin([lostKept], [answer]);
    assert.deepEqual(await offerInterruptedSaves({ ...later.io }, new Set()), [{ id: 'j1', state: 'unrestorable', action: 'told' }]);
    assert.deepEqual(later.calls.map((c) => c[0]), ['list', 'ask']);
  }
});

test('with nothing kept at all, OK settles it; closing the question does not', async () => {
  const lost = { ...cut, state: 'unrestorable', kept: false };
  const none = plugin([lost], ['ok']);
  assert.deepEqual(await offerInterruptedSaves({ ...none.io }, new Set()), [{ id: 'j1', state: 'unrestorable', action: 'settled' }]);
  assert.deepEqual(none.calls[1], ['ask', LOST, ['OK']]);
  assert.deepEqual(none.calls.at(-1), ['forget', 'j1']);
  const closed = plugin([lost], [null]);
  assert.deepEqual(await offerInterruptedSaves({ ...closed.io }, new Set()), [{ id: 'j1', state: 'unrestorable', action: 'told' }]);
  assert.ok(!closed.calls.some((c) => c[0] === 'forget'));
});

test('a save that cannot be settled stays, and is only told', async () => {
  const stuck = plugin([{ ...lostKept, id: 'stuck' }], ['have', 'remove']);
  assert.deepEqual(await offerInterruptedSaves({ ...stuck.io }, new Set()), [{ id: 'stuck', state: 'unrestorable', action: 'told' }]);
});

test('an export that fails says so, for the kept version and for the saved one', async () => {
  const said = 'The copy of E-set.pdf could not be exported (no app on this tablet can receive this file). It is still kept on this tablet.';
  const kept = plugin([{ ...lostKept, id: 'noshare' }], ['export']);
  assert.deepEqual(await offerInterruptedSaves({ ...kept.io }, new Set()), [{ id: 'noshare', state: 'unrestorable', action: 'failed' }]);
  assert.deepEqual(kept.calls.at(-1), ['notify', said]);
  assert.ok(!kept.calls.some((c) => c[0] === 'forget'), 'not offered to stop keeping a copy that was not handed over');
  const saved = plugin([{ ...cut, id: 'noshare' }], ['export']);
  assert.deepEqual(await offerInterruptedSaves({ ...saved.io }, new Set()), [{ id: 'noshare', state: 'interrupted', action: 'failed' }]);
  assert.deepEqual(saved.calls.at(-1), ['notify', said]);
  const gone = plugin([{ ...cut, id: 'noshare', state: 'inaccessible' }], ['export']);
  assert.equal((await offerInterruptedSaves({ ...gone.io }, new Set()))[0].action, 'failed');
  assert.deepEqual(gone.calls.at(-1), ['notify', said]);
});

test('a restore that fails says so and keeps the saved version', async () => {
  const { io, calls } = plugin([{ ...cut, id: 'broken' }], ['restore']);
  const done = await offerInterruptedSaves({ ...io }, new Set());
  assert.equal(done[0].action, 'failed');
  assert.match(calls.find((c) => c[0] === 'notify')[1], /could not be restored \(read-only\)\. It is kept/u);
});

test('a journal that cannot be checked does not stop the start', async () => {
  const io = { t, list: async () => { throw new Error('plugin away'); } };
  assert.deepEqual(await offerInterruptedSaves({ ...io }, new Set()), []);
});

test('the space refusal of a save by range is read for its message', () => {
  const needed = 2 * 300 * 1048576 + 64 * 1048576;
  const free = 200 * 1048576;
  assert.deepEqual(spaceShortfall(`not-enough-space ${needed} ${free}: the tablet needs 664 MB of free space to save this set, and has 200 MB`),
    { needed, free });
  assert.equal(spaceShortfall('the document could not be saved'), null);
  assert.equal(spaceShortfall(undefined), null);
});

// ── Opening a document whose save was interrupted ──────────────────────────

const NOT_OPENED = 'E-set.pdf was not opened: its last save was interrupted and the file is incomplete. Open it again and choose Restore to get the saved version back.';

test('an open the user asked for asks again in the run in which Keep as is was answered', async () => {
  const answered = new Set();
  const start = plugin([cut], ['keep']);
  await offerInterruptedSaves({ ...start.io }, answered);
  // The user opens the document later in the same run: asked again.
  const open = plugin([cut], ['restore']);
  const before = await offerBeforeOpen({ uri: cut.uri, automatic: false, ...open.io }, answered);
  assert.deepEqual(before.asked, [{ id: 'j1', state: 'interrupted', action: 'restored' }]);
  assert.deepEqual(before.unsettled, [], 'restored: nothing left to watch for');
  assert.deepEqual(open.calls.map((c) => c[0]), ['list', 'ask', 'restore']);
});

test('the app\'s own opens right after the question at start do not ask again, and know the journal is still there', async () => {
  const answered = new Set();
  const start = plugin([cut], ['keep']);
  await offerInterruptedSaves({ ...start.io }, answered);
  const open = plugin([cut], ['restore']);
  const before = await offerBeforeOpen({ uri: cut.uri, automatic: true, ...open.io }, answered);
  assert.deepEqual(before.asked, []);
  assert.deepEqual(before.unsettled.map((p) => p.id), ['j1']);
  assert.deepEqual(open.calls.map((c) => c[0]), ['list'], 'no question');
});

test('the session restore marks its opens as the app\'s own, and only while it runs', async () => {
  assert.equal(opensAreAutomatic(), false);
  await duringAutomaticOpens(async () => {
    assert.equal(opensAreAutomatic(), true);
    await assert.rejects(duringAutomaticOpens(async () => { throw new Error('one drawing failed'); }));
    assert.equal(opensAreAutomatic(), true);
  });
  assert.equal(opensAreAutomatic(), false);
});

test('Keep as is on the question before the open leaves the journal to watch for', async () => {
  const open = plugin([cut], ['keep']);
  const before = await offerBeforeOpen({ uri: cut.uri, automatic: false, ...open.io }, new Set());
  assert.deepEqual(before.asked, [{ id: 'j1', state: 'interrupted', action: 'kept' }]);
  assert.deepEqual(before.unsettled.map((p) => p.id), ['j1']);
});

test('a document that ends without its cross-reference is cut', () => {
  const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  assert.equal(endsCut(bytes('...endobj\nxref\n0 1\ntrailer\n<< /Size 1 >>\nstartxref\n12345\n%%EOF\n')), false);
  assert.equal(endsCut(bytes('startxref\r\n9\r\n%%EOF')), false);
  // Bytes after %%EOF (a signature tool, a mail gateway) do not make it cut.
  assert.equal(endsCut(bytes('startxref\n9\n%%EOF\n\n\n   ')), false);
  // Cut in the middle of a stream, or right after the word startxref.
  assert.equal(endsCut(bytes('stream\n' + 'x'.repeat(4000))), true);
  assert.equal(endsCut(bytes('trailer\n<< >>\nstartxref\n')), true);
  assert.equal(endsCut(new Uint8Array(0)), true);
  assert.equal(endsCut(null), true);
  // Only the end counts: an earlier revision's %%EOF far before it does not.
  assert.equal(endsCut(bytes('startxref\n9\n%%EOF\n' + 'y'.repeat(3000))), true);
});

test('a journaled document that does not open, kept as it is a moment before: a plain line, not the reader\'s error, no second question', async () => {
  const answered = new Set();
  const open = plugin([cut], ['keep']);
  const before = await offerBeforeOpen({ uri: cut.uri, automatic: false, ...open.io }, answered);
  const failed = plugin([cut], ['restore']);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: before.asked, automatic: false, ...failed.io }, answered);
  assert.deepEqual(after, { handled: true, retry: false });
  assert.deepEqual(failed.calls, [['list', cut.uri], ['notify', NOT_OPENED]]);
});

test('a journaled document that does not open and was not asked about in this open: the restore question; Restore opens it again', async () => {
  // The journal could not be listed before the open (or appeared since).
  const failed = plugin([cut], ['restore']);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: [], automatic: false, ...failed.io }, new Set());
  assert.deepEqual(after, { handled: true, retry: true });
  assert.deepEqual(failed.calls.map((c) => c[0]), ['list', 'ask', 'restore']);
});

test('...and Keep as is there says in plain words why nothing opened', async () => {
  const failed = plugin([cut], ['keep']);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: [], automatic: false, ...failed.io }, new Set());
  assert.deepEqual(after, { handled: true, retry: false });
  assert.deepEqual(failed.calls.at(-1), ['notify', NOT_OPENED]);
});

test('the app\'s own open of a document kept as it is at start: the plain line, no question', async () => {
  const answered = new Set();
  const start = plugin([cut], ['keep']);
  await offerInterruptedSaves({ ...start.io }, answered);
  const failed = plugin([cut], ['restore']);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: [], automatic: true, ...failed.io }, answered);
  assert.deepEqual(after, { handled: true, retry: false });
  assert.deepEqual(failed.calls, [['list', cut.uri], ['notify', NOT_OPENED]]);
});

test('a document without a journal that does not open keeps its own error', async () => {
  const failed = plugin([other], []);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: [], automatic: false, ...failed.io }, new Set());
  assert.deepEqual(after, { handled: false, retry: false });
  assert.deepEqual(failed.calls, [['list', cut.uri]]);
});

test('a journal that cannot be checked after a failed open leaves the error to the loader', async () => {
  const after = await offerAfterFailedOpen({ uri: cut.uri, t, list: async () => { throw new Error('no plugin'); }, notify: async () => {} }, new Set());
  assert.deepEqual(after, { handled: false, retry: false });
});

test('an unrestorable save told before the open is not told twice when the document then does not open', async () => {
  const lost = { ...cut, state: 'unrestorable', kept: false };
  const open = plugin([lost], []);
  const before = await offerBeforeOpen({ uri: cut.uri, automatic: false, ...open.io }, new Set());
  assert.equal(before.asked[0].action, 'told');
  assert.equal(before.unsettled.length, 1);
  const failed = plugin([lost], []);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: before.asked, automatic: false, ...failed.io }, new Set());
  assert.deepEqual(after, { handled: true, retry: false });
  assert.deepEqual(failed.calls, [['list', cut.uri]], 'the reader\'s error is not shown, and nothing is repeated');
});

test('a save settled before the open (nothing to restore from): a cut file is said to be incomplete, not given the reader\'s error', async () => {
  const lost = { ...cut, state: 'unrestorable', kept: false };
  const open = plugin([lost], ['ok']);
  const before = await offerBeforeOpen({ uri: cut.uri, automatic: false, ...open.io }, new Set());
  assert.equal(before.asked[0].action, 'settled');
  assert.equal(before.unsettled.length, 1, 'the file may still be cut: looked at before it is read');
  // The journal is gone now.
  const failed = plugin([], []);
  const after = await offerAfterFailedOpen({ uri: cut.uri, asked: before.asked, automatic: false, ...failed.io }, new Set());
  assert.deepEqual(after, { handled: true, retry: false });
  assert.equal(failed.calls.at(-1)[0], 'notify');
  assert.match(failed.calls.at(-1)[1], /was not opened: the file is incomplete\. Open it from another copy\./u);
});
