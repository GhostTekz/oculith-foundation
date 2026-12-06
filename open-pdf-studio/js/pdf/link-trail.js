// The link trail: jumps between drawings by a sheet link (/GoToR, Set Batch
// Link) or Go to Sheet, so Previous View / Next View (and the Back and
// Forward buttons on a tablet) also cross from one drawing to the other,
// like a browser. Within one drawing the per-document view history
// (core/view-history.js) keeps working as before; the trail is used when
// that history has nothing further back or forward.
//
// A tablet keeps one history of jumps over all drawings instead
// (core/jump-history.js); a jump between drawings reaches it from here.

import { createSignal } from 'solid-js';

const LIMIT = 50;

/** The trail itself, pure (tested): back and forward stacks of jumps. */
export function createLinkTrail(limit = LIMIT) {
  let back = [];
  let forward = [];
  return {
    /** A jump from one place { filePath, page } to another. */
    jump(from, to) {
      if (!from?.filePath || !to?.filePath || from.filePath === to.filePath) return;
      back.push({ from, to });
      if (back.length > limit) back = back.slice(-limit);
      forward = [];
    },
    /** With `page`: only while the drawing still shows the page the jump landed on. */
    canBack: (filePath, page) => back.length > 0 && back[back.length - 1].to.filePath === filePath
      && (page === undefined || !back[back.length - 1].to.page || back[back.length - 1].to.page === page),
    canForward: (filePath) => forward.length > 0 && forward[forward.length - 1].from.filePath === filePath,
    /** The place to show for Back (or null), moving the jump to the forward stack. */
    back(filePath) {
      if (!this.canBack(filePath)) return null;
      const j = back.pop();
      forward.push(j);
      return j.from;
    },
    forward(filePath) {
      if (!this.canForward(filePath)) return null;
      const j = forward.pop();
      back.push(j);
      return j.to;
    },
    /** A closed drawing leaves the trail. */
    drop(filePath) {
      back = back.filter((j) => j.from.filePath !== filePath && j.to.filePath !== filePath);
      forward = forward.filter((j) => j.from.filePath !== filePath && j.to.filePath !== filePath);
    },
    size: () => ({ back: back.length, forward: forward.length }),
  };
}

const trail = createLinkTrail();
const [rev, setRev] = createSignal(0);
const [lastJumpAt, setLastJumpAt] = createSignal(0);
export { lastJumpAt };

export function noteLinkJump(from, to) {
  trail.jump(from, to);
  setLastJumpAt(Date.now());
  setRev((v) => v + 1);
  import('../core/jump-history.js').then((m) => m.noteCrossJump(from, to)).catch(() => {});
}

/** A link inside a drawing was followed (its view history records the jump). */
export function noteLinkFollowed() {
  setLastJumpAt(Date.now());
}

const activeDoc = async () => (await import('../core/state.js')).getActiveDocument();

export function canTrailBack(filePath, page) { rev(); return trail.canBack(filePath, page); }
export function canTrailForward(filePath) { rev(); return trail.canForward(filePath); }

async function show(place) {
  const [{ state }, { createTab }, { loadPDFIfNeeded }, { goToPage }] = await Promise.all([
    import('../core/state.js'), import('../ui/chrome/tabs.js'), import('./loader.js'), import('./renderer.js'),
  ]);
  const { index } = createTab(place.filePath);
  await loadPDFIfNeeded(place.filePath, index);
  const doc = state.documents[index];
  if (!doc?.pdfDoc) return false;
  await goToPage(Math.min(Math.max(1, place.page || 1), doc.pdfDoc.numPages));
  return true;
}

export async function trailBack() {
  const doc = await activeDoc();
  const place = trail.back(doc?.filePath);
  setRev((v) => v + 1);
  return place ? show(place) : false;
}

export async function trailForward() {
  const doc = await activeDoc();
  const place = trail.forward(doc?.filePath);
  setRev((v) => v + 1);
  return place ? show(place) : false;
}
