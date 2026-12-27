import { trackSettledActivity } from "../settledActivity";
import type { ActivityEvent } from "../terminalActivity";
import type { buildPushPayload } from "./pushPayload";

/** The push grace: how long a session must want you, unbroken except by repaints, before a push is sent. */
export const PUSH_GRACE_MS = 30_000;

export type PushSession = Parameters<typeof buildPushPayload>[0]["session"] & {
  /** Tells a restored session from the exited one whose id it has. */
  createdAt: string;
};

export interface PushSchedulerDeps {
  getSnapshot(): ActivityEvent[];
  subscribe(fn: (ev: ActivityEvent) => void): () => void;
  /** `undefined` once the session has exited. */
  getSession(sessionId: string): PushSession | undefined;
  /** A rejection counts as off. */
  isMobileAccessOn(): Promise<boolean>;
  send(session: PushSession): Promise<void>;
  log(msg: string): void;
}

export interface PushScheduler {
  stop(): void;
}

/** One wait. Compared by identity, so a later wait is never mistaken for it. */
interface Entry {
  timer: NodeJS.Timeout;
  createdAt: string | undefined;
}

export function startPushScheduler(deps: PushSchedulerDeps): PushScheduler {
  const entries = new Map<string, Entry>();

  const drop = (sessionId: string) => {
    clearTimeout(entries.get(sessionId)?.timer);
    entries.delete(sessionId);
  };

  const graceEnded = async (sessionId: string, entry: Entry): Promise<void> => {
    // A session that exits publishes no event, and its id may already belong to a new one. The
    // settled state is asked for because a repaint may be in progress.
    const waitingSession = () => {
      if (entries.get(sessionId) !== entry) return undefined;
      const settled = activity.snapshot().find((s) => s.sessionId === sessionId);
      if (settled?.state !== "attention") return undefined;
      const session = deps.getSession(sessionId);
      return session?.createdAt === entry.createdAt ? session : undefined;
    };

    if (!waitingSession()) {
      drop(sessionId);
      return;
    }
    let on = false;
    try {
      on = await deps.isMobileAccessOn();
    } catch {
      // Unknown counts as off.
    }
    if (!on) return;
    // Looked up again: attention may have ended, or the session exited, during the check.
    const session = waitingSession();
    if (session) await deps.send(session);
  };

  const enter = (sessionId: string, since: number) => {
    const entry: Entry = {
      createdAt: deps.getSession(sessionId)?.createdAt,
      timer: setTimeout(
        () => {
          graceEnded(sessionId, entry).catch((err: unknown) => {
            deps.log(`push failed: ${err instanceof Error ? err.message : String(err)}`);
          });
        },
        Math.max(0, since + PUSH_GRACE_MS - Date.now()),
      ),
    };
    entries.set(sessionId, entry);
  };

  // Attention settles once per wait, which is what keeps it to one push at most.
  const activity = trackSettledActivity({
    getSnapshot: deps.getSnapshot,
    subscribe: deps.subscribe,
    onChange({ sessionId, state, since, initial }) {
      drop(sessionId);
      // Sessions that exited left without an event of their own.
      const live = new Set(deps.getSnapshot().map((ev) => ev.sessionId));
      for (const id of [...entries.keys()]) if (!live.has(id)) drop(id);
      if (state === "attention" && !initial) enter(sessionId, since);
    },
  });

  return {
    stop() {
      activity.stop();
      for (const id of [...entries.keys()]) drop(id);
    },
  };
}
