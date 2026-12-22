import type { buildPushPayload } from "./pushPayload";

/** The push grace: how long a session must want you without a break before a push is sent. */
export const PUSH_GRACE_MS = 30_000;

export type PushSession = Parameters<typeof buildPushPayload>[0]["session"];

export interface PushSchedulerDeps {
  subscribe(fn: (ev: { sessionId: string; state: string }) => void): () => void;
  getState(sessionId: string): string;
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

/** One unbroken stay in `attention`. Compared by identity, so a later stay is never mistaken for it. */
interface Entry {
  timer: NodeJS.Timeout;
}

export function startPushScheduler(deps: PushSchedulerDeps): PushScheduler {
  // An entry stays after its grace ends, which is what keeps it to one push at most.
  const entries = new Map<string, Entry>();

  const drop = (sessionId: string) => {
    clearTimeout(entries.get(sessionId)?.timer);
    entries.delete(sessionId);
  };

  const graceEnded = async (sessionId: string, entry: Entry): Promise<void> => {
    // The state is asked for as well: a session that exits publishes no event, and its id may
    // already belong to a new one.
    const waitingSession = () =>
      entries.get(sessionId) === entry && deps.getState(sessionId) === "attention"
        ? deps.getSession(sessionId)
        : undefined;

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

  const enter = (sessionId: string) => {
    const entry: Entry = {
      timer: setTimeout(() => {
        graceEnded(sessionId, entry).catch((err: unknown) => {
          deps.log(`push failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }, PUSH_GRACE_MS),
    };
    entries.set(sessionId, entry);
  };

  const unsubscribe = deps.subscribe(({ sessionId, state }) => {
    // Sessions that exited left without an event of their own.
    for (const id of [...entries.keys()]) {
      if (deps.getState(id) !== "attention") drop(id);
    }
    if (state !== "attention") drop(sessionId);
    else if (!entries.has(sessionId)) enter(sessionId);
  });

  return {
    stop() {
      unsubscribe();
      for (const id of [...entries.keys()]) drop(id);
    },
  };
}
