import { useEffect, useRef } from "react";

import { isPastSwipeThreshold } from "../../lib/swipeThresholds";

export type SwipeDirection = "next" | "previous";

interface Options {
  /** The answer pane body and the terminal area of the visible cell. Nulls are skipped. */
  targets: readonly (HTMLElement | null)[];
  /** Mobile + no side panel open. Off means no listeners at all. */
  enabled: boolean;
  /** True in /terminals (the answer carousel follows the finger); false on a project tab. */
  follow: boolean;
  /** A gesture began that could commit (accepted single-finger touchstart off the edges). */
  onStart?: () => void;
  /** Follow mode, after the horizontal lock: the drag so far and its direction. */
  onDrag?: (dx: number, dir: SwipeDirection) => void;
  /** A qualifying swipe: left is `"next"`, right is `"previous"`. */
  onCommit: (dir: SwipeDirection) => void;
  /** Follow mode: a locked drag released short of the threshold. */
  onCancel?: () => void;
  /** Pixels from a screen edge where a touch belongs to the Layout edge swipe. Default 24. */
  edgePx?: number;
}

/** Release mode: the same thresholds as `useEdgeSwipe`, so the gestures agree. */
const MIN_DELTA_PX = 60;
const MAX_SLOPE = 0.7;
/** Follow mode: travel before a drag is judged horizontal (locked) or vertical. */
const LOCK_PX = 10;

function sameElements(a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean {
  return a.length === b.length && a.every((el, i) => el === b[i]);
}

const dirOf = (dx: number): SwipeDirection => (dx < 0 ? "next" : "previous");

/**
 * Horizontal swipe on the visible terminal cell (answer pane body + terminal
 * area) that switches sessions.
 *
 * Release mode (`follow: false`, a project tab): passive listeners, never a
 * `preventDefault`; a gesture counts when it ends mostly horizontal and far
 * enough.
 *
 * Follow mode (`follow: true`, the /terminals carousel): `touchmove` is
 * non-passive. Once the drag locks horizontal it is `preventDefault`ed (the
 * pane stops scrolling) and reported through `onDrag`; before the lock nothing
 * is prevented, and a drag judged vertical stays a scroll to the end. Release
 * commits past the `AlertHost` swipe threshold (share of the width or a
 * flick), otherwise cancels.
 *
 * A touch that starts within `edgePx` of either screen edge is left to
 * `useEdgeSwipe` in the Layout, which opens the side panels. A second finger
 * anywhere, or a `touchcancel`, aborts the gesture (`onCancel` once a follow
 * drag has locked). Nested targets handle each event once.
 */
export function useTerminalSwipe(opts: Options): void {
  const { targets, enabled, follow, edgePx = 24 } = opts;

  // Callbacks through a ref: a re-render with new closures must not reattach
  // the listeners (and drop the gesture state) mid-gesture.
  const callbacks = useRef(opts);
  callbacks.current = opts;

  // Attach per element identity, not per array identity: a fresh `targets`
  // array holding the same elements keeps the listeners (and the gesture).
  const stable = useRef<readonly HTMLElement[]>([]);
  const present = targets.filter((el): el is HTMLElement => el != null);
  if (!sameElements(stable.current, present)) stable.current = present;
  const elements = stable.current;

  useEffect(() => {
    if (!enabled || elements.length === 0) return;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let width = 0;
    let active = false;
    // Follow mode only: "pending" until the drag is judged, then locked or vertical.
    let axis: "pending" | "horizontal" | "vertical" = "pending";
    let lastDx = 0;
    // Nested targets (the answer pane inside the terminal area) see the same
    // bubbling event twice; only its first handler counts.
    const handled = new WeakSet<Event>();
    const firstSight = (e: Event): boolean => {
      if (handled.has(e)) return false;
      handled.add(e);
      return true;
    };

    // A gesture that ends without a release: a locked follow drag has painted
    // the carousel, so it is cancelled (put back); anything else just stops.
    const abort = () => {
      if (active && follow && axis === "horizontal") callbacks.current.onCancel?.();
      active = false;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!firstSight(e)) return;
      abort();
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX <= edgePx || t.clientX >= window.innerWidth - edgePx) return;
      active = true;
      axis = "pending";
      lastDx = 0;
      startX = t.clientX;
      startY = t.clientY;
      startT = Date.now();
      // The widest target is the visible cell: the innermost one (the answer
      // pane body) can be narrower, and the threshold is a share of the cell.
      width =
        Math.max(0, ...elements.map((el) => el.getBoundingClientRect().width)) ||
        window.innerWidth;
      callbacks.current.onStart?.();
    };

    // The touchstart of a second finger bubbles to the window, wherever it lands.
    const onWindowTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) abort();
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!firstSight(e)) return;
      if (!active || axis === "vertical") return;
      const t = e.touches[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(t.clientY - startY);
      if (axis === "pending") {
        if (absDx >= LOCK_PX && absDy / absDx <= MAX_SLOPE) axis = "horizontal";
        else if (absDy >= LOCK_PX) axis = "vertical";
        if (axis !== "horizontal") return;
      }
      e.preventDefault();
      lastDx = dx;
      callbacks.current.onDrag?.(dx, dirOf(dx));
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!firstSight(e)) return;
      if (!active) return;
      if (e.touches.length > 0) {
        abort(); // another finger is still down
        return;
      }
      active = false;
      const t = e.changedTouches[0];
      const dx = t ? t.clientX - startX : lastDx;
      if (follow) {
        if (axis !== "horizontal") return;
        if (isPastSwipeThreshold(Math.abs(dx), Date.now() - startT, width)) {
          callbacks.current.onCommit(dirOf(dx));
        } else {
          callbacks.current.onCancel?.();
        }
        return;
      }
      if (!t) return;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(t.clientY - startY);
      if (absDx < MIN_DELTA_PX) return;
      if (absDy / absDx > MAX_SLOPE) return;
      callbacks.current.onCommit(dirOf(dx));
    };

    const onTouchCancel = (e: TouchEvent) => {
      if (!firstSight(e)) return;
      abort();
    };

    for (const el of elements) {
      el.addEventListener("touchstart", onTouchStart, { passive: true });
      if (follow) el.addEventListener("touchmove", onTouchMove, { passive: false });
      el.addEventListener("touchend", onTouchEnd, { passive: true });
      el.addEventListener("touchcancel", onTouchCancel, { passive: true });
    }
    window.addEventListener("touchstart", onWindowTouchStart, { passive: true });
    return () => {
      // Detached mid-gesture (the targets changed, e.g. the visible pane
      // registered; the swipe was disabled; unmount): the rest of the gesture
      // never reaches a listener, so a locked drag is cancelled here.
      abort();
      for (const el of elements) {
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
        el.removeEventListener("touchcancel", onTouchCancel);
      }
      window.removeEventListener("touchstart", onWindowTouchStart);
    };
  }, [enabled, follow, edgePx, elements]);
}
