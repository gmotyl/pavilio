import { QueryObserver } from "@tanstack/react-query";
import { TERMINAL_SESSIONS_KEY } from "../../lib/query/keys";
import { queryClient } from "../../lib/query/queryClient";
import { REALTIME_RECONNECT_FRAME, subscribeRealtime } from "../realtime/channel";
import type { SessionMeta } from "./useTerminalSessions";

const ENDPOINT = "/api/terminal/sessions";

/** The one cache key of the tab-wide session list (named in `lib/query/keys`). */
export { TERMINAL_SESSIONS_KEY };

/** Realtime frame the server broadcasts whenever the session list changes. */
export const TERMINAL_SESSIONS_FRAME = "terminal-sessions";

/**
 * Safety net only: every change to the list is pushed as a `terminal-sessions`
 * frame, so this catches nothing but a frame lost without a reconnect.
 */
const SAFETY_REFETCH_MS = 60_000;

type Listener = (sessions: SessionMeta[]) => void;

/** A non-OK answer: already logged where it was thrown, so the catch below skips it. */
class SessionListHttpError extends Error {}

/**
 * GET the list. Failures throw so the query keeps its last good data; each is
 * logged here once, because nothing else reports them. The query's `signal`
 * aborts a GET the query cancelled, so it never reaches the server twice.
 */
async function fetchSessionList({ signal }: { signal?: AbortSignal } = {}): Promise<SessionMeta[]> {
  let next: unknown;
  try {
    const res = await fetch(ENDPOINT, { signal });
    if (!res.ok) {
      console.warn(`[terminal] session store got ${res.status} from server`);
      throw new SessionListHttpError(`GET ${ENDPOINT} returned ${res.status}`);
    }
    next = await res.json();
  } catch (err) {
    // A cancelled GET is superseded, not failed.
    if (!(err instanceof SessionListHttpError) && !signal?.aborted) {
      console.warn("[terminal] session store fetch failed:", err);
    }
    throw err;
  }
  // A non-array 200 (an error object, a wrapped `{ sessions }`) must never be
  // cached: one tab-wide list means one bad response breaks every consumer's
  // `sessions.map(...)` at once.
  if (!Array.isArray(next)) {
    console.warn("[terminal] session store got a non-array list from server");
    throw new Error(`GET ${ENDPOINT} returned a non-array list`);
  }
  return next as SessionMeta[];
}

/**
 * Push-fresh (never stale on its own: frames invalidate it) and not retried — the
 * next frame or the safety refetch is the retry. Structural sharing keeps the
 * previous array (and every unchanged session object) when a refetch returns an
 * equal list, which is what lets consumers keying effects off `[sessions]` skip
 * an unchanged republish.
 */
export const terminalSessionsQuery = {
  queryKey: TERMINAL_SESSIONS_KEY,
  queryFn: fetchSessionList,
  staleTime: Infinity,
  retry: false,
} as const;

type SessionsObserver = QueryObserver<
  SessionMeta[],
  Error,
  SessionMeta[],
  SessionMeta[],
  typeof TERMINAL_SESSIONS_KEY
>;

const listeners = new Set<Listener>();

let sessions: SessionMeta[] = [];
let observer: SessionsObserver | null = null;
let stopObserver: (() => void) | null = null;
let stopRealtime: (() => void) | null = null;

function notify(listener: Listener): void {
  // Isolated: the store is tab-wide, so one broken consumer must not stop the
  // list reaching the others.
  try {
    listener(sessions);
  } catch (err) {
    console.warn("[terminal] session subscriber threw:", err);
  }
}

/**
 * Publish whatever the cache holds now. Idempotent by reference: structural
 * sharing hands back the very same array for an unchanged list, so both the
 * observer and `refreshSessions` may call this without double-notifying.
 */
function publishFromCache(): void {
  const next = queryClient.getQueryData<SessionMeta[]>(TERMINAL_SESSIONS_KEY);
  if (!next || next === sessions) return;
  // The first answer of an empty list is no change from the empty start.
  if (next.length === 0 && sessions.length === 0) {
    sessions = next;
    return;
  }
  sessions = next;
  // Copy first: a listener may unsubscribe while being notified.
  for (const listener of [...listeners]) notify(listener);
}

/**
 * The list is tab-scoped, not subscriber-scoped: one query, one safety refetch
 * and one realtime listener serve every surface, and they keep running once the
 * last subscriber leaves so a returning one finds the list already warm.
 */
function start(): void {
  if (observer) return;
  observer = new QueryObserver(queryClient, {
    ...terminalSessionsQuery,
    refetchInterval: SAFETY_REFETCH_MS,
  });
  stopObserver = observer.subscribe(() => publishFromCache());
  // Data a consumer already loaded before the store started.
  publishFromCache();
  stopRealtime = subscribeRealtime((frame) => {
    // Only a list change, or a reconnect (which may have swallowed one), can
    // change the list; every other frame would be a wasted GET.
    if (frame.type !== TERMINAL_SESSIONS_FRAME && frame.type !== REALTIME_RECONNECT_FRAME.type) return;
    queueFollowUpForFirstLoad();
    void queryClient.invalidateQueries({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
  });
}

/** The first load a follow-up refetch is already queued behind, so a burst of frames queues one. */
let followUpFor: Promise<unknown> | null = null;

/**
 * TanStack does not restart a first fetch on invalidation: with no data yet the
 * invalidation joins the in-flight GET, whose success then clears the
 * invalidation. If that GET was answered before the change the frame announces,
 * the list would stay stale until the safety refetch. So a frame arriving during
 * the first load queues one refetch once it settles. A load with data is
 * cancelled and replaced by the invalidation itself (`cancelRefetch`), so it
 * needs none — the realtime bridge does the same for every other query.
 */
function queueFollowUpForFirstLoad(): void {
  const query = queryClient.getQueryCache().find({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
  if (!query || query.state.fetchStatus === "idle" || query.state.data !== undefined) return;
  const inFlight = query.promise;
  if (!inFlight || inFlight === followUpFor) return;
  followUpFor = inFlight;
  void inFlight
    .catch(() => undefined)
    .then(() => {
      if (followUpFor === inFlight) followUpFor = null;
      // Not after a reset, nor once the query has left the cache.
      if (!observer || queryClient.getQueryCache().get(query.queryHash) !== query) return;
      void queryClient.invalidateQueries({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
    });
}

/**
 * Start listening to the shared cross-project session list. Returns the
 * unsubscribe. The listener is called with the current list right away, because
 * a session list is state rather than an event — a late subscriber that waited
 * for the next frame would render an empty grid until one arrived.
 */
export function subscribeSessions(listener: Listener): () => void {
  listeners.add(listener);
  notify(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

/** Open subscriber count. For tests and diagnostics only. */
export function sessionSubscriberCount(): number {
  return listeners.size;
}

/**
 * The list as last fetched. This is the cache's live array, handed out by
 * reference on purpose — the stable identity is what lets consumers skip work on
 * an unchanged republish. Callers must treat it as frozen: structural sharing
 * diffs the next payload against it, so an in-place `.sort()` would corrupt the
 * baseline. Copy before mutating.
 */
export function getSessions(): SessionMeta[] {
  return sessions;
}

/**
 * The full list, for a consumer that filters it itself. `fresh: false` serves
 * the cache (joining a GET already in flight); `fresh: true` issues a new GET,
 * cancelling one in flight so the last request issued wins — a GET sent before
 * a create must not answer for it. Rejects when the GET fails.
 */
export async function loadSessionList(fresh: boolean): Promise<SessionMeta[]> {
  if (!fresh) return queryClient.fetchQuery(terminalSessionsQuery);
  const cached = queryClient.getQueryCache().find({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
  // Explicit, because a refetch with `cancelRefetch` still joins an in-flight
  // *first* load rather than replacing it. Silent: the cancelled fetch's callers
  // are handed this new request's answer instead of an error.
  if (cached && cached.state.fetchStatus !== "idle") void cached.cancel({ silent: true });
  return queryClient.fetchQuery({ ...terminalSessionsQuery, staleTime: 0 });
}

/**
 * Force a refetch; resolves once subscribers have the result. A failed GET keeps
 * the list as it was (already logged by the fetch).
 */
export async function refreshSessions(): Promise<void> {
  try {
    await loadSessionList(true);
  } catch {
    // Logged by the fetch; the previous list stays.
  }
  publishFromCache();
}

/**
 * Test-only teardown: clears the list, subscribers, the safety refetch and the
 * cached query. The production path never stops the store, so suites need this
 * to avoid leaking one between files.
 */
export function __resetSessionStoreForTests(): void {
  sessions = [];
  listeners.clear();
  stopObserver?.();
  stopObserver = null;
  observer?.destroy();
  observer = null;
  stopRealtime?.();
  stopRealtime = null;
  followUpFor = null;
  // Removing the query cancels a GET still in flight, so its answer cannot land
  // in the next test's cache.
  queryClient.removeQueries({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
}
