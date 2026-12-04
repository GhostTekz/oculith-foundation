// Scale-mismatch warning (scale-mismatch.js): the comparison rules.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { compareScales, mismatchText, mismatchKey } = await import('./scale-mismatch.js');

test('an applied scale that disagrees with the title block is a mismatch; rounding is not', () => {
  assert.deepEqual(compareScales({ applied: 96, appliedFrom: 'page', printed: 48, printedText: '1/4" = 1\'-0"' }),
    { kind: 'titleBlock', applied: 96, printed: 48, printedText: '1/4" = 1\'-0"' });
  assert.equal(compareScales({ applied: 48.5, appliedFrom: 'page', printed: 48 }), null, 'within 2 %');
  assert.equal(compareScales({ applied: 48, appliedFrom: 'page' }), null, 'nothing printed');
  assert.equal(compareScales({ applied: NaN, printed: 48 }), null, 'no scale applied');
});

test('a page borrowing the document scale while other pages have their own different scales', () => {
  const m = compareScales({ applied: 48, appliedFrom: 'document', ownRatios: [96, 96, 48] });
  assert.deepEqual(m, { kind: 'borrowed', applied: 48, others: [96] });
  assert.equal(compareScales({ applied: 48, appliedFrom: 'page', ownRatios: [96] }), null, 'its own scale is not borrowed');
  assert.equal(compareScales({ applied: 48, appliedFrom: 'document', printed: 48, ownRatios: [96] }), null, 'the title block confirms it');
});

test('the warning text and its dismissal key', () => {
  const t = (key, o) => `${key} ${JSON.stringify(o)}`;
  assert.match(mismatchText({ kind: 'titleBlock', applied: 96, printed: 48, printedText: 'SCALE 1/4' }, t), /"applied":"1:96","printed":"1:48"/);
  assert.match(mismatchText({ kind: 'borrowed', applied: 48, others: [96, 24] }, t), /"others":"1:96, 1:24"/);
  assert.equal(mismatchKey('d', 2, { kind: 'titleBlock', applied: 96, printed: 48 }), 'd:2:titleBlock:9600:4800');
});
