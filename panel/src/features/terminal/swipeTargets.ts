import { createContext, useCallback, useContext } from "react";

/**
 * The elements of a cell the mobile session swipe uses: the two it is read on
 * (the terminal area and the answer pane body) and the one the answer carousel
 * moves (the answer pane root).
 */
export type SwipeSlot = "area" | "body" | "pane";

export type RegisterSwipeTarget = (
  sessionId: string,
  slot: SwipeSlot,
  el: HTMLElement | null,
) => void;

/**
 * Provided by a terminals surface: where its cells report the elements the
 * session swipe listens on (the terminal area and the answer pane body). Per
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
