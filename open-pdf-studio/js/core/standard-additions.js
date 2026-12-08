// Standard functions the bundle calls and an older web view does not have.
//
// The page is built for Chrome 107 and later, and the app starts on Android
// System WebView 109 and later (MIN_WEBVIEW_MAJOR in MainActivity.kt). PDF.js
// calls functions that arrived after that; its legacy build defines many of
// them itself, but not these:
//   Promise.withResolvers (Chrome 119): without it no drawing opens.
//   ArrayBuffer.prototype.transfer, transferToFixedLength, detached (114):
//     without them PDF.js's worker cannot hand a font to the page, and a
//     page's drawing list stops at its first text.
//   AbortSignal.any (116): PDF.js's own annotation editor.
// Each is defined here as the standard words it, and only where it is
// missing: a web view that has its own keeps its own.
//
// This file imports nothing and runs as it is. It is the first import of the
// page (boot.js) and of every worker of the app; PDF.js's worker gets it
// through pdfjs-worker-shim.js. scripts/webview-floor.mjs lists every feature
// newer than the floor and fails the build when the bundle uses one that is
// neither defined here nor allowed there.

/** What this file defines, with the Chrome version that has its own. */
export const STANDARD_ADDITIONS = Object.freeze([
  Object.freeze({ name: 'Promise.withResolvers', since: 119 }),
  Object.freeze({ name: 'ArrayBuffer.prototype.transfer', since: 114 }),
  Object.freeze({ name: 'ArrayBuffer.prototype.transferToFixedLength', since: 114 }),
  Object.freeze({ name: 'ArrayBuffer.prototype.detached', since: 114 }),
  Object.freeze({ name: 'AbortSignal.any', since: 116 }),
]);

function method(target, name, fn) {
  Object.defineProperty(target, name, { value: fn, writable: true, enumerable: false, configurable: true });
}

// ── Promise.withResolvers (ECMA-262 27.2.4.9, NewPromiseCapability) ───────
const promiseMethods = {
  withResolvers() {
    const Constructor = this;
    let resolve;
    let reject;
    const promise = new Constructor((res, rej) => {
      if (resolve !== undefined || reject !== undefined) {
        throw new TypeError('Promise executor has already been invoked with non-undefined arguments');
      }
      resolve = res;
      reject = rej;
    });
    if (typeof resolve !== 'function' || typeof reject !== 'function') {
      throw new TypeError('Promise resolve or reject function is not callable');
    }
    return { promise, resolve, reject };
  },
};

// ── ArrayBuffer.prototype.transfer and friends (ECMA-262 25.1.6) ──────────
function arrayBufferAdditions(scope) {
  const ArrayBufferCtor = scope.ArrayBuffer;
  const Uint8ArrayCtor = scope.Uint8Array;
  // The getter's own check: a TypeError for anything but an ArrayBuffer (a
  // SharedArrayBuffer included).
  const byteLengthOf = Object.getOwnPropertyDescriptor(ArrayBufferCtor.prototype, 'byteLength').get;

  function isDetached(buffer) {
    if (byteLengthOf.call(buffer) !== 0) return false;
    try { new Uint8ArrayCtor(buffer); return false; } catch { return true; }
  }

  function toIndex(value) {
    const number = Math.trunc(+value);
    const index = Number.isNaN(number) ? 0 : number;
    if (index < 0 || index > Number.MAX_SAFE_INTEGER) throw new RangeError('Invalid array buffer length');
    return index;
  }

  // The old buffer gives up its memory: the only way a page has to detach one.
  function moved(buffer) {
    try {
      return scope.structuredClone(buffer, { transfer: [buffer] });
    } catch {
      throw new TypeError('Cannot detach this ArrayBuffer');
    }
  }

  // ArrayBufferCopyAndDetach: the new buffer is made first, so a length that
  // cannot be had leaves the old buffer as it was.
  function copyAndDetach(buffer, newLength, keepResizable) {
    const length = byteLengthOf.call(buffer);
    const wanted = newLength === undefined ? length : toIndex(newLength);
    if (isDetached(buffer)) throw new TypeError('Cannot transfer a detached ArrayBuffer');
    const resizable = buffer.resizable === true;
    if (wanted === length && (keepResizable || !resizable)) return moved(buffer);
    const result = keepResizable && resizable
      ? new ArrayBufferCtor(wanted, { maxByteLength: buffer.maxByteLength })
      : new ArrayBufferCtor(wanted);
    new Uint8ArrayCtor(result).set(new Uint8ArrayCtor(buffer, 0, Math.min(wanted, length)));
    moved(buffer);
    return result;
  }

  const methods = {
    transfer(newLength = undefined) { return copyAndDetach(this, newLength, true); },
    transferToFixedLength(newLength = undefined) { return copyAndDetach(this, newLength, false); },
    get detached() { return isDetached(this); },
  };
  return {
    transfer: methods.transfer,
    transferToFixedLength: methods.transferToFixedLength,
    detached: Object.getOwnPropertyDescriptor(methods, 'detached').get,
  };
}

// ── AbortSignal.any (DOM 3.2, "create a dependent abort signal") ──────────
function abortSignalAdditions(scope) {
  const AbortSignalCtor = scope.AbortSignal;
  const AbortControllerCtor = scope.AbortController;
  return {
    any(signals) {
      if (signals == null || typeof signals[Symbol.iterator] !== 'function') {
        throw new TypeError("Failed to execute 'any' on 'AbortSignal': the value is not a sequence");
      }
      const sources = Array.from(signals);
      for (const source of sources) {
        if (!(source instanceof AbortSignalCtor)) {
          throw new TypeError("Failed to execute 'any' on 'AbortSignal': a value of the sequence is not an AbortSignal");
        }
      }
      const controller = new AbortControllerCtor();
      const aborted = sources.find((source) => source.aborted);
      if (aborted) {
        controller.abort(aborted.reason);
        return controller.signal;
      }
      // The first source to abort decides; its listeners on the others go then.
      const settled = new AbortControllerCtor();
      for (const source of sources) {
        source.addEventListener('abort', () => {
          controller.abort(source.reason);
          settled.abort();
        }, { once: true, signal: settled.signal });
      }
      return controller.signal;
    },
  };
}

/**
 * Define in `scope` each of STANDARD_ADDITIONS it does not have.
 * @returns {string[]} the names defined by this call (none where the web view has its own)
 */
export function installStandardAdditions(scope = globalThis) {
  const added = [];
  const PromiseCtor = scope?.Promise;
  if (typeof PromiseCtor === 'function' && typeof PromiseCtor.withResolvers !== 'function') {
    method(PromiseCtor, 'withResolvers', promiseMethods.withResolvers);
    added.push('Promise.withResolvers');
  }

  const buffers = scope?.ArrayBuffer?.prototype;
  if (buffers && typeof scope.structuredClone === 'function' && typeof scope.Uint8Array === 'function') {
    let own = null;
    const additions = () => (own ??= arrayBufferAdditions(scope));
    for (const name of ['transfer', 'transferToFixedLength']) {
      if (typeof buffers[name] === 'function') continue;
      method(buffers, name, additions()[name]);
      added.push(`ArrayBuffer.prototype.${name}`);
    }
    if (!('detached' in buffers)) {
      Object.defineProperty(buffers, 'detached', { get: additions().detached, enumerable: false, configurable: true });
      added.push('ArrayBuffer.prototype.detached');
    }
  }

  const AbortSignalCtor = scope?.AbortSignal;
  if (typeof AbortSignalCtor === 'function' && typeof scope.AbortController === 'function'
      && typeof AbortSignalCtor.any !== 'function') {
    method(AbortSignalCtor, 'any', abortSignalAdditions(scope).any);
    added.push('AbortSignal.any');
  }
  return added;
}

installStandardAdditions();
