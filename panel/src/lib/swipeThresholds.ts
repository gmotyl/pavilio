/**
 * When a finger-following drag counts as a swipe on release. Shared by the
 * alert cards (`AlertHost`) and the terminal carousel (`useTerminalSwipe`), so
 * both agree on what a swipe is.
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

/** True when a drag of `dist` px over `dt` ms across a `width` px surface commits. */
export function isPastSwipeThreshold(dist: number, dt: number, width: number): boolean {
  const ms = Math.max(1, dt);
  return dist > SWIPE_DISTANCE * width || (dist >= FLICK_MIN_PX && dist / ms > SWIPE_VELOCITY);
}
