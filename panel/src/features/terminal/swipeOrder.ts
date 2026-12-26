import type { ActivityState } from "./useTerminalActivityChannel";
import type { SessionMeta } from "./useTerminalSessions";

/**
 * The swipe order of the global view: the priority list of non-minimised
 * sessions a mobile swipe steps through. Groups rank attention in the visible
 * session's project, then attention elsewhere, then busy, then idle; inside a
 * group the global session order holds. The visible session stays in the list
 * at its ranked place, so a swipe can move away from it. A null or unknown
 * `visibleId` leaves the same-project group empty.
 */
export function swipeOrder(input: {
  sessions: SessionMeta[];
  activityOf: (id: string) => ActivityState;
  minimisedIds: readonly string[];
  visibleId: string | null;
}): string[] {
  const { sessions, activityOf, minimisedIds, visibleId } = input;
  const minimised = new Set(minimisedIds);
  const visibleProject = sessions.find((s) => s.id === visibleId)?.project;
  const groups: string[][] = [[], [], [], []];
  for (const s of sessions) {
    if (minimised.has(s.id)) continue;
    const state = activityOf(s.id);
    if (state === "attention") {
      groups[visibleProject !== undefined && s.project === visibleProject ? 0 : 1].push(s.id);
    } else {
      groups[state === "busy" ? 2 : 3].push(s.id);
    }
  }
  return groups.flat();
}

/** The order of a project tab's swipe: its non-minimised sessions in session order. */
export function sessionOrder(input: {
  sessions: SessionMeta[];
  minimisedIds: readonly string[];
}): string[] {
  const minimised = new Set(input.minimisedIds);
  return input.sessions.filter((s) => !minimised.has(s.id)).map((s) => s.id);
}

/**
 * The neighbour of `fromId` in `order`, wrapping at both ends. A `fromId`
 * absent from the order enters at the ends: "next" yields the first id,
 * "previous" the last. An empty order has no target.
 */
export function swipeTarget(
  order: readonly string[],
  fromId: string | null,
  dir: "next" | "previous",
): string | null {
  if (order.length === 0) return null;
  const at = fromId === null ? -1 : order.indexOf(fromId);
  if (at === -1) return dir === "next" ? order[0] : order[order.length - 1];
  const step = dir === "next" ? 1 : -1;
  return order[(at + step + order.length) % order.length];
}
