import type { BackgroundWork } from "../../../shared/api/terminal";
import { childrenOf, descendants, type ProcessInfo } from "../session-tree";
import type { ActivityState } from "../terminalActivity";

/** A waiting agent's repaint looks busy for up to about 7 s; anything this long is real. */
export const MIN_BUSY_MS = 15_000;
export const WAKEUP_WINDOW_MS = 60 * 60_000;

export interface SessionFacts {
  /** The settled state and when it began. */
  state: ActivityState;
  since: number;
  /** End of the last busy spell of at least MIN_BUSY_MS. */
  longBusyEndedAt: number | null;
  rootPid: number;
  report?: BackgroundWork;
}

/**
 * The text two commands are compared by. The shell wrapper quotes the command again, and `ps`
 * prints a newline as a space and what it finds unprintable (a tab, some non-ASCII) as `?`.
 */
const comparable = (text: string): string => text.replace(/[^!-~]|['"\\?]/g, "");

function hasLiveBackgroundWork(
  { rootPid, report }: SessionFacts,
  processes: ProcessInfo[],
  now: number,
): boolean {
  if (!report) return false;
  const wakeupDue = report.wakeups.some(
    ({ nextFireAt }) => nextFireAt > now && nextFireAt <= now + WAKEUP_WINDOW_MS,
  );
  if (!wakeupDue && report.tasks.length === 0) return false;
  // An unreadable process table must not cut work short.
  if (processes.length === 0) return true;

  const tree = descendants(rootPid, childrenOf(processes));
  tree.delete(rootPid);
  const below = processes.filter(({ pid }) => tree.has(pid));
  if (!below.some(({ name }) => name === "claude")) return false;
  if (wakeupDue) return true;
  const running = below.map(({ args }) => comparable(args));
  return report.tasks.some(({ command }) => {
    if (command === undefined) return true;
    const wanted = comparable(command);
    return running.some((args) => args.includes(wanted));
  });
}

/** Whether the session has work that must hold off sleep. An empty `processes` means unreadable. */
export function hasWork(
  s: SessionFacts,
  processes: ProcessInfo[],
  now: number,
  previousCheckAt: number,
): boolean {
  if (s.state === "busy" && now - s.since >= MIN_BUSY_MS) return true;
  if (s.longBusyEndedAt !== null && s.longBusyEndedAt > previousCheckAt) return true;
  return hasLiveBackgroundWork(s, processes, now);
}
