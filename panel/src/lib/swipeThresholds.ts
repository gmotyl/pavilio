/**
 * When a finger-following drag counts as a swipe on release. Shared by the
 * alert cards (`AlertHost`), the terminal carousel (`useTerminalSwipe`) and the
 * swipe up to Home (`useSwipeUpHome`), so all agree on what a swipe is.
 */

/** A release past this share of the dragged surface's width commits. */
export const SWIPE_DISTANCE = 0.35;
/** ...as does one faster than this, in px/ms over the whole drag. */
export const SWIPE_VELOCITY = 0.6;
/**
 * ...but only once the pointer has travelled this far, in px: a 1px jitter
 * inside one millisecond reads as a huge velocity and is a tap, not a flick.
 */
export const FLICK_MIN_PX = 8;

function isFlick(dist: number, dt: number): boolean {
  return dist >= FLICK_MIN_PX && dist / Math.max(1, dt) > SWIPE_VELOCITY;
}

/** True when a drag of `dist` px over `dt` ms across a `width` px surface commits. */
export function isPastSwipeThreshold(dist: number, dt: number, width: number): boolean {
  return dist > SWIPE_DISTANCE * width || isFlick(dist, dt);
}

/** The same for a gesture with a fixed distance: a drag of `px` or more, or a flick. */
export function isPastFixedThreshold(dist: number, dt: number, px: number): boolean {
  return dist >= px || isFlick(dist, dt);
}
