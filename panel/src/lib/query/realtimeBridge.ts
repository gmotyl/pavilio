import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";

/**
 * The realtime bridge: the single listener that turns realtime frames into cache invalidations
 * for every tab.
 *
 * It is handed the channel's subscribe function rather than importing it, because `lib/query`
 * never imports a feature (see `importDirection.guard.test.ts`); the app root passes
 * `subscribeRealtime`. Subscribing directly, never through `useWebSocket`, is the point: that hook
 * keeps only the newest frame, so of two frames published in one tick it would apply one.
 */

/** A realtime frame as the channel publishes it. */
export interface RealtimeFrameLike {
  type: string;
  [key: string]: unknown;
}

export type RealtimeListener = (frame: RealtimeFrameLike) => void;
export type SubscribeRealtime = (listener: RealtimeListener) => () => void;

/** Project reads a file change can affect, by the key's third segment. */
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
      return rest === "PROJECT.md";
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
    if (a === "index") return true;
    // Matched the way the viewers match today: the absolute frame path contains the read path.
    return a === "read" && typeof b === "string" && b !== "" && path.includes(b);
  }
  if (domain !== "projects") return false;
  if (key.length === 2 && a === "list") return path === "PROJECT.md" || path.endsWith("/PROJECT.md");
  if (key.length !== 3 || typeof a !== "string" || typeof b !== "string" || !PROJECT_READS.has(b)) return false;
  return restsAfter(path, a).some((rest) => feeds(b as ProjectRead, rest));
}

function applyFrame(client: QueryClient, frame: RealtimeFrameLike): void {
  switch (frame.type) {
    case "realtime-reconnect":
      // Anything may have changed while the socket was down.
      void client.invalidateQueries();
      return;
    case "projects-change":
      void client.invalidateQueries({ queryKey: ["projects"] });
      return;
    case "git-change":
      void client.invalidateQueries({ queryKey: ["git"] });
      return;
    case "file-change": {
      if (typeof frame.path !== "string") return;
      // The channel's synthetic reconnect frame: `path: ""`.
      if (frame.path === "") {
        void client.invalidateQueries();
        return;
      }
      const path = frame.path.replace(/\\/g, "/");
      void client.invalidateQueries({ predicate: (query) => staleAfterFileChange(query.queryKey, path) });
      return;
    }
  }
}

/** Start applying realtime frames to `client`. Returns the stop function. */
export function startRealtimeBridge(client: QueryClient, subscribe: SubscribeRealtime): () => void {
  return subscribe((frame) => applyFrame(client, frame));
}

/**
 * Mount the bridge for the provider's client. Mounted once, at the app root; the effect's cleanup
 * unsubscribes, so StrictMode's double mount leaves exactly one listener.
 */
export function useRealtimeBridge(subscribe: SubscribeRealtime): void {
  const client = useQueryClient();
  useEffect(() => startRealtimeBridge(client, subscribe), [client, subscribe]);
}
