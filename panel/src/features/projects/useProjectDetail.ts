import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { ApiError } from "../../lib/api/client";
import { projectsQueries } from "../../lib/query/keys";
import type { Project } from "./useProjects";

/** `projectsApi.detail`: a live project, or an archived one with its date. */
export type ProjectDetail = Project & { archived: boolean; archivedAt?: string };

const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;

/**
 * The pause after a failed lookup (not a 404) gives up before it is tried again. Each re-check
 * runs the client's whole retry chain (three requests with the default policy, about 3 s of
 * backoff), so a lookup that keeps failing is asked about three times per ~6 s cycle, not once
 * every 3 s. A project with no directory gets no realtime invalidation, so without it the view
 * would wait for a reload.
 */
export const DETAIL_RECHECK_MS = 3_000;

/**
 * The detail of a project the live list does not carry. The live list never
 * carries an archived project, so a project missing from it is looked up on its
 * own; a listed project needs no lookup.
 *
 * - `detail` — this very project's answer, never the previous project's; null
 *   for a 404 (or a body that is not this project).
 * - `loading` — an unlisted project with no settled answer yet: still in
 *   flight, being retried (the query client's policy), or failed.
 * - `failed` — a lookup failed with a network error or a non-404 status, which
 *   says nothing about the project; nothing is known until a lookup answers,
 *   so it is re-checked `DETAIL_RECHECK_MS` after each failed retry chain
 *   until one does. A 404 is
 *   not retried and settles as "not found".
 * - `refetch` — ask again (after Restore); the last answer stays until then,
 *   or until the project shows up in the live list, which drops it. After a
 *   404 the not-found state holds during the refetch (the ArchivedBanner
 *   Restore path), so the view does not flash back to "checking".
 */
export function useProjectDetail(name: string | undefined, isListed: boolean) {
  const client = useQueryClient();
  const enabled = Boolean(name) && !isListed;
  const query = useQuery({
    ...projectsQueries.detail(name ?? ""),
    enabled,
    refetchInterval: (q) =>
      q.state.status === "error" && !isNotFound(q.state.error) ? DETAIL_RECHECK_MS : false,
  });

  // A listed project's last answer is stale: forget it, so a later unlisted
  // episode (a transient drop after a restore) starts unsettled instead of
  // replaying an old "archived".
  useEffect(() => {
    if (isListed && name) client.removeQueries({ queryKey: projectsQueries.detail(name).queryKey });
  }, [client, isListed, name]);

  const { refetch: refetchQuery } = query;
  const refetch = useCallback(() => void refetchQuery(), [refetchQuery]);

  const problem = query.error ?? query.failureReason;
  const notFound = isNotFound(problem);
  const settled = enabled && (query.isSuccess || notFound);
  // Only an answer for this very project counts (a 404 does not).
  const data = query.isSuccess && query.data?.name === name ? query.data : null;

  return {
    detail: settled && !notFound ? data : null,
    loading: enabled && !settled,
    failed: enabled && !settled && problem != null,
    refetch,
  };
}
