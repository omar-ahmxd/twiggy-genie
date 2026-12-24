/* Whether the chat follows new words to the end. Without a browser, so that it can be tested. */

type Box = { top: number; height: number; view: number };
const NEAR_END_PX = 80;
/** A finger that taps also moves a little. */
const TAP_PX = 6;

export function createFollow() {
  let following = true;
  let last: Box = { top: 0, height: 0, view: 0 };
  let finger: { y: number; top: number; was: boolean } | null = null;
  const nearEnd = (box: Box) => box.height - box.top - box.view < NEAR_END_PX;
  /** Stops before the page has scrolled, or the next word would take the movement back. */
  const stop = (box: Box) => { if (box.top > 0) following = false; };

  return {
    following: () => following,
    /** The user has sent something, so they want to see the answer. */
    start() { following = true; },
    /** The wheel, or a key such as Page up. */
    readUp: stop,
    touch(y: number, box: Box) { finger = { y, top: box.top, was: following }; },
    touchMoved(y: number, box: Box) { if (finger && y - finger.y > TAP_PX) stop(box); },
    touchEnded(box: Box) {
      if (!finger) return;
      const { top, was } = finger;
      finger = null;
      if (box.top > top ? nearEnd(box) : box.top === top && was) following = true;
    },
    /**
     * Going down to the end starts it again, but never under a finger. A view that moved up while no size changed was
     * moved by the reader, for example with the scroll bar. Otherwise a card shrank, and the browser moved it.
     */
    scrolled(box: Box) {
      if (box.top < last.top && box.height === last.height && box.view === last.view) following = false;
      else if (box.top > last.top && !finger && nearEnd(box)) following = true;
      last = box;
    },
    resized(box: Box) { last = box; },
  };
}
