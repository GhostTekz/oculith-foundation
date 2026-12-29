// Whether the desktop geometry engine (GEOS) answers in this app. The desktop
// installers carry it as a separate library that the app loads at start; the
// browser and the tablet have none, and a user may have removed or replaced
// the files. A feature that has no built-in equivalent asks here before it
// offers itself. Features with one just call the engine and keep the built-in
// result when it fails (annotations/geos-area.js).

import { createSignal } from 'solid-js';
import { invoke, isTauri } from './platform.js';

const UNKNOWN = Object.freeze({ known: false, active: false, version: null, reason: null });
const [status, setStatus] = createSignal(UNKNOWN);
let asked = null;

const inactive = (reason) => ({ known: true, active: false, version: null, reason });

/** Ask the desktop shell once; later calls share the answer. Never rejects. */
export function loadGeosStatus(ask = isTauri() ? () => invoke('geos_status') : null) {
  asked ??= (async () => {
    let answer;
    if (!ask) {
      answer = inactive('the browser has no geometry engine');
    } else {
      try {
        const got = await ask();
        answer = got?.active === true && typeof got.version === 'string'
          ? { known: true, active: true, version: got.version, reason: null }
          : inactive(typeof got?.reason === 'string' ? got.reason : 'the geometry engine did not start');
      } catch (error) {
        answer = inactive(String(error?.message ?? error));
      }
    }
    setStatus(Object.freeze(answer));
    return status();
  })();
  return asked;
}

/** `{ known, active, version, reason }`. Reactive; `known` is false until the shell answered. */
export function geosStatus() {
  void loadGeosStatus();
  return status();
}

/** Whether GEOS is active. Reactive: false until the shell answered. */
export function hasGeosEngine() {
  return geosStatus().active;
}

/** Forget the answer (tests). */
export function resetGeosStatus() {
  asked = null;
  setStatus(UNKNOWN);
}
