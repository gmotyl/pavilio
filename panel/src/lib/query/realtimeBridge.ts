import {
  useQueryClient,
  type InvalidateQueryFilters,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { TERMINAL_SESSIONS_KEY } from "./keys";

/**
 * The realtime bridge: the single listener that turns realtime frames into cache invalidations
 * for every tab.
 *
 * It is handed the channel's subscribe function rather than importing it, because `lib/query`
 * never imports a feature (see `importDirection.guard.test.ts`); the app root passes
 * `subscribeRealtime`. Subscribing directly, never through `useWebSocket`, is the point: that hook
 * keeps only the newest frame, so of two frames published in one tick it would apply one.
 *
 * Frames are buffered and applied together from a zero-delay timer: the watcher broadcasts a
 * debounced batch as one frame per file (an auto-sync or pull can touch hundreds), and the channel
 * publishes `realtime-reconnect` and the synthetic `file-change` with `path: ""` back to back on
 * reopen. One `invalidateQueries` per flush invalidates each key at most once, so a burst refetches
 * each active read once instead of once per frame.
 */

/** A realtime frame as the channel publishes it. */
export interface RealtimeFrameLike {
  type: string;
  [key: string]: unknown;
}

export type RealtimeListener = (frame: RealtimeFrameLike) => void;
type SubscribeRealtime = (listener: RealtimeListener) => () => void;

/**
 * Project reads a file change can affect, by the key's third segment. The detail (and the list)
 * is derived from more than PROJECT.md — progress notes, wiki, repos.json, `_index.json`, notes,
 * plans — so any change inside the project feeds it.
 */
type ProjectRead = "detail" | "plans" | "context" | "wiki" | "mockupsToday";

/**
 * Whether a path inside a project (relative to the project dir, `/`-separated) feeds `read`.
 * Mirrors what the server lists: the plans tree reads `plans/` (OpenSpec stores included) and
 * re-derives its sources from `repos.json`; the context listing reads CONTEXT files, ADRs, root
 * `specs/` and the living OpenSpec specs, also from linked repos named in `repos.json`.
 */
function feeds(read: ProjectRead, rest: string): boolean {
  switch (read) {
    case "detail":
      return true;
    case "plans":
      return rest.startsWith("plans/") || rest === "repos.json";
    case "context":
      return (
        rest === "CONTEXT.md" ||
        rest === "CONTEXT-MAP.md" ||
        rest === "repos.json" ||
        rest.startsWith("adr/") ||
        rest.startsWith("docs/adr/") ||
        rest.startsWith("specs/") ||
        (rest.startsWith("plans/") && rest.includes("/openspec/specs/"))
      );
    case "wiki":
      return rest.startsWith("wiki/");
    case "mockupsToday":
      return rest.startsWith("mockups/");
  }
}

/**
 * Every remainder of `path` after a `<project>/` segment. The frame carries the watcher's absolute
 * path and the client does not know the projects root, so each occurrence of the project's name
 * as a whole segment is a candidate (live projects and `archived/<project>` alike).
 */
function restsAfter(path: string, project: string): string[] {
  const segments = path.split("/");
  const rests: string[] = [];
  segments.forEach((segment, i) => {
    if (segment === project && i < segments.length - 1) rests.push(segments.slice(i + 1).join("/"));
  });
  return rests;
}

const PROJECT_READS = new Set<string>(["detail", "plans", "context", "wiki", "mockupsToday"]);

/** Whether a `file-change` at `path` makes the read cached under `key` stale. */
function staleAfterFileChange(key: QueryKey, path: string): boolean {
  const [domain, a, b] = key;
  if (domain === "files") {
    // The index lists the projects root, which the watcher covers. A listing (skills, command
    // dirs) lies outside it, so no frame ever names its files: any change is taken as the cue
    // to refresh it, which is what kept the sidebar current before the cache.
    if (a === "index" || a === "listing") return true;
    // The read path is workspace-relative and the frame path absolute: match on whole trailing
    // segments, so a change to `pp/x.md` does not stale the read of `p/x.md`.
    return a === "read" && typeof b === "string" && b !== "" && (path === b || path.endsWith("/" + b));
  }
  if (domain !== "projects") return false;
  // The list summarises every project from its files, so any change may move it.
  if (key.length === 2 && a === "list") return true;
  // A file the Plans or Context tab opened is keyed by the absolute path the server listed, the
  // same form the watcher sends; normalised to `/` as the frame path is, so a Windows path
  // matches. A file in a linked repo outside the projects root is not watched, so no frame ever
  // matches it.
  if (key.length === 4 && (b === "planFile" || b === "contextFile"))
    return typeof key[3] === "string" && normalisePath(key[3]) === path;
  if (key.length !== 3 || typeof a !== "string" || typeof b !== "string" || !PROJECT_READS.has(b)) return false;
  return restsAfter(path, a).some((rest) => feeds(b as ProjectRead, rest));
}

/** A path with Windows separators turned into `/`, the form every match here compares. */
function normalisePath(path: string): string {
  return path.replace(/\\/g, "/");
}

/** What one tick's frames make stale, accumulated until the flush. */
interface Pending {
  /** A reconnect was seen: everything is stale. */
  all: boolean;
  /** Key domains stale as a whole (`projects-change`, `git-change`). */
  domains: Set<string>;
  /** Normalised paths of the tick's `file-change` frames. */
  paths: Set<string>;
}

function emptyPending(): Pending {
  return { all: false, domains: new Set(), paths: new Set() };
}

function addFrame(pending: Pending, frame: RealtimeFrameLike): boolean {
  switch (frame.type) {
    case "realtime-reconnect":
      // Anything may have changed while the socket was down.
      pending.all = true;
      return true;
    case "projects-change":
      pending.domains.add("projects");
      return true;
    case "git-change":
      pending.domains.add("git");
      return true;
    case "file-change":
      if (typeof frame.path !== "string") return false;
      // The channel's synthetic reconnect frame: `path: ""`.
      if (frame.path === "") pending.all = true;
      else pending.paths.add(normalisePath(frame.path));
      return true;
    default:
      return false;
  }
}

function flush(
  client: QueryClient,
  pending: Pending,
  live: () => boolean,
  followUps: WeakSet<Query>,
): void {
  const paths = [...pending.paths];
  const filters: InvalidateQueryFilters = pending.all
    ? // Everything but the session list, whose owner already refetches it on the reconnect frame.
      { predicate: ({ queryKey }) => queryKey[0] !== TERMINAL_SESSIONS_KEY[0] }
    : {
        predicate: ({ queryKey }) =>
          pending.domains.has(queryKey[0] as string) || paths.some((path) => staleAfterFileChange(queryKey, path)),
      };
  // TanStack does not restart a first fetch on invalidation: with no data yet, `Query.fetch`
  // reuses the in-flight request instead of cancelling it, and that request's success clears
  // `isInvalidated`. If it read the file before this change, a push-fresh read would keep the old
  // content until another frame. So each such first load gets one follow-up invalidation once it
  // settles; it is not a flush, so it queues none of its own. A burst spanning several ticks
  // flushes several times before that load settles: `followUps` holds the first loads that already
  // have one, so later flushes add none, and the second would only restart the refetch the first
  // started.
  const firstLoads = client
    .getQueryCache()
    .findAll(filters)
    .filter(
      (query) => query.state.fetchStatus === "fetching" && query.state.data === undefined && !followUps.has(query),
    )
    .map((query) => ({ query, inFlight: query.promise }));
  void client.invalidateQueries(filters);
  for (const { query, inFlight } of firstLoads) {
    if (!inFlight) continue;
    followUps.add(query);
    void inFlight
      .catch(() => undefined)
      .then(() => {
        followUps.delete(query);
        // Not after `stop()`, nor once the query has left the cache. The default refetchType
        // ('active') leaves a query nobody observes any more just marked stale.
        if (!live() || client.getQueryCache().get(query.queryHash) !== query) return;
        void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
      });
  }
}

/**
 * Start applying realtime frames to `client`, batched per tick. Returns the stop function, which
 * also drops a flush still pending and any follow-up still waiting on a first load.
 */
export function startRealtimeBridge(client: QueryClient, subscribe: SubscribeRealtime): () => void {
  let pending = emptyPending();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const live = () => !stopped;
  // First loads with a follow-up already queued, so a later flush queues no second one.
  const followUps = new WeakSet<Query>();
  const unsubscribe = subscribe((frame) => {
    if (!addFrame(pending, frame) || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      const batch = pending;
      pending = emptyPending();
      flush(client, batch, live, followUps);
    }, 0);
  });
  return () => {
    stopped = true;
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = emptyPending();
  };
}

/**
 * Mount the bridge for the provider's client. Mounted once, at the app root; the effect's cleanup
 * unsubscribes, so StrictMode's double mount leaves exactly one listener.
 */
export function useRealtimeBridge(subscribe: SubscribeRealtime): void {
  const client = useQueryClient();
  useEffect(() => startRealtimeBridge(client, subscribe), [client, subscribe]);
}
