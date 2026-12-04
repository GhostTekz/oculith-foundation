// Settles once the start's restore work is done: the last session reopened
// and the crash-recovery question answered (main.js restoreAfterStart).
// Code that opens drawings on its own at start waits for it, so it never
// races the user's Restore / Discard answer.

let settle;
const done = new Promise((resolve) => { settle = resolve; });
let isDone = false;

export function markStartRestored() {
  isDone = true;
  settle();
}

export function startRestored() {
  return done;
}

export function startRestoredNow() {
  return isDone;
}
