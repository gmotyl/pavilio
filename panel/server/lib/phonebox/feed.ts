import type { ProjectKind } from "../../../shared/projects/kind";
import { terminalLabel } from "../../../src/features/notifications/notificationText";
import { mergeSidebarOrder, type SidebarOrder } from "../../../src/features/shell/sidebarOrder";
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
export function cutName(name: string): string {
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

export interface OrderedProject {
  name: string;
  group: string | null;
  kind: ProjectKind;
}

/**
 * Project names as the sidebar lists them: the Projects tree in its saved order, a group's wiki
 * first in its group, then the Research section. That section sorts by last activity; here it is
 * alphabetical, so that a tile keeps its place.
 */
export function orderProjects(projects: OrderedProject[], saved: SidebarOrder): string[] {
  const inTree = (p: OrderedProject) => p.kind === "project" || (p.kind === "knowledge" && !!p.group);
  const wikis = new Set(projects.filter((p) => p.kind === "knowledge").map((p) => p.name));
  const wikisFirst = (names: string[]) => [
    ...names.filter((name) => wikis.has(name)),
    ...names.filter((name) => !wikis.has(name)),
  ];
  const tree = mergeSidebarOrder(saved, projects.filter(inTree)).flatMap((node) =>
    node.kind === "group" ? wikisFirst(node.members) : [node.name],
  );
  const research = projects.filter((p) => !inTree(p)).map((p) => p.name);
  return [...tree, ...wikisFirst(research.sort((a, b) => a.localeCompare(b)))];
}
