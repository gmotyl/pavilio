import { useEffect, useRef } from "react";

import { isPastFixedThreshold } from "../../lib/swipeThresholds";
import { LOCK_PX, MAX_SLOPE } from "./useTerminalSwipe";

/** Upward travel that commits; fixed, as a share of the height is too far for a thumb. */
export const HOME_SWIPE_PX = 96;
/** Touches this close to the bottom edge belong to the phone's own gesture. */
export const HOME_BOTTOM_EDGE_PX = 8;
/** Touches this close to a side edge belong to the Layout edge swipe. */
const SIDE_EDGE_PX = 24;

/** Whether the touch starts in something inside `target` that scrolls vertically: a list, a long draft. */
function startsInScroller(e: TouchEvent, target: HTMLElement): boolean {
  let el = e.target instanceof Element ? e.target : null;
  for (; el && el !== target; el = el.parentElement) {
    // Against the outer height: the composer sizes its field to `scrollHeight`,
    // so its border leaves the inside 2 px short of a draft that fits.
    if (!(el instanceof HTMLElement) || el.scrollHeight <= el.offsetHeight) continue;
    if (/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

/**
 * The upward swipe from the bottom of a terminals surface that opens Home.
 *
 * `touchmove` is non-passive: once the drag locks upward it is
 * `preventDefault`ed and reported through `onDrag`. A drag judged sideways or
 * downward is left to the browser to its end. Every locked drag ends in exactly
 * one of `onCommit` and `onCancel`; one that never locked ends in neither.
 */
export function useSwipeUpHome(opts: {
  /** The shortcut bar or the composer's rows; null attaches nothing. */
  target: HTMLElement | null;
  /** Mobile, and no side panel open. */
  enabled: boolean;
  /**
   * Upward travel after the lock, and whether a release now would commit.
   * `ready` goes by distance alone: a flick is only known at the release.
   */
  onDrag: (dy: number, ready: boolean) => void;
  onCommit: () => void;
  onCancel: () => void;
}): void {
  const { target, enabled } = opts;

  // Callbacks through a ref: a re-render with new closures must not reattach
  // the listeners (and drop the gesture state) mid-gesture.
  const callbacks = useRef(opts);
  callbacks.current = opts;

  useEffect(() => {
    if (!enabled || !target) return;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let lastUp = 0;
    let phase: "off" | "pending" | "locked" = "off";

    // An element removed under the finger still gets the rest of its touch, but
    // nothing bubbles to `target`: it is watched itself, or the drag would hang.
    let touched: EventTarget | null = null;
    const watched = ["touchmove", "touchend", "touchcancel"] as const;
    const onTouchedGone = () => {
      if (!target.contains(touched as Node)) abort();
    };
    const watch = (el: EventTarget | null) => {
      for (const type of watched) touched?.removeEventListener(type, onTouchedGone);
      touched = el;
      for (const type of watched) el?.addEventListener(type, onTouchedGone, { passive: true });
    };

    const abort = () => {
      watch(null);
      const wasLocked = phase === "locked";
      phase = "off";
      if (wasLocked) callbacks.current.onCancel();
    };

    const onTouchStart = (e: TouchEvent) => {
      abort();
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX <= SIDE_EDGE_PX || t.clientX >= window.innerWidth - SIDE_EDGE_PX) return;
      if (t.clientY >= window.innerHeight - HOME_BOTTOM_EDGE_PX) return;
      if (startsInScroller(e, target)) return;
      phase = "pending";
      watch(e.target);
      startX = t.clientX;
      startY = t.clientY;
      startT = Date.now();
    };

    // The touchstart of a second finger bubbles to the window, wherever it lands.
    const onWindowTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) abort();
    };

    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (phase === "off" || !t) return;
      const up = startY - t.clientY;
      if (phase === "pending") {
        const absDx = Math.abs(t.clientX - startX);
        if (Math.max(absDx, Math.abs(up)) < LOCK_PX) return;
        if (up <= 0 || absDx / up > MAX_SLOPE) {
          phase = "off";
          return;
        }
        phase = "locked";
      }
      e.preventDefault();
      lastUp = Math.max(0, up);
      callbacks.current.onDrag(lastUp, lastUp >= HOME_SWIPE_PX);
    };

    const onTouchEnd = (e: TouchEvent) => {
      const wasLocked = phase === "locked";
      watch(null);
      phase = "off";
      if (!wasLocked) return;
      e.preventDefault(); // no click on the button the drag started on
      const t = e.changedTouches[0];
      const up = t ? startY - t.clientY : lastUp;
      if (isPastFixedThreshold(up, Date.now() - startT, HOME_SWIPE_PX)) {
        callbacks.current.onCommit();
      } else {
        callbacks.current.onCancel();
      }
    };

    target.addEventListener("touchstart", onTouchStart, { passive: true });
    target.addEventListener("touchmove", onTouchMove, { passive: false });
    target.addEventListener("touchend", onTouchEnd, { passive: false });
    target.addEventListener("touchcancel", abort, { passive: true });
    window.addEventListener("touchstart", onWindowTouchStart, { passive: true });
    return () => {
      // Detached mid-drag: the release never reaches a listener.
      abort();
      target.removeEventListener("touchstart", onTouchStart);
      target.removeEventListener("touchmove", onTouchMove);
      target.removeEventListener("touchend", onTouchEnd);
      target.removeEventListener("touchcancel", abort);
      window.removeEventListener("touchstart", onWindowTouchStart);
    };
  }, [enabled, target]);
}
