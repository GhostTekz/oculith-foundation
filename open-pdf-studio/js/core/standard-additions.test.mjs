// The standard functions an older web view lacks (standard-additions.js):
// each definition gives what the standard asks for, the same as this
// runtime's own function on the same cases, and nothing is defined where the
// runtime has its own. Last: PDF.js itself, with the runtime's own functions
// taken away, opens a drawing and lists a page whole through the definitions.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import { STANDARD_ADDITIONS, installStandardAdditions } from './standard-additions.js';

// Where each function lives, to take the runtime's own away and put it back.
const PLACES = {
  'Promise.withResolvers': [Promise, 'withResolvers'],
  'ArrayBuffer.prototype.transfer': [ArrayBuffer.prototype, 'transfer'],
  'ArrayBuffer.prototype.transferToFixedLength': [ArrayBuffer.prototype, 'transferToFixedLength'],
  'ArrayBuffer.prototype.detached': [ArrayBuffer.prototype, 'detached'],
  'AbortSignal.any': [AbortSignal, 'any'],
};
const NAMES = STANDARD_ADDITIONS.map((entry) => entry.name);
const own = Object.fromEntries(NAMES.map((name) => {
  const [target, key] = PLACES[name];
  return [name, Object.getOwnPropertyDescriptor(target, key)];
}));

/** Run `body` on a runtime without its own functions, with the definitions installed. */
async function withDefinitions(body, { install = true } = {}) {
  for (const name of NAMES) delete PLACES[name][0][PLACES[name][1]];
  try {
    const added = install ? installStandardAdditions() : [];
    return await body(added);
  } finally {
    for (const name of NAMES) {
      const [target, key] = PLACES[name];
      delete target[key];
      if (own[name]) Object.defineProperty(target, key, own[name]);
    }
  }
}

const outcome = async (run) => {
  try { return { value: await run() }; } catch (error) { return { threw: error?.constructor?.name ?? String(error) }; }
};
const bytes = (buffer) => Array.from(new Uint8Array(buffer));
const filled = (length, options) => {
  const buffer = options ? new ArrayBuffer(length, options) : new ArrayBuffer(length);
  new Uint8Array(buffer).forEach((_, i, view) => { view[i] = i + 1; });
  return buffer;
};

// One list of cases, run on the runtime's own functions and on the definitions.
const CASES = {
  // Promise.withResolvers
  'withResolvers: the three parts, in order': async () => {
    const parts = Promise.withResolvers();
    return [Object.keys(parts), parts.promise instanceof Promise, typeof parts.resolve, typeof parts.reject];
  },
  'withResolvers: resolve settles the promise': async () => {
    const { promise, resolve } = Promise.withResolvers();
    resolve(7);
    return promise;
  },
  'withResolvers: reject settles the promise': async () => {
    const { promise, reject } = Promise.withResolvers();
    reject(new RangeError('no'));
    return promise.then(() => 'resolved', (error) => `rejected ${error.constructor.name}`);
  },
  'withResolvers: only the first call counts': async () => {
    const { promise, resolve, reject } = Promise.withResolvers();
    resolve('first');
    resolve('second');
    reject(new Error('late'));
    return promise;
  },
  'withResolvers: a subclass gives its own kind': async () => {
    class Sub extends Promise {}
    const { promise } = Sub.withResolvers();
    return [promise instanceof Sub, promise.constructor === Sub];
  },
  'withResolvers: resolving with a thenable follows it': async () => {
    const { promise, resolve } = Promise.withResolvers();
    resolve({ then(done) { done('followed'); } });
    return promise;
  },
  'withResolvers: called without a constructor': async () => Promise.withResolvers.call(undefined),
  'withResolvers: called on a plain object': async () => Promise.withResolvers.call({}),
  'withResolvers: a constructor that hands over no functions': async () => Promise.withResolvers.call(function Not(executor) { executor(1, 2); }),
  'withResolvers: a constructor that calls the executor twice': async () => Promise.withResolvers.call(function Twice(executor) { executor(() => {}, () => {}); executor(() => {}, () => {}); }),
  'withResolvers: not a constructor itself': async () => new Promise.withResolvers(),
  'withResolvers: how it is defined': async () => {
    const d = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    return [d.writable, d.enumerable, d.configurable, d.value.name, d.value.length];
  },

  // ArrayBuffer.prototype.transfer, transferToFixedLength, detached
  'transfer: the same length moves the bytes and empties the old buffer': async () => {
    const old = filled(8);
    const next = old.transfer();
    return [bytes(next), next.byteLength, old.byteLength, old.detached, next.detached, next.resizable];
  },
  'transfer: shorter keeps the first bytes': async () => {
    const old = filled(8);
    return [bytes(old.transfer(3)), old.byteLength, old.detached];
  },
  'transfer: longer is filled with zeros': async () => {
    const old = filled(4);
    return [bytes(old.transfer(7)), old.detached];
  },
  'transfer: to nothing': async () => {
    const old = filled(4);
    const next = old.transfer(0);
    return [next.byteLength, next.detached, old.detached];
  },
  'transfer: a view of the old buffer is empty afterwards': async () => {
    const old = filled(8);
    const view = new Uint8Array(old, 2, 4);
    old.transfer();
    return [view.length, view.byteLength, view.byteOffset];
  },
  'transfer: the length is read as an index': async () => {
    return [filled(8).transfer(2.9).byteLength, filled(8).transfer('3').byteLength, filled(8).transfer(NaN).byteLength, filled(8).transfer(null).byteLength, filled(8).transfer(-0.5).byteLength];
  },
  'transfer: a negative length': async () => filled(8).transfer(-1),
  'transfer: a length past the largest index': async () => filled(8).transfer(2 ** 53),
  'transfer: a BigInt length': async () => filled(8).transfer(1n),
  'transfer: a refused length leaves the old buffer whole': async () => {
    const old = filled(4);
    try { old.transfer(-1); } catch { /* refused */ }
    return [bytes(old), old.detached];
  },
  'transfer: a detached buffer': async () => { const old = filled(4); old.transfer(); return old.transfer(); },
  'transfer: a detached buffer, after the length is read': async () => { const old = filled(4); old.transfer(); return old.transfer(-1); },
  'transfer: not a buffer': async () => ArrayBuffer.prototype.transfer.call({}),
  'transfer: a typed array is not a buffer': async () => ArrayBuffer.prototype.transfer.call(new Uint8Array(4)),
  'transfer: a shared buffer': async () => ArrayBuffer.prototype.transfer.call(new SharedArrayBuffer(4)),
  'transfer: a resizable buffer stays resizable': async () => {
    const old = filled(4, { maxByteLength: 16 });
    const next = old.transfer();
    return [bytes(next), next.resizable, next.maxByteLength, old.detached];
  },
  'transfer: a resizable buffer to a new length stays resizable': async () => {
    const old = filled(4, { maxByteLength: 16 });
    const next = old.transfer(6);
    return [bytes(next), next.resizable, next.maxByteLength, old.detached];
  },
  'transfer: a resizable buffer past its largest length': async () => filled(4, { maxByteLength: 16 }).transfer(17),
  'transferToFixedLength: the same length': async () => {
    const old = filled(8);
    const next = old.transferToFixedLength();
    return [bytes(next), old.byteLength, old.detached, next.resizable];
  },
  'transferToFixedLength: shorter, as PDF.js cuts a font buffer to size': async () => {
    const old = filled(8);
    const next = old.transferToFixedLength(5);
    return [bytes(next), next.byteLength, old.detached, next.resizable];
  },
  'transferToFixedLength: longer': async () => bytes(filled(2).transferToFixedLength(4)),
  'transferToFixedLength: a resizable buffer becomes fixed': async () => {
    const old = filled(4, { maxByteLength: 16 });
    const same = old.transferToFixedLength();
    const other = filled(4, { maxByteLength: 16 }).transferToFixedLength(20);
    return [bytes(same), same.resizable, same.maxByteLength, old.detached, other.byteLength, other.resizable];
  },
  'transferToFixedLength: a detached buffer': async () => { const old = filled(4); old.transferToFixedLength(); return old.transferToFixedLength(2); },
  'transferToFixedLength: a shared buffer': async () => ArrayBuffer.prototype.transferToFixedLength.call(new SharedArrayBuffer(4)),
  'detached: false for a live buffer, an empty one too': async () => [new ArrayBuffer(4).detached, new ArrayBuffer(0).detached],
  'detached: true after the buffer went to a worker message': async () => {
    const buffer = new ArrayBuffer(4);
    structuredClone(buffer, { transfer: [buffer] });
    return buffer.detached;
  },
  'detached: not a buffer': async () => Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached').get.call({}),
  'detached: a shared buffer': async () => Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached').get.call(new SharedArrayBuffer(4)),
  'transfer and friends: how they are defined': async () => {
    const proto = ArrayBuffer.prototype;
    const t = Object.getOwnPropertyDescriptor(proto, 'transfer');
    const f = Object.getOwnPropertyDescriptor(proto, 'transferToFixedLength');
    const d = Object.getOwnPropertyDescriptor(proto, 'detached');
    return [t.writable, t.enumerable, t.configurable, t.value.name, t.value.length,
      f.writable, f.enumerable, f.configurable, f.value.name, f.value.length,
      typeof d.get, d.set, d.enumerable, d.configurable, d.get.name];
  },
  'transfer: not a constructor itself': async () => new ArrayBuffer.prototype.transfer(),

  // AbortSignal.any
  'any: follows the first source that aborts, with its reason': async () => {
    const a = new AbortController();
    const b = new AbortController();
    const signal = AbortSignal.any([a.signal, b.signal]);
    const before = signal.aborted;
    let events = 0;
    signal.addEventListener('abort', () => { events += 1; });
    b.abort('b went');
    a.abort('a went later');
    return [signal instanceof AbortSignal, before, signal.aborted, signal.reason, events];
  },
  'any: a source that had aborted already': async () => {
    const a = new AbortController();
    const b = new AbortController();
    b.abort('earlier');
    const signal = AbortSignal.any([a.signal, b.signal]);
    a.abort('after');
    return [signal.aborted, signal.reason];
  },
  'any: of two aborted sources the first in the list decides': async () => {
    const a = new AbortController();
    const b = new AbortController();
    b.abort('b');
    a.abort('a');
    return AbortSignal.any([a.signal, b.signal]).reason;
  },
  'any: the default reason is an AbortError': async () => {
    const a = new AbortController();
    const signal = AbortSignal.any([a.signal]);
    a.abort();
    return [signal.reason.name, signal.reason === a.signal.reason];
  },
  'any: no sources never aborts': async () => AbortSignal.any([]).aborted,
  'any: any iterable of signals': async () => {
    const a = new AbortController();
    const signal = AbortSignal.any(new Set([a.signal]));
    a.abort('set');
    return signal.reason;
  },
  'any: a signal made by any is a source like another': async () => {
    const a = new AbortController();
    const outer = AbortSignal.any([AbortSignal.any([a.signal])]);
    a.abort('through');
    return [outer.aborted, outer.reason];
  },
  'any: stops a listener given the signal': async () => {
    const a = new AbortController();
    const target = new EventTarget();
    let heard = 0;
    target.addEventListener('ping', () => { heard += 1; }, { signal: AbortSignal.any([a.signal]) });
    target.dispatchEvent(new Event('ping'));
    a.abort();
    target.dispatchEvent(new Event('ping'));
    return heard;
  },
  'any: throwIfAborted on the result': async () => {
    const a = new AbortController();
    const signal = AbortSignal.any([a.signal]);
    a.abort(new RangeError('stop'));
    signal.throwIfAborted();
  },
  'any: something that is not a signal': async () => AbortSignal.any([{}]),
  'any: not a list': async () => AbortSignal.any(5),
  'any: nothing given': async () => AbortSignal.any(),
  'any: how it is defined': async () => {
    const d = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
    return [d.writable, d.configurable, d.value.name, d.value.length];
  },
};

test('this runtime has its own of every function the file defines (the comparison needs them)', () => {
  for (const name of NAMES) assert.ok(own[name], `${name} is not in this Node`);
});

test('each definition gives what the runtime gives on the same cases', async () => {
  const native = {};
  for (const [name, run] of Object.entries(CASES)) native[name] = await outcome(run);
  const defined = await withDefinitions(async (added) => {
    assert.deepEqual(added, NAMES, 'every function was missing and is defined');
    for (const name of NAMES) {
      const [target, key] = PLACES[name];
      const now = Object.getOwnPropertyDescriptor(target, key);
      assert.notEqual(now.value ?? now.get, own[name].value ?? own[name].get, `${name} is the definition, not the runtime's own`);
    }
    const results = {};
    for (const [name, run] of Object.entries(CASES)) results[name] = await outcome(run);
    return results;
  });
  for (const name of Object.keys(CASES)) assert.deepEqual(defined[name], native[name], name);
});

test('the cases say what the standard says', async () => {
  // Fixed expectations for the cases that matter most, so the comparison
  // above cannot pass on two wrong answers.
  const results = await withDefinitions(async () => {
    const out = {};
    for (const [name, run] of Object.entries(CASES)) out[name] = await outcome(run);
    return out;
  });
  assert.deepEqual(results['withResolvers: the three parts, in order'].value, [['promise', 'resolve', 'reject'], true, 'function', 'function']);
  assert.equal(results['withResolvers: resolve settles the promise'].value, 7);
  assert.equal(results['withResolvers: reject settles the promise'].value, 'rejected RangeError');
  assert.equal(results['withResolvers: only the first call counts'].value, 'first');
  assert.deepEqual(results['withResolvers: a subclass gives its own kind'].value, [true, true]);
  assert.equal(results['withResolvers: called without a constructor'].threw, 'TypeError');
  assert.equal(results['withResolvers: a constructor that hands over no functions'].threw, 'TypeError');
  assert.deepEqual(results['withResolvers: how it is defined'].value, [true, false, true, 'withResolvers', 0]);
  assert.deepEqual(results['transfer: the same length moves the bytes and empties the old buffer'].value, [[1, 2, 3, 4, 5, 6, 7, 8], 8, 0, true, false, false]);
  assert.deepEqual(results['transfer: shorter keeps the first bytes'].value, [[1, 2, 3], 0, true]);
  assert.deepEqual(results['transfer: longer is filled with zeros'].value, [[1, 2, 3, 4, 0, 0, 0], true]);
  assert.equal(results['transfer: a negative length'].threw, 'RangeError');
  assert.deepEqual(results['transfer: a refused length leaves the old buffer whole'].value, [[1, 2, 3, 4], false]);
  assert.equal(results['transfer: a detached buffer'].threw, 'TypeError');
  assert.equal(results['transfer: a shared buffer'].threw, 'TypeError');
  assert.deepEqual(results['transfer: a resizable buffer to a new length stays resizable'].value, [[1, 2, 3, 4, 0, 0], true, 16, true]);
  assert.deepEqual(results['transferToFixedLength: shorter, as PDF.js cuts a font buffer to size'].value, [[1, 2, 3, 4, 5], 5, true, false]);
  assert.deepEqual(results['transferToFixedLength: a resizable buffer becomes fixed'].value, [[1, 2, 3, 4], false, 4, true, 20, false]);
  assert.deepEqual(results['detached: false for a live buffer, an empty one too'].value, [false, false]);
  assert.equal(results['detached: true after the buffer went to a worker message'].value, true);
  assert.deepEqual(results['any: follows the first source that aborts, with its reason'].value, [true, false, true, 'b went', 1]);
  assert.deepEqual(results['any: a source that had aborted already'].value, [true, 'earlier']);
  assert.equal(results['any: of two aborted sources the first in the list decides'].value, 'a');
  assert.deepEqual(results['any: the default reason is an AbortError'].value, ['AbortError', true]);
  assert.equal(results['any: no sources never aborts'].value, false);
  assert.equal(results['any: stops a listener given the signal'].value, 1);
  assert.equal(results['any: throwIfAborted on the result'].threw, 'RangeError');
  assert.equal(results['any: something that is not a signal'].threw, 'TypeError');
});

test('a runtime that has its own keeps its own: nothing is defined', () => {
  const before = NAMES.map((name) => Object.getOwnPropertyDescriptor(...PLACES[name]));
  assert.deepEqual(installStandardAdditions(), []);
  NAMES.forEach((name, i) => {
    const now = Object.getOwnPropertyDescriptor(...PLACES[name]);
    assert.equal(now.value, before[i].value, name);
    assert.equal(now.get, before[i].get, name);
    assert.equal(now.value ?? now.get, own[name].value ?? own[name].get, `${name} is still the runtime's own`);
  });
});

test('only what is missing is defined, each on its own', async () => {
  // A web view between the versions has some: 114 to 115 lacks AbortSignal.any
  // and Promise.withResolvers, 116 to 118 only the latter.
  await withDefinitions(async () => {
    Object.defineProperty(ArrayBuffer.prototype, 'transfer', own['ArrayBuffer.prototype.transfer']);
    Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', own['ArrayBuffer.prototype.transferToFixedLength']);
    Object.defineProperty(ArrayBuffer.prototype, 'detached', own['ArrayBuffer.prototype.detached']);
    assert.deepEqual(installStandardAdditions(), ['Promise.withResolvers', 'AbortSignal.any']);
    assert.equal(ArrayBuffer.prototype.transfer, own['ArrayBuffer.prototype.transfer'].value);
    Object.defineProperty(AbortSignal, 'any', own['AbortSignal.any']);
    delete Promise.withResolvers;
    assert.deepEqual(installStandardAdditions(), ['Promise.withResolvers']);
    assert.equal(AbortSignal.any, own['AbortSignal.any'].value);
    assert.deepEqual(installStandardAdditions(), [], 'a second call finds nothing missing');
  }, { install: false });
});

test('a scope without the parts a definition needs is left alone', () => {
  assert.deepEqual(installStandardAdditions({}), []);
  assert.deepEqual(installStandardAdditions(null), []);
  // No way to detach a buffer: no transfer is promised.
  const scope = { ArrayBuffer: class { get byteLength() { return 0; } }, Uint8Array };
  assert.deepEqual(installStandardAdditions(scope), []);
});

test('the file imports nothing: it is served as it is to PDF.js\'s worker', async () => {
  const source = await readFile(new URL('./standard-additions.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\bimport\(/);
  assert.match(source, /^installStandardAdditions\(\);$/m, 'importing the file installs');
});

// ── PDF.js through the definitions ────────────────────────────────────────
async function listFirstPage() {
  const { getDocument, OPS, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await readFile(new URL('../pdf/fixtures/cad-import-tekst.pdf', import.meta.url)));
  const task = getDocument({ data, useSystemFonts: true, verbosity: VerbosityLevel.ERRORS });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const list = await page.getOperatorList();
    const text = await page.getTextContent();
    return {
      operators: Array.from(list.fnArray),
      showsText: list.fnArray.includes(OPS.showText),
      setsFont: list.fnArray.includes(OPS.setFont),
      words: text.items.map((item) => item.str).join(' ').trim(),
    };
  } finally {
    await task.destroy();
  }
}

test('PDF.js opens a drawing and lists a page with text whole through the definitions', async () => {
  const native = await listFirstPage();
  assert.ok(native.showsText && native.setsFont && native.words, 'the fixture has a line of text in a font');

  // What a web view older than Chrome 119 does today: no drawing opens.
  await withDefinitions(async () => {
    await assert.rejects(listFirstPage(), /Promise\.withResolvers is not a function/);
  }, { install: false });

  // With only Promise.withResolvers (Chrome 109 to 113): the drawing opens,
  // and the page's list stops at its first text without a word to the caller.
  await withDefinitions(async () => {
    Object.defineProperty(Promise, 'withResolvers', own['Promise.withResolvers']);
    const cut = await listFirstPage();
    assert.equal(cut.showsText, false, 'the text is not in the list');
    assert.ok(cut.operators.length < native.operators.length, 'the list is cut short');
  }, { install: false });

  // With the definitions: the same list as with the runtime's own functions.
  await withDefinitions(async () => {
    const whole = await listFirstPage();
    assert.deepEqual(whole, native);
  });
});
