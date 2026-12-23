// The thread's scrolling rules, as plain sums (src/components/chat/use-thread-scroll.ts does the
// DOM part).

/** Space kept above a message that was scrolled to. */
export const TOP_GAP = 16;
/** A sent message taller than this share of the view shows only its end, so the reply's start is
 *  on screen too. */
const SENT_SHARE = 0.35;
/** This close to the end counts as at the end. */
const NEAR = 32;

/** Where to scroll so a message just sent sits near the top. `top` and `height` are the message's
 *  place in the scrolled content. */
export function sentScrollTop(top: number, height: number, view: number) {
  return Math.max(0, Math.round(Math.max(top - TOP_GAP, top + height - view * SENT_SHARE)));
}

/** Whether to keep following new text after a scroll. It stops as soon as the person moves up, and
 *  starts again when they come down to the end of the reply itself: not the blank space kept below
 *  a short one, or the reply would drag them along once it outgrew it. */
export function followAfterScroll(
  following: boolean,
  { top, last, view, height, padded }: { top: number; last: number; view: number; height: number; padded: boolean },
) {
  const left = height - view - top;
  // Content that shrinks pulls the view up with it: still at the end, so nobody moved.
  if (top < last - 0.5 && left > 1) return false;
  if (top > last + 0.5 && left <= NEAR && !padded) return true;
  return following;
}
