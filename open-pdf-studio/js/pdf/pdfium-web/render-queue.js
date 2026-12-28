// The order in which the PDFium web worker draws.
//
// The worker draws one thing at a time and cannot stop halfway. Everything
// used to go to it in the order it was asked, so work nobody was waiting
// for would hold up the sheet on screen. Here the sheet on screen goes first,
// then the sheet the reader is likely to turn to, then thumbnails. Jobs of
// one priority keep their order (the sharp cut-out of a zoomed sheet is asked
// before its new base, pdfjs-canvas-render.js).
//
// Pure: no worker, no DOM (render-queue.test.mjs).

export const ON_SCREEN = 0;
export const AHEAD = 1;
export const BACKGROUND = 2;

/** The result of a job that was no longer wanted, or that gave way to the sheet on screen. */
export const DROPPED = Symbol('render dropped');

/**
 * @param {{ interrupt?: (running: object, job: object) => boolean, beforeStart?: (job: object) => void }} [o]
 *   `interrupt`: stop the running job for `job`, the sheet on screen; true when
 *   the running work will now reject. `beforeStart`: called right before a job starts.
 */
export function createRenderQueue({ interrupt = () => false, beforeStart = () => {} } = {}) {
  const waiting = [];
  let running = null;

  function next() {
    if (running) return;
    let job = null;
    while (waiting.length && !job) {
      let at = 0;
      for (let i = 1; i < waiting.length; i++) if (waiting[i].priority < waiting[at].priority) at = i;
      const [taken] = waiting.splice(at, 1);
      if (taken.wanted && !taken.wanted()) taken.resolve(DROPPED);
      else job = taken;
    }
    if (!job) return;
    running = job;
    Promise.resolve().then(() => { beforeStart(job); return job.work(job); }).then(
      (value) => { running = null; job.resolve(value); next(); },
      (error) => {
        running = null;
        if (job.interrupted) job.resolve(DROPPED); else job.reject(error);
        next();
      },
    );
  }

  function makeRoomFor(job) {
    if (!running || job.priority !== ON_SCREEN || running.priority === ON_SCREEN) return;
    // The same sheet at another size: its parsed page is about to be of use.
    if (running.sheet === job.sheet || running.interrupted) return;
    running.interrupted = true;
    if (!interrupt(running, job)) running.interrupted = false;
  }

  return {
    /**
     * @param {{ sheet: string, priority?: number, wanted?: (() => boolean)|null, work: (job: object) => Promise<any> }} o
     * @returns {{ promise: Promise<any>, raise: (priority: number) => void }}
     */
    add({ sheet, priority = ON_SCREEN, wanted = null, work, ...rest }) {
      const job = { ...rest, sheet, priority, wanted, work, interrupted: false };
      const promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
      waiting.push(job);
      makeRoomFor(job);
      next();
      return {
        promise,
        /** Someone more urgent now waits for this same job: it can no longer be dropped by the first asker. */
        raise(to) {
          if (to >= job.priority) return;
          job.priority = to;
          job.wanted = null;
          if (running !== job) makeRoomFor(job);
        },
      };
    },
    get busy() { return !!running || waiting.length > 0; },
  };
}
