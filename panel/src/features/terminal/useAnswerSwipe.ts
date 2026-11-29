import { useEffect } from "react";

interface Options {
  /** The element the swipe is read on (the answer pane body). */
  target: HTMLElement | null;
  /** Mobile + pane open + no side panel open. Off means no listeners at all. */
  enabled: boolean;
  /** Swipe left: the newer answer. */
  onNext: () => void;
  /** Swipe right: the older answer. */
  onPrevious: () => void;
  /** Pixels from a screen edge where a touch belongs to the Layout edge swipe. Default 24. */
  edgePx?: number;
}

/** Same thresholds as `useEdgeSwipe`, so the two gestures agree on what a swipe is. */
const MIN_DELTA_PX = 60;
const MAX_SLOPE = 0.7;

/**
 * Horizontal swipe on the answer pane: left steps to the newer answer, right
 * to the older one.
 *
 * Listeners are passive and never call `preventDefault`, so the pane scrolls
 * as it always did; a gesture only counts when it ends mostly horizontal and
 * far enough. A touch that starts within `edgePx` of either screen edge is
 * left to `useEdgeSwipe` in the Layout, which opens the side panels.
 */
export function useAnswerSwipe(opts: Options): void {
  const { target, enabled, onNext, onPrevious, edgePx = 24 } = opts;

  useEffect(() => {
    if (!target || !enabled) return;
    let startX = 0;
    let startY = 0;
    let active = false;

    const onTouchStart = (e: TouchEvent) => {
      active = false;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX <= edgePx || t.clientX >= window.innerWidth - edgePx) return;
      active = true;
      startX = t.clientX;
      startY = t.clientY;
    };

    // A second finger anywhere (the sibling composer included) makes the
    // gesture multi-touch: the touchstart bubbles to the window, not the body.
    const onWindowTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) active = false;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active) return;
      active = false;
      if (e.touches.length > 0) return; // another finger is still down
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(t.clientY - startY);
      if (absDx < MIN_DELTA_PX) return;
      if (absDy / absDx > MAX_SLOPE) return;
      if (dx < 0) onNext();
      else onPrevious();
    };

    const onTouchCancel = () => {
      active = false;
    };

    target.addEventListener("touchstart", onTouchStart, { passive: true });
    target.addEventListener("touchend", onTouchEnd, { passive: true });
    target.addEventListener("touchcancel", onTouchCancel, { passive: true });
    window.addEventListener("touchstart", onWindowTouchStart, { passive: true });
    return () => {
      target.removeEventListener("touchstart", onTouchStart);
      target.removeEventListener("touchend", onTouchEnd);
      target.removeEventListener("touchcancel", onTouchCancel);
      window.removeEventListener("touchstart", onWindowTouchStart);
    };
  }, [target, enabled, onNext, onPrevious, edgePx]);
}
