import test from 'node:test';
import assert from 'node:assert/strict';

const sent = [];
globalThis.window = globalThis;
globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => { sent.push([cmd, args]); } } };
const { defineProblems, kindOf, noteError, noteFileFailure, noteProblem, noteStall, noteTiming, placesOf, problemOf, watchErrors } = await import('./problem-log.js');
const last = () => sent.at(-1)?.[1].problem;

test('only defined codes, fields and words are passed on', () => {
  assert.equal(problemOf('page.unknown', { ms: 1 }), null);
  assert.deepEqual(problemOf('page.slow', { op: 'page.render', ms: 4321.6, file: 'Smith Tower.pdf' }), { code: 'page.slow', numbers: { ms: 4322 }, words: { op: 'page.render' }, at: [] });
  assert.deepEqual(problemOf('page.slow', { op: 'Smith Tower E-101.pdf', ms: 'long' }), { code: 'page.slow', numbers: {}, words: {}, at: [] });
  assert.deepEqual(problemOf('scale.mismatch', { did: 'something else' }).words, {});
});

test('an error keeps its kind and places, never its words', () => {
  const error = new TypeError("Cannot read properties of undefined (reading 'Smith Tower')");
  error.stack = `TypeError: Cannot read properties of undefined (reading 'Smith Tower')
    at draw (http://tauri.localhost/assets/renderer-3f2a.js:12:345)
    at http://localhost:3041/js/pdf/loader.js?t=17:7:1
paint@tauri://localhost/assets/index-9.js:1:2
    at other (file:///srv/someone/Smith.js:1:1)
    at ext (https://example.com/evil.js:1:1)`;
  noteError('page.error', error);
  assert.equal(sent.at(-1)[0], 'problem_note');
  assert.deepEqual(last(), { code: 'page.error', numbers: {}, words: { type: 'type-error', like: 'undefined-value' }, at: ['renderer-3f2a.js:12:345', 'loader.js:7:1', 'index-9.js:1:2'] });
  assert.doesNotMatch(JSON.stringify(last()), /Smith|someone|example/u);
  assert.deepEqual(kindOf('Smith Tower.pdf is not allowed'), { type: 'error', like: 'invoke-refused' });
  const named = new Error('x'); named.name = 'SmithTowerError';
  assert.deepEqual(kindOf(named), { type: 'error', like: 'other' });
  assert.deepEqual(kindOf(undefined), { type: 'error', like: 'other' });
  assert.deepEqual(placesOf(null), []);
});

test('a drawing that does not open or save is kept with a fixed reason, never its name', () => {
  const why = (code, error) => { noteFileFailure(code, error); return [last().code, last().words.why]; };
  const pdf = (name, message) => Object.assign(new Error(message), { name });
  assert.deepEqual(why('file.open-failed', pdf('InvalidPDFException', 'Invalid PDF structure.')), ['file.open-failed', 'damaged']);
  assert.deepEqual(why('file.open-failed', pdf('PasswordException', 'No password given')), ['file.open-failed', 'password']);
  assert.deepEqual(why('file.open-failed', 'Smith Tower.pdf: The system cannot find the file specified. (os error 2)'), ['file.open-failed', 'not-found']);
  assert.deepEqual(why('file.save-failed', 'Smith Tower.pdf: No space left on device (os error 28)'), ['file.save-failed', 'no-room']);
  assert.deepEqual(why('file.save-failed', 'Access is denied. (os error 5)'), ['file.save-failed', 'refused']);
  assert.deepEqual(why('file.save-failed', new Error('Smith Tower E-101')), ['file.save-failed', 'other']);
  assert.doesNotMatch(JSON.stringify(sent), /Smith/u);
});

test('slow steps and a frozen window are kept, normal ones and a computer that slept are not', () => {
  const before = sent.length;
  noteTiming('page.render', 900);
  noteTiming('file.rangeReadMB', 90_000);
  noteStall(300);
  noteStall(3_600_000);
  assert.equal(sent.length, before);
  noteTiming('page.render', 5000);
  assert.deepEqual(last(), { code: 'page.slow', numbers: { ms: 5000 }, words: { op: 'page.render' }, at: [] });
  noteStall(2500);
  assert.equal(last().code, 'page.frozen');
});

test('uncaught errors are kept, a picture that did not load is not', () => {
  const listeners = {};
  watchErrors({ addEventListener: (name, fn) => { listeners[name] = fn; } });
  const before = sent.length;
  listeners.error({});
  listeners.error({ message: 'ResizeObserver loop completed with undelivered notifications.' });
  assert.equal(sent.length, before);
  listeners.error({ message: 'x is not a function' });
  assert.deepEqual([last().code, last().words.like], ['page.error', 'not-a-function']);
  listeners.unhandledrejection({ reason: 'gone' });
  assert.equal(last().code, 'page.rejection');
});

test('an edition can add its own codes, and a failing log breaks nothing', () => {
  noteProblem('takeoff.kept', { why: 'user' });
  assert.notEqual(last().code, 'takeoff.kept');
  defineProblems({ 'takeoff.kept': { why: ['user', 'page'], pct: Number } });
  noteProblem('takeoff.kept', { why: 'user', pct: 3 });
  assert.deepEqual(last(), { code: 'takeoff.kept', numbers: { pct: 3 }, words: { why: 'user' }, at: [] });
  globalThis.__TAURI__.core.invoke = () => { throw new Error('gone'); };
  noteProblem('page.slow', { op: 'page.render', ms: 1 });
  globalThis.__TAURI__.core.invoke = async () => { throw new Error('an older app'); };
  noteProblem('page.slow', { op: 'page.render', ms: 1 });
});
