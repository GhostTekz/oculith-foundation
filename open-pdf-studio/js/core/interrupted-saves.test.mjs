// What the user is asked about a tablet save whose replace was cut off
// (interrupted-saves.js), and what each answer does. The journal decision
// itself is native (ReplaceJournalTest.kt); here the plugin's answers are
// given as they come back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { offerInterruptedSaves } from './interrupted-saves.js';
import { spaceShortfall } from '../pdf/saver/range-save.js';

const t = (key, o = {}) => (o.defaultValue || key).replace(/\{\{(\w+)\}\}/gu, (_, k) => String(o[k]));

function plugin(entries, answers = []) {
  const calls = [];
  const io = {
    t,
    list: async (uri) => { calls.push(['list', uri]); return entries.filter((e) => !uri || e.uri === uri); },
    restore: async (id) => { calls.push(['restore', id]); if (id === 'broken') throw new Error('read-only'); return { restored: true }; },
    exportSaved: async (id, title) => { calls.push(['export', id, title]); return { shared: true }; },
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

test('without an intact saved version the user is told plainly, and can export the version still kept', async () => {
  // The version before the save is still kept: told, with Export offered.
  const kept = plugin([{ ...cut, state: 'unrestorable', kept: true }], ['export']);
  const done = await offerInterruptedSaves({ ...kept.io }, new Set());
  assert.deepEqual(done, [{ id: 'j1', state: 'unrestorable', action: 'exported' }]);
  assert.equal(kept.calls[1][1], 'The last save of E-set.pdf was interrupted and the saved version is no longer on this tablet. '
    + 'The file may be incomplete. Open it from another copy if you have one.');
  assert.deepEqual(kept.calls[1][2], ['Export the version kept', 'OK']);
  assert.ok(!kept.calls.some((c) => c[0] === 'restore'), 'nothing to restore from');
  // Nothing kept at all: still told, as a message.
  const none = plugin([{ ...cut, state: 'unrestorable', kept: false }]);
  const told = await offerInterruptedSaves({ ...none.io }, new Set());
  assert.deepEqual(told, [{ id: 'j1', state: 'unrestorable', action: 'told' }]);
  assert.deepEqual(none.calls.map((c) => c[0]), ['list', 'notify']);
  assert.match(none.calls[1][1], /no longer on this tablet\. The file may be incomplete/u);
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
