import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRenderQueue, ON_SCREEN, AHEAD, BACKGROUND, DROPPED } from './render-queue.js';
import { createSheetPixels } from './sheet-pixels.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Jobs that finish when told to. */
function bench(options) {
  const started = [];
  const finish = new Map();
  const queue = createRenderQueue(options?.(finish));
  const add = (name, sheet, priority, wanted) => queue.add({ sheet, priority, wanted, work: () => new Promise((resolve, reject) => {
    started.push(name);
    finish.set(sheet, { resolve: () => resolve(name), reject });
  }) });
  return { queue, add, started, finish };
}

test('the sheet on screen goes before sheets ahead, and those before thumbnails', async () => {
  const { add, started, finish } = bench();
  add('first', 'a', BACKGROUND);
  await tick();
  add('thumb', 'b', BACKGROUND);
  add('ahead', 'c', AHEAD);
  add('cut-out', 'd', ON_SCREEN);
  add('base', 'd2', ON_SCREEN);
  for (const s of ['a', 'd', 'd2', 'c', 'b']) { finish.get(s).resolve(); await tick(); }
  assert.deepEqual(started, ['first', 'cut-out', 'base', 'ahead', 'thumb']);
});

test('a thumbnail being drawn gives way to the sheet on screen and says so', async () => {
  const stop = (finish) => ({ interrupt: (running) => { finish.get(running.sheet).reject(new Error('ended')); return true; } });
  const { add, started, finish } = bench(stop);
  const thumb = add('thumb', 'a', BACKGROUND);
  await tick();
  const sheet = add('sheet', 'b', ON_SCREEN);
  assert.equal(await thumb.promise, DROPPED);
  await tick();
  finish.get('b').resolve();
  assert.equal(await sheet.promise, 'sheet');
  assert.deepEqual(started, ['thumb', 'sheet']);
});

test('the same sheet, and a render someone now waits for, are not interrupted', async () => {
  let asked = 0;
  const { add, finish } = bench(() => ({ interrupt: () => { asked++; return false; } }));
  const ahead = add('ahead', 'a', AHEAD);
  await tick();
  add('zoom', 'a', ON_SCREEN);
  assert.equal(asked, 0);
  ahead.raise(ON_SCREEN);
  add('other', 'b', ON_SCREEN);
  assert.equal(asked, 0);
  finish.get('a').resolve();
  assert.equal(await ahead.promise, 'ahead');
});

test('unwanted work is dropped unless someone else came to need it; a failure does not stop the queue', async () => {
  const { add, started, finish } = bench();
  const first = add('first', 'a', ON_SCREEN);
  await tick();
  const gone = add('gone', 'b', AHEAD, () => false);
  const needed = add('needed', 'c', AHEAD, () => false);
  needed.raise(ON_SCREEN);
  finish.get('a').reject(new Error('broken'));
  await assert.rejects(first.promise, /broken/);
  await tick();
  finish.get('c').resolve();
  assert.equal(await needed.promise, 'needed');
  assert.equal(await gone.promise, DROPPED);
  assert.deepEqual(started, ['first', 'needed']);
});

test('kept sheets stay under their cap, oldest out first, and go with their document', () => {
  const sheets = createSheetPixels({ maxBytes: 30 });
  const entry = (source, page, size = 10) => ({ rgba: new ArrayBuffer(size), width: 1, height: 1, source, page });
  const a = {}, b = {};
  sheets.set('1', entry(a, 1)); sheets.set('2', entry(a, 2)); sheets.set('3', entry(b, 3));
  assert.ok(sheets.get('1'));
  sheets.set('4', entry(b, 4));
  assert.equal(sheets.get('2'), null, 'least recently used');
  assert.equal(sheets.bytes(), 30);
  sheets.set('big', entry(a, 9, 31));
  assert.equal(sheets.get('big'), null);
  sheets.dropSource(b);
  assert.equal(sheets.bytes(), 10);
  assert.ok(sheets.find((s) => s.source === a && s.page === 1));
});
