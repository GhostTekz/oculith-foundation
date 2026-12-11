// A range PDF.js was refused stays refused (refused-ranges.js): every read
// that needs it ends at once, the words come once, the other sheets read and
// draw; nothing is wrapped before a refusal, and on a set with nothing
// refused each wrapped call returns PDF.js's own object. Generated PDFs only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { installRefusalGuards, rememberRangeSource, isRefusal } = await import('./refused-ranges.js');

test('with nothing refused on its set, each wrapped call returns PDF.js\'s own object', async () => {
  const own = { text: {}, ops: {}, stream: {}, task: { promise: Promise.resolve() }, file: {} };
  const pageProto = {
    getTextContent() { return own.text; },
    getOperatorList() { return own.ops; },
    streamTextContent() { return own.stream; },
    render() { return own.task; },
  };
  const docProto = { getAttachmentContent() { return own.file; } };
  const asked = [];
  assert.equal(installRefusalGuards({ pageProto, docProto }, {
    spansOf: async (_s, i) => { asked.push(i); return i === 0 ? [[5, 6]] : [[20, 30]]; },
    filesOf: async () => new Map([['scan.tif', [5, 9]], ['notes.txt', [40, 50]]]),
  }), true);
  assert.equal(installRefusalGuards({ pageProto, docProto }), false, 'once');
  const source = { length: 100 };
  const transport = {};
  rememberRangeSource({ _transport: transport }, source);
  const unknown = Object.assign(Object.create(pageProto), { _transport: {}, _pageIndex: 0 });
  const kept = Object.assign(Object.create(pageProto), { _transport: transport, _pageIndex: 0 });
  const doc = Object.assign(Object.create(docProto), { _transport: transport });
  for (const page of [unknown, kept]) {
    assert.equal(page.getTextContent(), own.text);
    assert.equal(page.getOperatorList(), own.ops);
    assert.equal(page.streamTextContent(), own.stream);
    assert.equal(page.render(), own.task);
  }
  assert.equal(doc.getAttachmentContent('scan.tif'), own.file);
  assert.deepEqual(asked, [], 'nothing looked up');

  // A refusal on the set: sheet 1 draws something in it, sheet 2 not.
  source.refusedRanges = [[0, 10]];
  await assert.rejects(kept.getTextContent(), (e) => isRefusal(e));
  await assert.rejects(kept.getOperatorList(), (e) => isRefusal(e));
  const other = Object.assign(Object.create(pageProto), { _transport: transport, _pageIndex: 1 });
  assert.equal(await other.getTextContent(), own.text);
  await assert.rejects(doc.getAttachmentContent('scan.tif'), (e) => isRefusal(e));
  assert.equal(await doc.getAttachmentContent('notes.txt'), own.file);
  // A sync read answers from what is known: refused at once for sheet 1.
  await assert.rejects(new Response(kept.streamTextContent()).text(), (e) => isRefusal(e));
  await assert.rejects(kept.render().promise, (e) => isRefusal(e));
  assert.deepEqual([...new Set(asked)].sort(), [0, 1], 'each sheet looked up once');
  assert.equal(unknown.getTextContent(), own.text, 'a document of another set is not touched');
});

test('after a refusal two Finds in a row on that sheet end at once, a sheet sharing the picture too; the others read and draw', () => {
  // In a process of its own: PDF.js leaves the refused request's error
  // unhandled once more when the document closes.
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./refused-ranges.scenario.testhulp.mjs', import.meta.url))],
    { encoding: 'utf8', timeout: 120000 });
  const line = child.stdout.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, child.stdout + child.stderr);
  const r = JSON.parse(line);
  assert.equal(r.wrappedBefore, false, 'nothing is wrapped before a refusal');
  assert.equal(r.wrappedAfter, true);
  for (const k of ['firstFind', 'secondFind', 'thirdFind', 'streamed', 'sharedSheet', 'renderRefused']) {
    assert.equal(r[k].how, 'refused', `${k}: ${JSON.stringify(r[k])}`);
    assert.ok(r[k].ms < 2000, `${k} ends at once (${r[k].ms} ms)`);
  }
  assert.equal(r.otherSheet.how, 'Sheet E-202 RISER DIAGRAM', 'the other sheet still reads');
  if (r.render.how !== 'no canvas') assert.match(r.render.how, /^drawn [1-9]\d*$/u, `a normal sheet still draws: ${r.render.how}`);
  for (const k of ['firstFile', 'secondFile', 'thirdFile']) assert.equal(r[k].how, 'refused', `${k}: ${JSON.stringify(r[k])}`);
  assert.equal(r.told.length, 2, 'the words once per set (two sets here)');
  assert.deepEqual(r.refusedRanges, [[65536, 6291456]], 'one range refused, asked for once');
  assert.ok(r.largestRead <= 1024 * 1024, 'nothing long was read');
  assert.ok(r.loose.every((m) => m.includes('range-refused-on-this-device')), r.loose.join('\n'));
});
