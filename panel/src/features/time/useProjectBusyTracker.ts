import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { timeProjectKey } from "../../lib/query/keys";
import { useAllTerminalSessions } from "../terminal/useAllTerminalSessions";
import { useAggregateActivityState } from "../terminal/useTerminalActivityChannel";
import { useBusyAccumulator } from "./useBusyAccumulator";
import { localISODate } from "./dateLocal";

export interface UseProjectBusyTrackerResult {
  todayMinutes: number;
  resetToday: () => Promise<void>;
}

interface OpenBlock {
  startMs: number;
  lockUntilMs: number;
}

const SLOT_MS = 15 * 60 * 1000;

// Local-time YYYY-MM-DD: the date the user actually worked, not the UTC date.
function isoDate(ms: number): string {
  return localISODate(new Date(ms));
}

export function useProjectBusyTracker(
  projectName: string,
): UseProjectBusyTrackerResult {
  const { sessions } = useAllTerminalSessions();
  // The tracker runs app-wide (one slot per tracked project, whatever route is open); the app's
  // provider sits above it, so this is the panel's one cache.
  const queryClient = useQueryClient();

  const sessionIds = useMemo(
    () =>
      projectName
        ? sessions
            .filter((s) => s.project && s.project === projectName)
            .map((s) => s.id)
        : [],
    [sessions, projectName],
  );

  const { state } = useAggregateActivityState(sessionIds);
  const agentBusy = state === "busy";

  const { todayMinutes, state: accState, reset } = useBusyAccumulator({
    project: projectName,
    agentBusy,
  });

  // Track the most recently observed open block so we can describe it on close.
  const lastOpenRef = useRef<OpenBlock | null>(null);
  const prevOpenRef = useRef<OpenBlock | null>(null);

  useEffect(() => {
    const prev = prevOpenRef.current;
    const curr = accState.open;
    if (curr) lastOpenRef.current = curr;

    // open → null transition: a block just closed
    if (prev && !curr) {
      const closed = lastOpenRef.current ?? prev;
      const slots = Math.ceil(
        (closed.lockUntilMs - closed.startMs) / SLOT_MS,
      );
      const minutes = slots * 15;
      const entry = {
        type: "busy_block" as const,
        date: isoDate(closed.startMs),
        start: new Date(closed.startMs).toISOString(),
        end: new Date(closed.lockUntilMs).toISOString(),
        minutes,
      };
      void fetch("/api/time/append", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: projectName, entry }),
      })
        .then((r) => {
          // A refused append wrote nothing: there is nothing new to read.
          if (r.ok) return queryClient.invalidateQueries({ queryKey: timeProjectKey(projectName) });
          console.warn("[time] busy_block POST failed", r.status);
        })
        .catch((err) => {
          console.warn("[time] busy_block POST failed", err);
        });
      lastOpenRef.current = null;
    }
    prevOpenRef.current = curr;
  }, [accState.open, projectName, queryClient]);

  const resetToday = useCallback(async (): Promise<void> => {
    reset();
    const now = new Date();
    const entry = {
      type: "reset" as const,
      date: isoDate(now.getTime()),
      ts: now.toISOString(),
    };
    try {
      const r = await fetch("/api/time/append", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: projectName, entry }),
      });
      if (!r.ok) {
        console.warn("[time] reset POST failed", r.status);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: timeProjectKey(projectName) });
    } catch (err) {
      console.warn("[time] reset POST failed", err);
    }
  }, [reset, projectName, queryClient]);

  return { todayMinutes, resetToday };
}
