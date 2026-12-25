import { terminalLabel } from "../../../src/features/notifications/notificationText";
import type { SettledSession } from "../settledActivity";

/** PhoneBox refuses a body over 64 KB. The smaller reading of that, and in bytes. */
export const MAX_FEED_BYTES = 64_000;
const MAX_NAME_CHARS = 80;

export interface FeedSession {
  id: string;
  name: string;
  project: string;
  title?: string;
  /** ISO time. */
  createdAt: string;
}

export interface Feed {
  v: 1;
  sentAt: number;
  projects: { name: string; sessions: { name: string; state: SettledSession["state"]; since: number }[] }[];
  /** How many sessions were left out to stay under the size limit. */
  omitted?: number;
}

/** By code point, so that an emoji at the cut is not halved. */
function cutName(name: string): string {
  return name.length <= MAX_NAME_CHARS ? name : [...name].slice(0, MAX_NAME_CHARS).join("");
}

/** In the order in which the projects first appear. */
function groupByProject<T extends { project: string }>(items: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.project);
    if (group) group.push(item);
    else groups.set(item.project, [item]);
  }
  return groups;
}

/** What is left out first when the feed is too large. */
const DROP_RANK = { idle: 0, busy: 1, attention: 2 } as const;

/**
 * The state of every terminal session. `settled` may miss some, as a terminal has no activity until
 * its first output: those are idle since they were opened. Projects that `order` leaves out come
 * last. When the feed is too large, idle sessions go first, then busy ones, then waiting ones, each
 * from the end of the list.
 */
export function buildFeed(input: {
  sessions: FeedSession[];
  settled: SettledSession[];
  order: (projects: string[]) => string[];
  sentAt: number;
}): Feed {
  const { sessions, sentAt } = input;
  const settled = new Map(input.settled.map((s) => [s.sessionId, s]));
  const byProject = groupByProject(sessions);
  const names = [...byProject.keys()];

  const rows = [...new Set([...input.order(names), ...names])].flatMap((project) =>
    (byProject.get(project) ?? []).map((s) => {
      const { state, since } = settled.get(s.id) ?? { state: "idle" as const, since: Date.parse(s.createdAt) };
      return { project, session: { name: cutName(terminalLabel(s)), state, since } };
    }),
  );
  const dropOrder = [...rows].reverse().sort((a, b) => DROP_RANK[a.session.state] - DROP_RANK[b.session.state]);

  const without = (omitted: number): Feed => {
    const dropped = new Set(dropOrder.slice(0, omitted));
    const kept = groupByProject(rows.filter((row) => !dropped.has(row)));
    return {
      v: 1,
      sentAt,
      projects: [...kept].map(([name, of]) => ({ name: cutName(name), sessions: of.map((row) => row.session) })),
      ...(omitted > 0 ? { omitted } : {}),
    };
  };
  const fits = (feed: Feed) => Buffer.byteLength(JSON.stringify(feed)) <= MAX_FEED_BYTES;

  const whole = without(0);
  if (fits(whole)) return whole;
  // The fewest that must go. Without any session the feed always fits.
  let tooFew = 0;
  let enough = rows.length;
  while (enough - tooFew > 1) {
    const middle = Math.floor((tooFew + enough) / 2);
    if (fits(without(middle))) enough = middle;
    else tooFew = middle;
  }
  return without(enough);
}
