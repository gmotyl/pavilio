import type { ActivityEvent, ActivityState } from "./terminalActivity";

// Matches the favicon's BUSY_FAVICON_DEBOUNCE_MS so every consumer and the tab agree.
export const BUSY_DEBOUNCE_MS = 2_000;
// terminalActivity turns a long busy run into attention after 1 s of output silence, so an
// agent that pauses to think flips busy → attention → busy. Settling attention only after it
// holds keeps those pauses busy instead of announcing an answer that is not there.
export const ATTENTION_DEBOUNCE_MS = 5_000;

export interface SettledSession {
  sessionId: string;
  state: ActivityState;
  /** When the state began, not when it settled. */
  since: number;
}

export interface SettledTransition extends SettledSession {
  /** The state was already there when the tracker started. */
  initial: boolean;
}

export interface SettledActivityDeps {
  getSnapshot(): ActivityEvent[];
  subscribe(fn: (ev: ActivityEvent) => void): () => void;
  /**
   * Called for initial transitions before `trackSettledActivity` returns. Not called when a
   * session appears (it counts as idle until something settles) or vanishes; `snapshot()`
   * shows both.
   */
  onChange(t: SettledTransition): void;
}

export interface SettledActivity {
  snapshot(): SettledSession[];
  stop(): void;
}

interface Tracked {
  settled: SettledSession;
  pending: { state: ActivityState; timer: NodeJS.Timeout } | null;
}

export function trackSettledActivity(deps: SettledActivityDeps): SettledActivity {
  const sessions = new Map<string, Tracked>();

  const clearPending = (s: Tracked) => {
    if (s.pending) clearTimeout(s.pending.timer);
    s.pending = null;
  };

  const track = ({ sessionId, at }: ActivityEvent): Tracked => {
    let s = sessions.get(sessionId);
    if (!s) {
      s = { settled: { sessionId, state: "idle", since: at }, pending: null };
      sessions.set(sessionId, s);
    }
    return s;
  };

  // Sessions can vanish without an event (pty exit), so prune ids missing from the snapshot.
  const reconcile = (): ActivityEvent[] => {
    const current = deps.getSnapshot();
    const live = new Set(current.map((ev) => ev.sessionId));
    for (const [id, s] of sessions) {
      if (live.has(id)) continue;
      clearPending(s);
      sessions.delete(id);
    }
    return current;
  };

  const settle = (s: Tracked, state: ActivityState, since: number, initial: boolean) => {
    clearPending(s);
    s.settled = { sessionId: s.settled.sessionId, state, since };
    deps.onChange({ ...s.settled, initial });
  };

  const apply = (ev: ActivityEvent, initial = false) => {
    const s = track(ev);
    const { state } = ev;
    if (s.settled.state === state) {
      // Back to the settled state (e.g. busy resumed within the attention window).
      clearPending(s);
      return;
    }
    const since = state === "attention" ? (ev.attentionSinceAt ?? ev.at) : ev.at;
    // Attention found at start is an answer already waiting, not a pause that may turn back
    // into busy.
    if (state === "idle" || (state === "attention" && initial)) {
      settle(s, state, since, initial);
      return;
    }
    // Leaving attention is never debounced: the session is idle until busy has held.
    // Leaving busy for attention keeps the session busy until attention has held.
    if (s.settled.state === "attention") settle(s, "idle", since, initial);
    // A repeated event keeps the running timer.
    if (s.pending?.state === state) return;
    clearPending(s);
    const timer = setTimeout(
      () => {
        // The session may have vanished, or come back in another state, without an event
        // while the timer ran.
        const now = reconcile().find((e) => e.sessionId === ev.sessionId);
        if (!now || sessions.get(ev.sessionId) !== s) return;
        if (now.state === state) settle(s, state, since, initial);
        else apply(now);
      },
      state === "busy" ? BUSY_DEBOUNCE_MS : ATTENTION_DEBOUNCE_MS,
    );
    s.pending = { state, timer };
  };

  for (const ev of deps.getSnapshot()) apply(ev, true);
  const unsubscribe = deps.subscribe((ev) => {
    reconcile();
    apply(ev);
  });

  return {
    snapshot: () => reconcile().map((ev) => ({ ...track(ev).settled })),
    stop() {
      unsubscribe();
      for (const s of sessions.values()) clearPending(s);
    },
  };
}
