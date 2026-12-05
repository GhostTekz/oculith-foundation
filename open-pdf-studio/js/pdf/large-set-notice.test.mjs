import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { largeSetNotice, showLargeSetNotice } = await import('./large-set-notice.js');
const { getDialogs } = await import('../solid/stores/dialogStore.js');

test('at open: what saves on the tablet and what needs a computer', () => {
  const n = largeSetNotice('open', { markups: true });
  assert.match(n.title, /markups save on this tablet/u);
  assert.match(n.message, /Markups, measurements and scales save on this tablet/u);
  assert.match(n.message, /Rotating pages, editing page text/u);
  assert.deepEqual(n.choices.map((c) => c.id), ['ok']);
});

test('at a refused Save: the refusal in its own words, the export suggested (last)', () => {
  const n = largeSetNotice('save', { markups: true, message: 'This set is too large to save rotated pages on a tablet.' });
  assert.match(n.title, /Not saved/u);
  assert.equal(n.message, 'This set is too large to save rotated pages on a tablet.');
  assert.deepEqual(n.choices.map((c) => c.id), ['ok', 'export']);
  assert.equal(n.choices.at(-1).primary, true);
  assert.deepEqual(largeSetNotice('save', { markups: false }).choices.map((c) => c.id), ['ok']);
});

test('the notice is a choice dialog that resolves to the answer', async () => {
  const pending = showLargeSetNotice({ annotations: [] }, 'open');
  await new Promise((r) => setTimeout(r, 0));
  const dialog = getDialogs().find((d) => d.name === 'choice');
  assert.ok(dialog, 'the choice dialog opened');
  assert.deepEqual(dialog.data.choices.map((c) => c.id), ['ok']);
  dialog.data.resolve('ok');
  assert.equal(await pending, 'ok');
});

test('the size limit is decided in one function only', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const saver = read('./saver.js');
  const body = saver.slice(saver.indexOf('export async function tooLargeToSaveOnTablet'));
  const fnEnd = body.indexOf('\n}\n');
  const outside = saver.replace(body.slice(0, fnEnd), '');
  assert.ok(body.slice(0, fnEnd).includes('TABLET_WHOLE_PARSE_MAX_BYTES'));
  assert.ok(!outside.includes('TABLET_WHOLE_PARSE_MAX_BYTES'), 'no second size rule in the saver');
  // The open path asks the same function; the loader compares the limit only to refuse a whole parse.
  assert.match(read('./large-set-notice.js'), /tooLargeToSaveOnTablet\(doc\)/u);
  const loader = read('./loader.js');
  const uses = loader.split('TABLET_WHOLE_PARSE_MAX_BYTES').length - 1;
  assert.equal(uses, 2, 'the definition and the whole-parse refusal');
});
