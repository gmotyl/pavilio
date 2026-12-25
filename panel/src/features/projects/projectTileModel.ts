import { terminalLabel } from "../notifications/notificationText";
import type { ActivityState } from "../terminal/useTerminalActivityChannel";
import type { SessionMeta } from "../terminal/useTerminalSessions";

export interface ProjectTile {
  project: string;
  /** One per open session, in session order, minimised ones included. */
  dots: { sessionId: string; state: ActivityState }[];
  line:
    | { kind: "waiting"; sessionId: string; name: string; since: number | null; more: number }
    | { kind: "working"; count: number }
    | { kind: "idle" };
}

/**
 * One tile per project with an open session. The order never depends on activity, so that a tile
 * keeps its place; projects that `order` leaves out come last.
 */
export function buildProjectTiles(input: {
  sessions: SessionMeta[];
  activityOf: (id: string) => ActivityState;
  attentionSince: (id: string) => number | null;
  /** Project names in sidebar order. */
  order: string[];
}): ProjectTile[] {
  const { sessions, activityOf, attentionSince, order } = input;

  const stateLine = (of: SessionMeta[], dots: ProjectTile["dots"]): ProjectTile["line"] => {
    const waiting = of
      .filter((_, i) => dots[i].state === "attention")
      .map((session) => ({ session, since: attentionSince(session.id) }));
    if (waiting.length === 0) {
      const count = dots.filter((dot) => dot.state === "busy").length;
      return count > 0 ? { kind: "working", count } : { kind: "idle" };
    }
    // An unknown start counts as the most recent.
    const longest = waiting.reduce((a, b) => ((b.since ?? Infinity) < (a.since ?? Infinity) ? b : a));
    return {
      kind: "waiting",
      sessionId: longest.session.id,
      name: terminalLabel(longest.session),
      since: longest.since,
      more: waiting.length - 1,
    };
  };

  return [...new Set([...order, ...sessions.map((s) => s.project)])].flatMap((project) => {
    const of = sessions.filter((s) => s.project === project);
    if (of.length === 0) return [];
    const dots = of.map((s) => ({ sessionId: s.id, state: activityOf(s.id) }));
    return [{ project, dots, line: stateLine(of, dots) }];
  });
}

/** "<1 min", "4 min", "2 h", "3 d". The same text as `waited` in the PhoneBox widget. */
export function waitedFor(since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}
