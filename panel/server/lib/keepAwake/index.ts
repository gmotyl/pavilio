import type { ChildProcess } from "node:child_process";
import type { BackgroundWork } from "../../../shared/api/terminal";
import type { ProcessInfo } from "../session-tree";
import { trackSettledActivity } from "../settledActivity";
import type { ActivityEvent } from "../terminalActivity";
import { createSleepHold } from "./hold";
import { hasWork, MIN_BUSY_MS, type SessionFacts } from "./work";

export const CHECK_MS = 60_000;

export interface KeepAwakeDeps {
  /** Whether the panel runs in WSL. */
  supported: boolean;
  getSettings(): { enabled: boolean };
  getSnapshot(): ActivityEvent[];
  subscribe(fn: (ev: ActivityEvent) => void): () => void;
  listSessions(): { id: string; pid: number }[];
  getReport(sessionId: string): BackgroundWork | undefined;
  readProcesses(): ProcessInfo[];
  startHelper(): ChildProcess;
  now(): number;
  log(msg: string): void;
}

export interface KeepAwake {
  settingsChanged(): void;
  stop(): void;
}

export function startKeepAwake(deps: KeepAwakeDeps): KeepAwake {
  if (!deps.supported) return { settingsChanged() {}, stop() {} };

  const hold = createSleepHold(deps);
  const busySince = new Map<string, number>();
  const longBusyEndedAt = new Map<string, number>();
  let timer: NodeJS.Timeout | null = null;
  let previousCheckAt = 0;
  let stopped = false;

  // Also follows sessions while switched off, so that switching on knows how long each has been
  // busy. Following state changes shows a spell that began and ended between two checks.
  const activity = trackSettledActivity({
    getSnapshot: deps.getSnapshot,
    subscribe: deps.subscribe,
    onChange: ({ sessionId, state, since }) => {
      const began = busySince.get(sessionId);
      busySince.delete(sessionId);
      if (state === "busy") busySince.set(sessionId, since);
      else if (began !== undefined && since - began >= MIN_BUSY_MS) longBusyEndedAt.set(sessionId, since);
      // Sessions vanish without an event.
      const live = new Set(deps.getSnapshot().map((ev) => ev.sessionId));
      for (const ids of [busySince, longBusyEndedAt]) {
        for (const id of ids.keys()) if (!live.has(id)) ids.delete(id);
      }
    },
  });

  const check = () => {
    const now = deps.now();
    const settled = new Map(activity.snapshot().map((s) => [s.sessionId, s]));
    const sessions = deps.listSessions().map(({ id, pid }): SessionFacts => {
      const { state, since } = settled.get(id) ?? { state: "idle", since: now };
      return {
        state,
        since,
        longBusyEndedAt: longBusyEndedAt.get(id) ?? null,
        rootPid: pid,
        report: deps.getReport(id),
      };
    });
    const processes = sessions.some((s) => s.report) ? deps.readProcesses() : [];
    const since = previousCheckAt;
    previousCheckAt = now;
    if (sessions.some((s) => hasWork(s, processes, now, since))) hold.acquire();
    else hold.release();
  };

  const switchOff = () => {
    if (timer) clearInterval(timer);
    timer = null;
    hold.release();
  };

  const settingsChanged = () => {
    if (stopped) return;
    if (!deps.getSettings().enabled) {
      switchOff();
      return;
    }
    if (!timer) {
      previousCheckAt = deps.now();
      timer = setInterval(check, CHECK_MS);
    }
    check();
  };
  settingsChanged();

  return {
    settingsChanged,
    stop() {
      stopped = true;
      activity.stop();
      switchOff();
    },
  };
}
