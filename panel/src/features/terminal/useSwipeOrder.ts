import { useEffect, useMemo, useState } from "react";
import { getActivityState, subscribeActivityTransitions } from "./useTerminalActivityChannel";
import type { SessionMeta } from "./useTerminalSessions";
import { swipeOrder } from "./swipeOrder";

/**
 * The live swipe order (see {@link swipeOrder}): recomputed whenever any
 * session's activity state changes, or the sessions, minimised set or visible
 * session do. Disabled, it returns `undefined` and subscribes to nothing.
 */
export function useSwipeOrder(input: {
  enabled: boolean;
  sessions: SessionMeta[];
  minimisedIds: readonly string[];
  visibleId: string | null;
}): string[] | undefined {
  const { enabled, sessions, minimisedIds, visibleId } = input;
  // Bumped on every activity transition; the order is derived from it.
  const [activityVersion, setActivityVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const bump = () => setActivityVersion((v) => v + 1);
    const off = subscribeActivityTransitions(bump);
    // A transition between render and subscribe would be missed: re-read once.
    bump();
    return off;
  }, [enabled]);
  return useMemo(
    () =>
      enabled
        ? swipeOrder({ sessions, activityOf: getActivityState, minimisedIds, visibleId })
        : undefined,
    // activityVersion stands in for the activity channel's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, sessions, minimisedIds, visibleId, activityVersion],
  );
}
