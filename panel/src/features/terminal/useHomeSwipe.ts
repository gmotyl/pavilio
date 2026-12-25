import { useEffect, useRef, useState, type RefObject } from "react";
import { blurTextInput, prefersReducedMotion, useSwipesEnabled } from "./useSessionSwipe";
import { useSwipeUpHome } from "./useSwipeUpHome";

/** Matches the `returning` transition on the surface. */
const RETURN_MS = 200;
/** From the top of the bottom bar's content to the label. */
const LABEL_GAP_PX = 28;

/**
 * The swipe up to Home on a terminals surface: the surface follows the finger
 * and a commit closes the keyboard and opens `/`.
 *
 * The follow is an inline `transform` written straight to the surface, so React
 * does not re-render per touchmove and no terminal is resized. It is removed,
 * not zeroed, once the drag is over: any transform would make the surface the
 * containing block of the `position: fixed` dialogs inside it. Under reduced
 * motion the surface stays put and only the label shows.
 */
export function useHomeSwipe(opts: {
  /** The bottom bar the swipe starts on. */
  target: HTMLElement | null;
  onNavTo: (path: string) => void;
}): {
  surfaceRef: RefObject<HTMLDivElement | null>;
  /** Where "Release for Home" sits above the surface's bottom; null while a release would not commit. */
  labelBottom: number | null;
} {
  const { target, onNavTo } = opts;
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const returnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [labelBottom, setLabelBottom] = useState<number | null>(null);

  const stopReturn = () => {
    if (returnTimer.current) clearTimeout(returnTimer.current);
    returnTimer.current = null;
  };
  const lower = () => {
    stopReturn();
    const surface = surfaceRef.current;
    if (!surface) return;
    delete surface.dataset.homeSwipe;
    surface.style.transform = "";
  };

  useSwipeUpHome({
    target,
    enabled: useSwipesEnabled(),
    onDrag: (dy, ready) => {
      const surface = surfaceRef.current;
      if (!surface) return;
      if (!prefersReducedMotion()) {
        stopReturn();
        surface.dataset.homeSwipe = "dragging";
        surface.style.transform = `translateY(${-dy}px)`;
      }
      // The composer's wrapper has no box, so the bar is measured by its first child.
      const barTop = target?.firstElementChild?.getBoundingClientRect().top ?? 0;
      setLabelBottom(
        ready ? surface.getBoundingClientRect().bottom - barTop + LABEL_GAP_PX : null,
      );
    },
    onCommit: () => {
      lower();
      setLabelBottom(null);
      blurTextInput();
      onNavTo("/");
    },
    onCancel: () => {
      setLabelBottom(null);
      const surface = surfaceRef.current;
      if (!surface?.dataset.homeSwipe) return;
      surface.dataset.homeSwipe = "returning";
      surface.style.transform = "translateY(0px)";
      stopReturn();
      returnTimer.current = setTimeout(lower, RETURN_MS);
    },
  });

  // Declared after the swipe, so it also clears the return its detach starts.
  useEffect(
    () => () => {
      if (returnTimer.current) clearTimeout(returnTimer.current);
    },
    [],
  );

  return { surfaceRef, labelBottom };
}
