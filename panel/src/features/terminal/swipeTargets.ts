import { createContext, useCallback, useContext } from "react";

/**
 * The elements of a cell the mobile swipes use: the two the session swipe is
 * read on (the terminal area and the answer pane body), the one the answer
 * carousel moves (the answer pane root), and the one the swipe up to Home
 * starts on (the answer pane's composer rows).
 */
export type SwipeSlot = "area" | "body" | "pane" | "composer";

export type RegisterSwipeTarget = (
  sessionId: string,
  slot: SwipeSlot,
  el: HTMLElement | null,
) => void;

/**
 * Provided by a terminals surface: where its cells report the elements the
 * swipes use (see {@link SwipeSlot}). Per
 * surface, not module-wide, because the same session can be mounted by two
 * surfaces at once (a project tab and the terminal drawer).
 */
export const SwipeTargetsContext = createContext<RegisterSwipeTarget | null>(null);

/**
 * A callback ref that reports `el` as this session's `slot` to the enclosing
 * surface. Outside a surface it does nothing.
 */
export function useSwipeTargetRef(
  sessionId: string,
  slot: SwipeSlot,
): (el: HTMLElement | null) => void {
  const register = useContext(SwipeTargetsContext);
  return useCallback(
    (el: HTMLElement | null) => register?.(sessionId, slot, el),
    [register, sessionId, slot],
  );
}
