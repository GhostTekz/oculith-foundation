// What went wrong in the page, for the problem log the app keeps on this
// computer (src-tauri/src/problem_log.rs): errors, slow steps, a frozen
// window, failed commands and AI tools, scale warnings.
//
// A problem is a code from the list below with numbers and fixed words.
// Everything else is dropped here, before the app sees it: an error's words,
// a file's name or anything typed or drawn can hold a customer's work, so
// there is no way to pass it. Off the desktop app this does nothing.
import { invoke, isTauri } from './platform.js';

/** Words that are one of a list, or an id of the app's own (a command, a tool). */
const ID = Symbol('id');
const isId = (v) => typeof v === 'string' && v.length <= 60 && /^[a-z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*$/u.test(v);

/** Each code and the fields it may have: a list of words, ID, or Number. */
const PROBLEMS = new Map(Object.entries({
  'page.error': { type: ID, like: ['undefined-value', 'not-a-function', 'invoke-refused', 'network', 'memory', 'import', 'other'] },
  'page.rejection': { type: ID, like: ['undefined-value', 'not-a-function', 'invoke-refused', 'network', 'memory', 'import', 'other'] },
  'page.slow': { op: ID, ms: Number },
  'page.frozen': { ms: Number },
  'scale.mismatch': { did: ['shown', 'reviewed', 'dismissed'] },
  'command.failed': { id: ID, type: ID },
  'file.open-failed': { type: ID, why: ['damaged', 'password', 'no-room', 'not-found', 'refused', 'memory', 'other'] },
  'file.save-failed': { type: ID, why: ['damaged', 'password', 'no-room', 'not-found', 'refused', 'memory', 'other'] },
  'ai.tool-failed': { id: ID, how: ['threw', 'refused'] },
}));

/** Add codes with their fields (an edition's own problems). */
export function defineProblems(list) {
  for (const [code, fields] of Object.entries(list)) PROBLEMS.set(code, fields);
}

/** `{ code, numbers, words, at }` as it may be kept, or null for a code that is not defined. */
export function problemOf(code, fields = {}, at = []) {
  const known = PROBLEMS.get(code);
  if (!known) return null;
  const numbers = {}, words = {};
  for (const [name, allowed] of Object.entries(known)) {
    const v = fields[name];
    if (allowed === Number) { if (Number.isFinite(v)) numbers[name] = Math.round(v); }
    else if (allowed === ID ? isId(v) : allowed.includes(v)) words[name] = v;
  }
  return { code, numbers, words, at: at.slice(0, 5) };
}

/** Keep a problem. Never throws and never waits. */
export function noteProblem(code, fields, at) {
  try {
    if (!isTauri()) return;
    const problem = problemOf(code, fields, at);
    if (problem) Promise.resolve(invoke('problem_note', { problem })).catch(() => {});
  } catch { /* the log must never break what it reports on */ }
}

/** The places of an error in the app's own scripts: "renderer-3f2a.js:12:345", nearest first. */
export function placesOf(error) {
  const out = [];
  for (const line of String(error?.stack || '').split('\n').slice(0, 40)) {
    // Our scripts are served by the app; an extension's or a blob's are not ours to name.
    const m = /(?:https?:\/\/(?:tauri\.localhost|localhost(?::\d+)?)|tauri:\/\/localhost)\/(?:[^\s?#():]*\/)?([\w.-]+\.(?:js|jsx|mjs))(?:\?[^\s:()]*)?:(\d+):(\d+)/u.exec(line);
    if (m) out.push(`${m[1]}:${m[2]}:${m[3]}`);
    if (out.length === 5) break;
  }
  return out;
}

const LIKE = [
  ['undefined-value', /(?:of|reading|property).*(?:undefined|null)|(?:undefined|null) is not an object|is not defined|can't find variable/iu],
  ['not-a-function', /is not a (?:function|constructor)/iu],
  ['invoke-refused', /not allowed|forbidden path|command .* not found/iu],
  ['import', /dynamically imported|importing a module|module script/iu],
  ['network', /failed to fetch|load failed|network/iu],
  ['memory', /out of memory|allocation|maximum call stack/iu],
];

/** What kind of error it is, in fixed words: its class and what its message is like. */
export function kindOf(error) {
  const name = String(error?.name || 'Error').replace(/([a-z])([A-Z])/gu, '$1-$2').toLowerCase();
  const text = String(error?.message ?? error ?? '');
  // The class of a thrown string or an unknown one says nothing: "error".
  const type = /^(?:type|range|reference|syntax|uri|eval|aggregate)-error$|^(?:abort|not-allowed|not-found|quota-exceeded|invalid-state|data-clone|security|timeout|network)-error$/u.test(name) ? name : 'error';
  return { type, like: LIKE.find(([, re]) => re.test(text))?.[0] || 'other' };
}

const WHY = [
  ['password', /password|encrypted/iu],
  ['no-room', /no space|disk full|not enough space|too little room|quota|os error (?:28|112)\b/iu],
  ['not-found', /no such file|not found|cannot find the (?:file|path)|os error [23]\b/iu],
  ['refused', /permission|access is denied|read-only|not allowed|forbidden|sharing violation|used by another process|os error (?:5|13|30|32)\b/iu],
  ['memory', /out of memory|allocation/iu],
  ['damaged', /invalid pdf|corrupt|damaged|malformed|xref|trailer|startxref|parse|header/iu],
];

/** Keep that a drawing did not open or was not saved, and why in fixed words. */
export function noteFileFailure(code, error) {
  const text = `${error?.name ?? ''} ${error?.message ?? error ?? ''}`;
  noteError(code, error, { why: WHY.find(([, re]) => re.test(text))?.[0] || 'other' });
}

/** Keep an error under `code`, with its kind and places. */
export function noteError(code, error, fields = {}) {
  noteProblem(code, { ...kindOf(error), ...fields }, placesOf(error));
}

// How long a step may take before it is a problem (ms). Only steps a person
// waits for; the rest are in the timings (perf.js).
const SLOW = { 'page.render': 4000, 'page.bitmap': 4000, 'page.preview': 4000, 'page.textLayer': 4000, 'load.page': 6000, 'open.pdfjs': 8000, 'open.read': 8000, 'index.rebuild': 6000, save: 15000 };
export const FROZEN_MS = 2000;

/** A step took `ms` (perf.js): kept when that is too long. */
export function noteTiming(op, ms) {
  if (ms >= (SLOW[op] ?? Infinity)) noteProblem('page.slow', { op, ms });
}

/** The window drew nothing for `ms` (perf.js): kept when a person sees it hang. */
export function noteStall(ms) {
  // Longer than ten minutes is a computer that slept, not a hang.
  if (ms >= FROZEN_MS && ms < 600_000) noteProblem('page.frozen', { ms });
}

/** Keep the page's uncaught errors from now on. */
export function watchErrors(target = globalThis) {
  target.addEventListener?.('error', (e) => {
    // A picture or script that did not load has no error object, and a
    // browser's own note about resize observers is harmless.
    if (!e.error && !e.message) return;
    if (/ResizeObserver loop/u.test(String(e.message))) return;
    noteError('page.error', e.error || { name: 'Error', message: e.message });
  });
  target.addEventListener?.('unhandledrejection', (e) => noteError('page.rejection', e.reason));
}
