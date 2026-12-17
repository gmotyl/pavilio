import { useQuery, type QueryClient, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { useMemo } from "react";
import { filesQueries, type FileIndexEntry } from "../../lib/query/keys";
import { queryClient } from "../../lib/query/queryClient";

export type RootId = "projects" | "skills" | "claude-commands" | "opencode-commands";

export interface FileEntry {
  relativePath: string;
  project: string;     // first path segment (used by buildTree)
  modified: number;
  archived?: boolean;
  root?: RootId;
}

/**
 * Marks the projects file index stale so every mounted reader refetches it once — for a write the
 * panel made itself (e.g. a mockup import), so the list does not wait for the watcher's
 * `file-change` broadcast. The promise settles once the mounted readers have refetched. `client`
 * defaults to the app's cache; a test passes the client it renders against.
 */
export function refreshFileIndex(client: QueryClient = queryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: filesQueries.index().queryKey });
}

/**
 * The projects root reads the file index; every other root its listing. The two differ only in
 * key and URL, so the key is widened to let one `useQuery` call serve both.
 */
function fileListQuery(root: RootId) {
  return (root === "projects" ? filesQueries.index() : filesQueries.listing(root)) as UseQueryOptions<
    FileIndexEntry[],
    Error,
    FileIndexEntry[],
    QueryKey
  >;
}

const NO_FILES: FileEntry[] = [];

function toEntries(raw: FileIndexEntry[], root: RootId): FileEntry[] {
  return raw.map((f) => ({
    relativePath: f.relativePath,
    project: f.project ?? f.relativePath.split("/")[0] ?? "",
    modified: f.modified,
    archived: f.archived ?? false,
    root,
  }));
}

/**
 * The file index and whether it has loaded at least once: until then `files`
 * is an empty placeholder, not "no files", so a caller that reads absence as
 * meaning (e.g. "this PR has no story") must wait for `loaded`. `error` is
 * true while the latest fetch failed (non-OK, network error or bad JSON); a
 * failed load retries on a bounded backoff until one succeeds (the policy lives on the query
 * options in `keys.ts`).
 *
 * Shared through the query cache: one request however many readers mount
 * together. The realtime bridge refreshes the projects index on a change to
 * it and every other root's listing on any file change.
 */
export function useFileIndexState(root: RootId = "projects"): { files: FileEntry[]; loaded: boolean; error: boolean } {
  const query = useQuery(fileListQuery(root));
  const files = useMemo(() => (query.data ? toEntries(query.data, root) : NO_FILES), [query.data, root]);
  // Loaded once stays loaded: a later failed refetch keeps the last index.
  return { files, loaded: query.data !== undefined, error: query.failureCount > 0 || query.isError };
}

export function useFileIndex(root: RootId = "projects") {
  return useFileIndexState(root).files;
}
