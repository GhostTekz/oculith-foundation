// The lift position of a grip drag or body drag.
//
// Moves are handled once per frame, and the waiting move is flushed before
// the release (tool-dispatcher.js). The release itself carries a position
// too, and it can lie past the last move the tool handled: a pointer that
// kept moving while its last move event was still on its way, or an input
// source that reports the final position only with the release. The grip or
// the markup then stopped short of where the finger or pen was lifted.
//
// `liftMove` gives the one extra move to handle before the drag finishes, in
// the same terms as the moves before it (the target of the last move, so the
// position resolves against the same page). Null when the release is where
// the last handled move was, or when the gesture never moved (a tap is not a
// drag: its release position changes nothing).

/**
 * @param {{clientX:number, clientY:number, target?:any, pointerType?:string}|null} last
 *   the last move the drag handled, or null when it handled none
 * @param {{clientX?:number, clientY?:number, pointerType?:string, shiftKey?:boolean, ctrlKey?:boolean, altKey?:boolean, metaKey?:boolean}} up
 *   the release event
 * @returns {object|null} the move to handle before finishing
 */
export function liftMove(last, up) {
  if (!last || !up) return null;
  const x = up.clientX;
  const y = up.clientY;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x === last.clientX && y === last.clientY) return null;
  return {
    type: 'pointermove',
    clientX: x,
    clientY: y,
    target: last.target,
    pointerType: up.pointerType ?? last.pointerType,
    button: 0,
    buttons: 1,
    shiftKey: !!up.shiftKey,
    ctrlKey: !!up.ctrlKey,
    altKey: !!up.altKey,
    metaKey: !!up.metaKey,
    preventDefault() {},
    stopPropagation() {},
  };
}
