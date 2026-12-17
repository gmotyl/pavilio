import { queryOptions } from "@tanstack/react-query";
import { apiGet } from "../api/client";
import { projectsApi } from "../api/projects";

/**
 * The query key factory: the one module that names every cached read's key and fetch function.
 * A key's first segment is its domain (`projects`, `files`, `scripts`, …), so the realtime bridge
 * and write call sites can invalidate a whole domain, or one project, by prefix.
 *
 * Every `queryFn` sends the request its hook sent before the cache: through the family client
 * where one exists, else `apiGet` with the URL built here. The query `signal` is
 * passed through wherever the call accepts one.
 */

/**
 * Push-fresh: the read never goes stale on its own; it is refreshed only when the realtime channel
 * reports a change to its data (or a write invalidates it).
 */
export const PUSH_FRESH = { staleTime: Infinity } as const;

/** Timed read for pull requests: stale after 15 s (the window `usePrs` kept fresh before the cache). */
export const PR_FRESH_MS = 15_000;

/** One entry of `GET /api/files/index`, as the server sends it. */
export interface FileIndexEntry {
  relativePath: string;
  project?: string;
  modified: number;
  archived?: boolean;
}

/** `GET /api/files/read/<path>`, as the server sends it. */
export interface FileRead {
  path: string;
  absolutePath: string;
  /** Empty for a `meta=1` read, and for a `maxBytes` read of a larger file. */
  content: string;
  tooLarge?: true;
}

export const projectsQueries = {
  list: () =>
    queryOptions({
      queryKey: ["projects", "list"] as const,
      queryFn: () => projectsApi.list(),
      ...PUSH_FRESH,
    }),
  detail: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "detail"] as const,
      queryFn: () => projectsApi.detail(p),
      ...PUSH_FRESH,
    }),
  plans: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "plans"] as const,
      queryFn: () => projectsApi.plansTree(p),
      ...PUSH_FRESH,
    }),
  context: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "context"] as const,
      queryFn: () => projectsApi.context(p),
      ...PUSH_FRESH,
    }),
  wiki: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "wiki"] as const,
      queryFn: () => projectsApi.wiki(p),
      ...PUSH_FRESH,
    }),
  mockupsToday: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "mockupsToday"] as const,
      queryFn: ({ signal }) => projectsApi.mockupsToday(p, { signal }),
      ...PUSH_FRESH,
    }),
};

export const filesQueries = {
  /** The projects root's file index. */
  index: () =>
    queryOptions({
      queryKey: ["files", "index"] as const,
      queryFn: ({ signal }) => apiGet<FileIndexEntry[]>("/api/files/index", { signal }),
      ...PUSH_FRESH,
    }),
  /**
   * The file listing of a root other than projects (skills, command dirs), same entry shape as
   * the index. The watcher covers only the projects root, so no push names a listing's files;
   * the realtime bridge refreshes every listing on any `file-change` instead, and the read also
   * goes stale after the default 30 s, so a remount refetches an edit no file-change followed.
   */
  listing: (root: string) =>
    queryOptions({
      queryKey: ["files", "listing", root] as const,
      queryFn: ({ signal }) => apiGet<FileIndexEntry[]>(`/api/files/listing?root=${root}`, { signal }),
    }),
  /**
   * A file's contents and absolute path; `path` is relative to the projects root and sent
   * unencoded, as before. `query` is a read variant's query string (`meta=1`, `maxBytes=N`): it
   * answers differently, so it is cached under its own key, one segment below the plain read's,
   * where the bridge's file-change match on the path still reaches it.
   */
  read: (path: string, query = "") =>
    queryOptions({
      queryKey: ["files", "read", path, ...(query ? [query] : [])] as const,
      queryFn: ({ signal }) =>
        apiGet<FileRead>(`/api/files/read/${path}${query ? `?${query}` : ""}`, { signal }),
      ...PUSH_FRESH,
    }),
};

export const scriptsQueries = {
  /** The workspace scripts; the body is left for the hook to validate, as it did before. */
  list: () =>
    queryOptions({
      queryKey: ["scripts"] as const,
      queryFn: ({ signal }) => apiGet<unknown>("/api/scripts", { signal }),
      ...PUSH_FRESH,
    }),
};
